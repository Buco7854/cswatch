/** The game's own active-duty map group, read from the pinned official `gamemodes.txt`.
 * Asset-service only: fixed selector, manifest-pinned SHA-1 index, CRC-checked entry and a
 * bounded text reader that only collects names. It never executes or converts anything. */
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { deadlineSignal, runAssetProcess } from './asset-process.mjs';
import { readVpkDirectory } from './source2-dependencies.mjs';
import { parseSteamListing, checkedBatch, selectedSteamManifest } from './steam-assets-plan.mjs';
import { localDirectory } from './toolchain-security.mjs';
import { fileHash, checkStorage, checkFreeReserve } from './asset-storage.mjs';
import { prepareToolchain } from './prepare-toolchain.mjs';
import { markSteamRateLimit } from './official-map-inventory.mjs';

const MiB = 1024 ** 2;
export const officialMapPoolLimits = Object.freeze({
  sourceBytes: 2 * MiB,
  tokens: 400000,
  depth: 24,
  maps: 16,
  group: 'mg_active',
});
const indexName = 'game/csgo/pak01_dir.vpk',
  resource = 'gamemodes.txt';

/** KeyValues text: quoted or bare tokens, braces and `//` comments. Returns the bare map
 * names of one map group's `maps` block, or [] when the group is absent. */
export function mapGroupMaps(text, group = officialMapPoolLimits.group) {
  if (typeof text !== 'string' || text.length > officialMapPoolLimits.sourceBytes)
    throw Error('Official game modes exceed their bound.');
  const tokens = [];
  for (let i = 0; i < text.length;) {
    const c = text[i];
    if (c === '/' && text[i + 1] === '/') {
      const end = text.indexOf('\n', i);
      i = end < 0 ? text.length : end + 1;
    } else if (/\s/.test(c)) i++;
    else if (c === '{' || c === '}') {
      tokens.push(c);
      i++;
    } else if (c === '"') {
      const end = text.indexOf('"', i + 1);
      if (end < 0) throw Error('Unterminated official game modes string.');
      tokens.push({ value: text.slice(i + 1, end) });
      i = end + 1;
    } else {
      let end = i;
      while (end < text.length && !/[\s{}"]/.test(text[end])) end++;
      tokens.push({ value: text.slice(i, end) });
      i = end;
    }
    if (tokens.length > officialMapPoolLimits.tokens)
      throw Error('Official game modes exceed their token bound.');
  }
  // Walk key/value pairs, tracking the key path; collect keys under mapgroups/<group>/maps.
  const path = [],
    maps = [];
  let key;
  for (const token of tokens) {
    if (token === '{') {
      if (key === undefined || path.length >= officialMapPoolLimits.depth)
        throw Error('Malformed official game modes.');
      path.push(key.toLowerCase());
      key = undefined;
    } else if (token === '}') {
      if (!path.length || key !== undefined) throw Error('Malformed official game modes.');
      path.pop();
    } else if (key === undefined) key = token.value;
    else {
      if (
        path.length >= 3 &&
        path.at(-1) === 'maps' &&
        path.at(-2) === group &&
        path.at(-3) === 'mapgroups' &&
        /^[a-z][a-z0-9_]{1,79}$/.test(key) &&
        !maps.includes(key)
      )
        maps.push(key);
      key = undefined;
    }
  }
  if (path.length || key !== undefined) throw Error('Malformed official game modes.');
  return maps.slice(0, officialMapPoolLimits.maps);
}

/** Download only the pak01 index and `gamemodes.txt` from the pinned manifest and return the
 * active-duty map names. The caller intersects them with the verified official inventory. */
export async function readOfficialMapPool(options, adapters = {}) {
  const manifest = selectedSteamManifest(options.manifest);
  const signal = deadlineSignal(options.signal, 10 * 60 * 1000);
  const cache = resolve(options.cache);
  await localDirectory(cache, true);
  const game = join(cache, 'steam');
  await localDirectory(game, true);
  const tools = await (adapters.prepareToolchain ?? prepareToolchain)({
    cache: resolve(options.toolchainCache),
    signal,
  });
  const stage = await mkdtemp(join(cache, 'pool-install-'));
  const pins = join(stage, 'manifests'),
    home = join(stage, 'home'),
    temporary = join(stage, 'tmp');
  try {
    for (const path of [pins, home, temporary]) await localDirectory(path, true);
    await writeFile(
      join(pins, 'manifest_2347770.txt'),
      `Content Manifest for Depot 2347770\n\nManifest ID / date     : ${manifest} / official map pool\n`,
      { flag: 'wx', mode: 0o600 },
    );
    let sequence = 0;
    const steam = async (args, label) => {
      try {
        return await (adapters.run ?? runAssetProcess)(tools.downloader, args, {
          cwd: stage,
          home,
          temporary,
          signal,
          timeoutMs: 120000,
          log: join(stage, `${++sequence}-${label}.log`),
          storageGuard: () => checkFreeReserve(cache, options.assets ?? cache),
        });
      } catch (error) {
        markSteamRateLimit(error);
        throw error;
      }
    };
    const download = async (records) => {
      records = checkedBatch(records);
      if (!records.length) return;
      await checkStorage(
        cache,
        options.assets ?? cache,
        records.reduce((sum, x) => sum + x.bytes, 0) + 64 * MiB,
      );
      await writeFile(
        join(stage, 'files.json'),
        JSON.stringify({ 2347770: records.map((x) => x.selector) }),
        { mode: 0o600 },
      );
      await steam(
        ['track', '730', '--anonymous', '--output', game, '--manifests', pins, '--save-manifest'],
        'pool-download',
      );
    };
    const listing = await steam(
      ['ls', '730', `2347770:${manifest}`, '--anonymous', '--', indexName],
      'pool-index-list',
    );
    const plan = parseSteamListing(listing.stdout, [indexName]);
    if (plan.manifest !== manifest)
      throw Object.assign(Error('Official map pool manifest mismatch.'), {
        code: 'SOURCE_MAP_MISMATCH',
      });
    await download(plan.files.map((x) => ({ selector: x.file, bytes: x.bytes })));
    for (const file of plan.files)
      if ((await fileHash(join(game, file.file), 'sha1', file.bytes)) !== file.sha1)
        throw Object.assign(Error('Official map pool index hash mismatch.'), {
          code: 'SOURCE_MAP_MISMATCH',
        });
    const index = await (adapters.index ?? readVpkDirectory)(join(game, indexName));
    const entry = index.entries.get(resource);
    if (!entry || entry.length + entry.preloadBytes > officialMapPoolLimits.sourceBytes)
      throw Error('Official game modes are unavailable.');
    let bytes = await index.readEntry(resource);
    if (!bytes) {
      await download([
        { selector: `${indexName}:${entry.resource}`, bytes: entry.length + entry.preloadBytes },
      ]);
      bytes = await index.readEntry(resource);
    }
    if (!bytes) throw Error('Official game modes failed their CRC check.');
    return mapGroupMaps(bytes.toString('utf8'));
  } finally {
    await rm(stage, { recursive: true, force: true });
  }
}
