import fs from 'node:fs/promises';
import path from 'node:path';

/** Compile the unchanged panel module graph into a per-slot factory with local DOM bindings. */
export async function originalPanelPlugin(esbuild, root) {
  const compiled = await esbuild.build({
    absWorkingDir: root, entryPoints: ['renderer/app.mjs'], bundle: true, write: false,
    platform: 'browser', format: 'cjs', target: 'es2022', legalComments: 'inline',
  });
  const styles = (await Promise.all(['host-tokens.css', 'styles.css', 'memory-overview.css', 'spreadsheet.css']
    .map(file => fs.readFile(path.join(root, 'renderer', file), 'utf8')))).join('\n');
  const scopedStyles = styles.replace(/:root/g, '.wiki-document')
    .replace(/\bhtml,\s*body\s*\{/g, '.wiki-document {')
    .replace(/(^|\n)body\s*\{/g, '$1.wiki-document {')
    .replace(/@media\s*\(max-width:\s*(\d+)px\)/g, '@container wiki-panel (max-width: $1px)')
    .replace(/100(?:d?vh)/g, '100cqh').replace(/100vw/g, '100cqw');
  const content = `export const panelStyles=${JSON.stringify(scopedStyles)};\nexport function mountOriginalPanel(environment){
const {document,window,setTimeout,clearTimeout,requestAnimationFrame,cancelAnimationFrame,URL,FileReader,matchMedia}=environment;
const module={exports:{}};const exports=module.exports;
${compiled.outputFiles[0].text}
return module.exports;
}\n`;
  return {
    name: 'original-project-wiki-panel',
    setup(build) {
      build.onResolve({ filter: /^bone:original-panel$/ }, () => ({ path: 'original-panel', namespace: 'bone-panel' }));
      build.onLoad({ filter: /.*/, namespace: 'bone-panel' }, () => ({ contents: content, loader: 'js' }));
    },
  };
}
