/** Regenerate the fixed publication allowlist from the worker's verified inventory and VPK index. */
import { readFile, writeFile } from 'node:fs/promises';
import { readVpkDirectory } from './source2-dependencies.mjs';
const [inventoryFile, indexFile] = process.argv.slice(2);
if (!inventoryFile || !indexFile)
  throw Error('Provide official-inventory.json and its verified pak01_dir.vpk.');
const inventory = JSON.parse(await readFile(inventoryFile, 'utf8'));
if (inventory.appId !== 730 || inventory.depotId !== 2347770)
  throw Error('Expected the official CS2 inventory.');
const index = await readVpkDirectory(indexFile);
const maps = inventory.maps
  .map((row) => row.map)
  .filter(
    (map) =>
      /^[a-z][a-z0-9_]{1,79}$/.test(map) &&
      index.entries.has(`panorama/images/map_icons/screenshots/720p/${map}_png.vtex_c`),
  )
  .sort();
if (!maps.includes('de_mirage') || maps.length > 32 || new Set(maps).size !== maps.length)
  throw Error('Unexpected official preview set.');
// Preserve discovery order for installations with the original four previews.
const first = ['de_mirage', 'de_dust2', 'de_ancient', 'de_cache'];
const ordered = [
  ...first.filter((map) => maps.includes(map)),
  ...maps.filter((map) => !first.includes(map)),
];
await writeFile(
  new URL('../../shared/map-previews.json', import.meta.url),
  JSON.stringify({ schemaVersion: 1, maps: ordered }, null, 2) + '\n',
);
