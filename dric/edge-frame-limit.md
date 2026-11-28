# Edge WebSocket frame limit (128 KB)

The editor is published through Cloudflare. Cloudflare drops a WebSocket message
larger than roughly 128 KB by resetting the connection; the browser reports
close code `1006` and the editor shows "The server has been disconnected".

Two normal editor messages exceed that budget for bitmap content:

1. **Tiles** – the stock 256 px tile of a photo can produce a delta message of
   160 KB or more.
2. **Shape selection SVG** – `rendershapeselection` returns an SVG that embeds
   the whole bitmap (the user's 553 KB image produced a 742 KB message).

## Fix

`dric/branding/branding.js`:

- sets `window.tileSize = 128` before `global.js`/`bundle.js` run, so the client
  grid and the `tiletwipwidth` sent to the server stay consistent at 128 px;
- drops outgoing `rendershapeselection` requests. Selection handles and all
  commands still work; the upstream iOS app skips the same request for
  tdf#123874.

## Prebuilt bundle hotfix

The client bundle in the pinned shell (`cc5614c`) ignores `window.tileSize` for
the tile manager and hard-codes 256 through a config object. The deployed image
therefore patches the built `bundle.js` at
`/usr/share/coolwsd/browser/dist/bundle.js`:

```
this.tileSize=r.tileSize                  -> this.tileSize=128
options:{tileSize:r.<newline>tileSize     -> options:{tileSize:128
```

A build from the current source should already use `window.tileSize` in
`BitmapTileManager`; verify with `clientzoom tilepixelwidth=128` before dropping
the bundle patch.

## Cache busting

`branding-assets/cool-branded.html` must reference the bundle/global/branding
files with a fresh `?v=` token whenever these change. Cloudflare caches
`bundle.js?v=20261126-3` for hours, which previously left browsers on an old
client while the engine had already been updated.

## Verification

`clientzoom tilepixelwidth=128` and `tilecombine ... width=128` in DevTools.
Public-path E2E: insert a 553 KB image, click it, drag it, wait 45 s, reload:
no `1006`, largest received frame 112 KB (the Properties sidebar `jsdialog`).
