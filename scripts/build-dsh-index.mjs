import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const value = (flag, fallback) => args.includes(flag) ? args[args.indexOf(flag) + 1] : fallback;
const bundle = path.resolve(value('--bundle', path.join(root, 'dist/dsh-project-wiki')));
const output = path.resolve(value('--out', path.join(root, 'dist/dsh-index.json')));
const manifest = JSON.parse(await fs.readFile(path.join(bundle, 'package.json'), 'utf8'));
const index = { format: 1, title: { en: 'BoneProjectWiki for DeepSeek Harness', zh: 'BoneProjectWiki DSH 插件索引' }, description: { en: 'Verified published releases. Empty while publication is pending.', zh: '仅列出已核验的公开版本；待发布时列表为空。' }, plugins: [] };
if (args.includes('--published')) {
  const registry = new URL(value('--registry', 'https://registry.npmjs.org/'));
  if (registry.protocol !== 'https:' || registry.username || registry.password || registry.search || registry.hash) throw new Error('A credential-free HTTPS registry is required');
  if (!registry.pathname.endsWith('/')) registry.pathname += '/';
  const response = await fetch(new URL(encodeURIComponent(manifest.name), registry), { redirect: 'error', signal: AbortSignal.timeout(30000) });
  if (!response.ok) throw new Error(`Published package verification failed: HTTP ${response.status}`);
  const bytes = await response.arrayBuffer();
  if (bytes.byteLength > 8 * 1024 * 1024) throw new Error('Registry metadata exceeds 8 MiB');
  const metadata = JSON.parse(new TextDecoder().decode(bytes));
  const published = metadata.versions?.[manifest.version];
  const time = Date.parse(metadata.time?.[manifest.version]);
  if (metadata.name !== manifest.name || published?.name !== manifest.name || published.version !== manifest.version || !Number.isFinite(time)
      || published.private || published.deprecated || published.dsh?.bundle?.patch !== manifest.dsh.bundle.patch || published.engines?.dsh !== manifest.engines.dsh
      || !published.dist?.integrity || !published.dist?.tarball) throw new Error('No matching published bundle provenance');
  const locales = await Promise.all(['en', 'zh'].map(async locale => [locale, JSON.parse(await fs.readFile(path.join(bundle, 'locale', `${locale}.json`), 'utf8')).meta]));
  const icon = await fs.readFile(path.join(bundle, 'icon.svg'));
  index.plugins.push({ name: manifest.name, title: Object.fromEntries(locales.map(([locale, meta]) => [locale, meta.title])), description: Object.fromEntries(locales.map(([locale, meta]) => [locale, meta.description])), icon: `data:image/svg+xml;base64,${icon.toString('base64')}`, author: manifest.author, homepage: manifest.homepage, versions: [{ version: manifest.version, publishTimestamp: Math.floor(time / 1000), source: { type: 'npm', registry: registry.href }, engines: { dsh: manifest.engines.dsh } }] });
}
await fs.mkdir(path.dirname(output), { recursive: true });
await fs.writeFile(output, JSON.stringify(index, null, 2) + '\n');
console.log(index.plugins.length ? `Verified published index: ${output}` : `Pending-publication index (no install entries): ${output}`);
