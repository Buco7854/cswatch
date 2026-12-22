import { appendFile } from 'node:fs/promises';

// Docusaurus still uses consumers of the deprecated type guards removed in domutils 4.
// Restore the re-exports from domhandler while using the patched upstream DOM algorithms.
const entry = import.meta.resolve('domutils');
const domutils = await import(entry);
const guards = ['isTag', 'isCDATA', 'isText', 'isComment', 'isDocument', 'hasChildren'];
const missing = guards.filter((name) => !(name in domutils));

if (missing.length) {
  await appendFile(new URL(entry), `\nexport { ${missing.join(', ')} } from 'domhandler';\n`);
}
