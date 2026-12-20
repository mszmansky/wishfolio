# Wishfolio browser extension

A toolbar button that adds the gift on the current page to a Wishfolio list.

Clicking it opens a small Wishfolio panel right under the button and reads the product's name, price and picture from the page, with no rules for particular
shops: first the standard product tags shops publish (schema.org data, microdata, Open Graph), then
what the page visibly shows (the biggest picture and the most prominent price near the top). The panel shows the gift with
those filled in; you pick the list and press **Add gift**. Anything the page didn't give is looked up
from the link, like pasting a link in Wishfolio.

The panel signs in with the same email code as wishfolio.org, once. The website's sign-in cookie
can't be used from an extension, so the API gives the extension its own 90-day sign-in
(`{ client: 'extension' }` on `/api/auth/verify`, `/refresh` and `/signout`), kept in the
extension's own storage. The API answers the extension's cross-origin requests itself (CORS for
`safari-web-extension://`, `chrome-extension://` and `moz-extension://` addresses, bearer token
only). The extension reads a page only when you click its button.

## Safari (Mac)

Safari extensions ship inside a small Mac app. Convert this folder with Xcode's tool:

```bash
xcrun safari-web-extension-converter extension --project-location safari --app-name Wishfolio --bundle-identifier org.wishfolio.extension --macos-only
```

Then build and run the `Wishfolio` scheme in Xcode, and turn the extension on in Safari's settings.

## Chrome, Edge, Brave

Open the extensions page, turn on developer mode, choose **Load unpacked** and pick this folder.
