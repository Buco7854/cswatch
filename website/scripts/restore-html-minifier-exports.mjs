import { readFile, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';

// Docusaurus and html-webpack-plugin load the minifier with require().
// Node 26 can load the patched replacement's ES module through that entry point.
const require = createRequire(import.meta.url);
const requireFromDocusaurus = createRequire(require.resolve('@docusaurus/core/package.json'));
const consumers = ['@docusaurus/bundler', 'html-webpack-plugin'];
const manifestPaths = new Set(
  consumers.map((consumer) => {
    const requireFromConsumer = createRequire(requireFromDocusaurus.resolve(consumer));
    return requireFromConsumer.resolve('html-minifier-terser/package.json');
  }),
);

for (const manifestPath of manifestPaths) {
  const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
  const entry = manifest.exports['.'];
  if (!entry.require) {
    entry.require = entry.import;
    await writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
  }
}
