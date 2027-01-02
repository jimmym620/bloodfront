# 16. Publishing

At the end you have a folder you can put on any web host.

```sh run
bun run build
```

`build` compiles the simulation to WebAssembly, type-checks the page and writes `dist/`. Upload that
folder to a static host. WebGPU works only on `https://` pages (and on `localhost`).

- `dist/` is built for the site's root. For a subfolder, set Vite's `base` and pass `wasmUrl` and
  your asset paths to match.
- Publish the [MIT license](../../LICENSE) and `THIRD_PARTY_NOTICES.md` of the engine with your game's
  own notices.
- Keep the engine version pinned. `bun run bloodfront upgrade` moves to a newer one, and old saves
  still load.

Next: [17. The map editor](17-map-editor.md)
