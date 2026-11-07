# Original knowledge panel in Harness

The native Harness page uses the original `renderer/app.mjs` module graph and the same `host-tokens.css`, `styles.css`, memory overview and spreadsheet styles as PI. The build wraps this graph in a per-instance factory with explicit document/window/lifecycle bindings. There is no independent four-tab interface or manual-save editor.

`page.mjs` owns one ShadowRoot and calls `mountOriginalPanel` from the build-time `bone:original-panel` module. The management surface is a native React Slot leaf, not an HTML iframe. The only iframe is the original imported HTML preview with opaque-origin `allow-scripts` sandbox and CSP. Host React stays external. `panel-environment.mjs` confines queries, mutation locks, overlays, drag events, locale and timers to the owned instance; global pointer release and outside-menu events have bounded listeners removed on disposal. It never reassigns host globals or changes the host document's language.

The original two tabs, file tree, reading/editor modes, 350 ms autosave, source-linked memory fields, overview and preview are reused. Ordinary saves preserve the editor node, focus, selection and continued typing. PI's own window chrome remains unchanged; Harness supplies the same control style's More menu for import, personal preferences, context and export. Unsupported directory removal, file reveal and external opening remain disabled according to host capabilities.

Page title versions are derived from the running host snapshot: knowledge `0.3.7` and DSH adapter `0.1.1`. Project ownership stays with the Gateway-resolved session; returned workspacePath is an expected-context assertion.

Run the regression fixtures using an already provisioned React/esbuild/playwright-core toolchain and system Chrome:

```sh
BONE_WIKI_UI_TEST_MODULE_ROOT=/absolute/path/to/provisioned/toolchain \
  node --test adapters/dsh/client/browser.test.mjs
```

The tests use the real WikiService and common renderer to compare typography and tree widths with a canonical PI page, exercise delayed automatic saves, menus, two projects/locales, host isolation, pointer and drag behavior, close/abort and StrictMode replacement. Missing browser tooling produces an explicit skip and is not a pass. No dependencies are installed by tests.

`adapters/dsh/tests/native-flow.py` is the separate actual Harness Web acceptance path. It checks the expected project before writes, title versions, the two tabs, delayed autosave with continued typing, rename/read/search, memory association/recall, original menu entries and HTML/XLSX imports. DSH's default workspace is not isolated by DSH_HOME; explicitly select an owned project and save only private test browser state.
