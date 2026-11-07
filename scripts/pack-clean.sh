#!/usr/bin/env bash
# Stage runtime files only; tests and development fixtures never ship.
set -euo pipefail
root="$(cd "$(dirname "$0")/.." && pwd)"
stage="$(mktemp -d "${PI_SCRATCH_DIR:-${TMPDIR:-/tmp}}/bone-project-wiki-pack.XXXXXX")"
trap 'rm -rf "$stage"' EXIT
cp "$root/manifest.json" "$root/main.js" "$root/core.cjs" "$root/service.cjs" "$root/extension.mjs" "$root/README.md" "$root/CHANGELOG.md" "$stage/"
cp "$root/tool-contract.cjs" "$stage/"
cp "$root/memory-main.cjs" "$root/memory-maintenance.cjs" "$root/memory-admission.cjs" "$stage/"
cp "$root/document-links.cjs" "$root/document-memory.cjs" "$root/memory-policy.cjs" "$root/memory-context.mjs" "$stage/"
cp "$root/memory-selection.cjs" "$root/memory-presentation.cjs" "$stage/"
cp "$root/memory-diagnostics.cjs" "$root/memory-overview.cjs" "$root/memory-views.cjs" "$root/memory-removal.cjs" "$root/recall-traces.cjs" "$stage/"
cp "$root/memory-files.mjs" "$root/recall-trace-storage.mjs" "$stage/"
cp "$root/html-preview.cjs" "$stage/"
cp "$root/spreadsheet-preview.cjs" "$stage/"
cp "$root/search-records.cjs" "$stage/"
cp "$root/operation-errors.cjs" "$root/operation-scope.cjs" "$root/workspace-io.cjs" "$root/record-index.cjs" "$root/request-queue.cjs" "$root/request-runtime.cjs" "$stage/"
cp "$root/project-request-queues.cjs" "$stage/"
cp "$root/THIRD_PARTY_LICENSES.md" "$stage/"
mkdir -p "$stage/renderer"
cp "$root/renderer/index.html" "$root/renderer/styles.css" "$root/renderer/host-tokens.css" "$root/renderer/app.mjs" "$root/renderer/content.mjs" "$root/renderer/controls.mjs" "$root/renderer/i18n.mjs" "$stage/renderer/"
cp "$root/renderer/document-memory.mjs" "$stage/renderer/"
cp "$root/renderer/version.mjs" "$stage/renderer/"
cp "$root/renderer/memory-fields.mjs" "$stage/renderer/"
cp "$root/renderer/memory-overview.mjs" "$root/renderer/memory-overview.css" "$stage/renderer/"
cp "$root/renderer/html-preview.mjs" "$stage/renderer/"
cp "$root/renderer/focus-refresh.mjs" "$stage/renderer/"
cp "$root/renderer/sidebar.mjs" "$stage/renderer/"
cp "$root/renderer/file-tree.mjs" "$root/renderer/note-editor.mjs" "$root/renderer/latest-search.mjs" "$root/renderer/save-record.mjs" "$root/renderer/pointer-updates.mjs" "$stage/renderer/"
cp "$root/renderer/spreadsheet.mjs" "$root/renderer/spreadsheet.css" "$root/renderer/xlsx-archive.mjs" "$root/renderer/xlsx-values.mjs" "$root/renderer/xlsx-workbook.mjs" "$stage/renderer/"
cp "$root/renderer/markdown.mjs" "$root/renderer/marked.mjs" "$root/renderer/note-reader.mjs" "$stage/renderer/"
cp -R "$root/skills" "$stage/skills"
mkdir -p "$stage/docs"
cp "$root/docs/markdown-view.md" "$stage/docs/"
cp "$root/docs/xlsx-preview.md" "$stage/docs/"
cp "$root/docs/performance-optimizations.md" "$stage/docs/"
cp "$root/docs/operation-stage-two-contract.md" "$stage/docs/"
cp "$root/docs/memory-trigger-audit.md" "$root/docs/dsh-adapter.md" "$stage/docs/"
cp "$root/docs/memory-maintenance.md" "$stage/docs/"
mkdir -p "$stage/adapters/dsh"
cp "$root/adapters/dsh/README.md" "$stage/adapters/dsh/"
cli="${PI_PLUGIN_CLI:-}"
if [ -z "$cli" ]; then
  if command -v pi-plugin >/dev/null 2>&1; then
    cli="$(command -v pi-plugin)"
  elif [ -n "${PI_DESKTOP_ROOT:-}" ] && [ -f "$PI_DESKTOP_ROOT/packages/plugin-devkit/dist/cli.js" ]; then
    cli="$PI_DESKTOP_ROOT/packages/plugin-devkit/dist/cli.js"
  fi
fi
if [ -z "$cli" ]; then
  echo 'Set PI_PLUGIN_CLI to the plugin-devkit CLI.' >&2
  exit 1
fi
case "$cli" in
  *.js) node "$cli" pack "$stage" --out "$root/dist" ;;
  *) "$cli" pack "$stage" --out "$root/dist" ;;
esac
