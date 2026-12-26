# Wishfolio

Gift lists you can share, where the people a list is for never see what's been reserved.

- **Lists and gifts.** Make a list (a birthday, a wedding, Christmas), add gifts with a link, price, how many you'd like, a priority, a picture link and notes. Pasting just a product link fills in the name, price and picture (`POST /link-details` for the Add gift dialog, and again on save for anything left blank). The reader (`backend/src/lib/link-reader.mjs`) uses Open Graph tags, schema.org Product data and Amazon's own title, price and main image, follows short links like `a.co`, and only fetches public addresses.
- **Details.** Each person's profile has free-form label/value details (favorite color, sizes; up to 30), edited in Settings and shown under the title of every list they own, to everyone on it (grouped by owner on co-owned lists).
- **List photo.** Owners can give a list a photo (scaled to 1600px wide in the browser, stored privately, shown to everyone on the list through signed links). It's the banner on the list page and the cover on its card.
- **Sharing.** Each list has a share link (`https://wishfolio.org/join/<code>`). Anyone who opens it and signs in finds the list under **Shopping for**. A new link can be made at any time; the old one stops working.
- **Reservations.** Buyers reserve gifts (or some of a gift wanted in quantity), mark them bought, or release them. Every buyer sees who reserved what, so nobody buys the same thing twice.
- **The surprise rule.** A list's owners never receive reservation data. The API builds the owner's view field by field from the list and its gifts only (`ownerView` in `backend/src/lib/views.mjs`), so nothing about reservations reaches an owner's browser, not even in developer tools. Unit tests check every owner response for it.
- **Co-owners.** An owner can add co-owners by email (for a couple's registry). They get an email and the list appears when they next sign in. Co-owners can't see reservations either.
- **Passwordless sign-in that stays signed in.** Enter your email, get a 6-digit code, done; new addresses get an account automatically. The 90-day Cognito refresh token is kept in an HttpOnly, Secure, SameSite=Strict cookie that wishfolio.org sets itself (`backend/src/lib/session.mjs`), never in the page, so Safari keeps it for the full 90 days (`StaySignedInDays` in `template.yaml`). Opening the site checks the cookie first and goes straight to your lists.
- **Changing your email.** Settings → pencil next to the email: Cognito emails a code to the new address (`UpdateUserAttributes` / `VerifyUserAttribute`; the pool keeps the old address active until it's confirmed). Everything is keyed by the Cognito account ID, so lists stay put; `GET /me` carries the new address onto the profile and the owner entries of the person's lists.
- **Help.** `frontend/help.html` explains every screen, so the screens stay free of instructions.

Coming later: emailing the share link from the app.

## Architecture

The website calls the API at `/api/...` on its own address. Serverless on AWS, defined in one AWS SAM template (`template.yaml`) and deployed by `scripts/deploy.sh`, which runs the tests first. The same stack as Occasions Address Book and the Vehicle Maintenance Tracker.

```mermaid
flowchart LR
    browser(["Browser<br/>single-page app"])
    cf["CloudFront<br/>wishfolio.org"]
    web[("S3<br/>frontend/")]
    cognito["Cognito user pool<br/>Essentials, email codes"]
    msg["Lambda<br/>code email in app style"]
    api["API Gateway HTTP API<br/>+ Lambda"]
    ddb[("DynamoDB<br/>single table")]
    ses["SES<br/>wishfolio.org"]

    browser --> cf --> web
    browser -- "sign-in (USER_AUTH, EMAIL_OTP)" --> cognito
    cognito --> msg
    cognito -- "codes" --> ses
    browser -- "ID token" --> api --> ddb
    api -- "co-owner emails" --> ses
```

- **Frontend:** plain HTML, CSS and JavaScript modules in `frontend/` (no build step). `auth.js` talks to Cognito's JSON API directly; `app.js` is the app. Dialogs are the app's own, never the browser's.
- **Sign-in:** Cognito on the **Essentials** feature plan, which passwordless email codes need. The API's `/auth/*` routes do the Cognito calls: `SignUp` with no password for new addresses (the `ConfirmSignUp` session signs them straight in), `InitiateAuth` with `USER_AUTH` and `EMAIL_OTP` for everyone else. They put the 90-day refresh token in an HttpOnly cookie and hand the page only short-lived ID and access tokens (kept in memory); `/auth/refresh` turns the cookie into fresh ones. Cognito sends through SES with the app's own email design (`CognitoMessageFunction`).
- **One address:** CloudFront serves the website and, under `/api/*`, the API, so the sign-in cookie is the site's own (first-party). A CloudFront Function (`SiteRouter`) serves the app for paths like `/join/<code>` and sends www to the main domain.
- **API:** one Lambda (`backend/src/handlers/api.mjs`) behind an HTTP API; every route needs a Cognito ID token.
- **Data:** one DynamoDB table; the key layout is described at the top of `backend/src/lib/repo.mjs`. Reservations are written in a transaction with a per-gift count, so two people can't reserve more than the quantity wanted.

## API

| Route | Who | |
|---|---|---|
| `POST /auth/start`, `/auth/verify`, `/auth/refresh`, `/auth/signout` | anyone (no token) | sign-in; sets and clears the 90-day cookie |
| `GET /me`, `PUT /me` | anyone signed in | profile (name) and your lists |
| `POST /me/test-email` | anyone signed in | sends a fixed test message to `to` (default: your email), 5 an hour |
| `POST /lists` | anyone | new list |
| `GET /lists/:id` | owners, buyers | owner view or buyer view |
| `PUT /lists/:id`, `DELETE /lists/:id` | owners | |
| `POST /lists/:id/items`, `PUT`/`DELETE /lists/:id/items/:itemId` | owners | gifts |
| `POST /lists/:id/items-bulk` | owners | several gifts at once: `update` (only the fields sent), `remove`, or `move` |
| `GET /lists/:id/items/:itemId/givers` | owners | who bought it (else who reserved it), only once the list's event date has passed; `null` before that. A blank `from` on receive is filled the same way |
| `PUT /lists/:id/items/:itemId/received`, `DELETE …/received` | owners | mark a gift received (`on`, `from`, `event`, `note`), or undo; bulk: `action: 'receive'` with `set`. Shoppers stop seeing received gifts |
| `POST /lists/:id/items/:itemId/move` | owners (of both lists) | carry a gift over to another list (fresh copy, no reservations; the old list loses it as if removed) |
| `PUT`/`DELETE /lists/:id/items/:itemId/reservation` | buyers | reserve (`qty`, `status`: reserved or purchased), release |
| `POST /lists/:id/owners`, `DELETE /lists/:id/owners/:subOrEmail` | owners | co-owners |
| `POST /lists/:id/share-code` | owners | new share link |
| `POST /lists/:id/photo`, `POST /lists/:id/photo/:pid/complete`, `DELETE /lists/:id/photo` | owners | list photo |
| `POST /me/avatar`, `POST /me/avatar/:aid/complete`, `DELETE /me/avatar` | anyone | profile photo |
| `DELETE /lists/:id/membership` | owners, buyers | leave a list |
| `POST /join/:code` | anyone | open a share link (joins a Secret Santa before the draw) |
| `POST /santas` | anyone | create a Secret Santa (name, budget, theme, date, notes); the creator organizes and takes part |
| `PUT /lists/:id/wish` | Secret Santa people | what this person would like (optional) |
| `POST /lists/:id/invites`, `DELETE /lists/:id/invites/:email` | organizer | email invitations |
| `DELETE /lists/:id/people/:sub` | organizer | take someone out (undoes a draw) |
| `PUT /lists/:id/exclusions` | organizer | pairs who can't draw each other (undoes a draw) |
| `POST /lists/:id/draw`, `DELETE /lists/:id/draw` | organizer | draw names (`{ redraw: true }` to draw again) and email everyone; undo the draw |
| `POST /link-details` | anyone | name, price and picture read from a product link |

### Browser extension

`extension/` is a Manifest V3 web extension (Safari first; Chrome and Edge load it as is). Its toolbar
button opens a small panel that reads the product's name, price and picture from the current page
(standard product tags, then what the page visibly shows; no per-shop rules) and adds it to a list.
The panel signs in with the email code and keeps its own 90-day sign-in (`client: 'extension'` on the
`/auth` routes). The API function answers CORS itself for extension addresses and `DevOrigin`. See
`extension/README.md`. (`/add?url=…` on the site is the same form as a page, for links and bookmarks.)

### Secret Santa

A Secret Santa is a list with `kind: 'santa'` (code in `backend/src/lib/santa.mjs`). The draw matches the
whole group at once with a randomized backtracking search, so it never dead-ends on the last person
and reports impossible exclusions instead of producing a broken draw. Each match is a `MATCH#<giver>`
record that is only ever read for that giver; no view, the organizer's included, contains anyone
else's match.

## Deploying

Each Lambda function is bundled into a single file by esbuild during `sam build` (the `Metadata`
blocks in `template.yaml`), so the build never copies `node_modules`. The AWS clients the tests use
as devDependencies come from the Lambda runtime and are marked `External`.

Needs the AWS CLI, AWS SAM CLI and Node.js 22.

```bash
./scripts/deploy.sh --profile default
```

The first deploy also needs the domain and sender:

```bash
APP_DOMAIN=wishfolio.org APP_ALT_DOMAIN=www.wishfolio.org APP_CERT_ARN=arn:aws:acm:us-east-1:... \
  ./scripts/deploy.sh --profile default
```

Later deploys remember them. The script uploads only website files that changed (compared by MD5 with what's in the bucket) and clears only those paths from CloudFront.

## Tests

```bash
cd backend && npm test
```

## License

Copyright © 2026 Mike Szmansky. All rights reserved.
