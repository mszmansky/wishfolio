# Wishfolio browser extension

A toolbar button that adds the gift on the current page to a Wishfolio list.

Clicking it reads the product's name, price and picture from the page, with no rules for particular
shops: first the standard product tags shops publish (schema.org data, microdata, Open Graph), then
what the page visibly shows (the biggest picture and the most prominent price near the top). It then opens `https://wishfolio.org/add` in a tab
next to the shop's tab with those filled in. You pick the list and press **Add gift**. Anything the page didn't
give is looked up from the link, like pasting a link in Wishfolio.

The window is the Wishfolio website, so it uses your normal Wishfolio sign-in. The extension reads
a page only when you click its button, and stores nothing. It asks for website access
(`host_permissions`) because Safari doesn't list an extension under Settings > Websites, or let it
read the page on a click, with `activeTab` alone; Safari still lets you choose which sites to allow.

## Safari (Mac)

Safari extensions ship inside a small Mac app. Convert this folder with Xcode's tool:

```bash
xcrun safari-web-extension-converter extension --project-location safari --app-name Wishfolio --bundle-identifier org.wishfolio.extension --macos-only
```

Then build and run the `Wishfolio` scheme in Xcode, and turn the extension on in Safari's settings.

## Chrome, Edge, Brave

Open the extensions page, turn on developer mode, choose **Load unpacked** and pick this folder.
