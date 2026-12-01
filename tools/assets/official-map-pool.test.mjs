import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mapGroupMaps } from './official-map-pool.mjs';
import { applySourcePatch } from './prepare-toolchain.mjs';
import { toolchainPins } from './toolchain-pins.mjs';

const modes = `// comment "mapgroups"
"GameModes.txt"
{
	"gameTypes" { "classic" { "gameModes" { "competitive" { "mapgroupsMP" { "mg_active" "" } } } } }
	"mapgroups"
	{
		"mg_active"
		{
			"name"			"mg_active"
			"maps"
			{
				"de_ancient"	""
				"de_dust2"		""
				de_mirage		""
				"de_dust2"		""
				"Bad Name"		""
			}
		}
		"mg_rush_001" { "maps" { "rush_001" "" } }
	}
}`;

test('the active-duty group lists only its own bare map names, once each', () => {
  assert.deepEqual(mapGroupMaps(modes), ['de_ancient', 'de_dust2', 'de_mirage']);
  assert.deepEqual(mapGroupMaps(modes, 'mg_rush_001'), ['rush_001']);
  assert.deepEqual(mapGroupMaps('"x" { "mapgroups" { } }'), []);
});

test('malformed or oversized game modes are refused', () => {
  for (const text of ['"a" {', '"a" { } }', '"a" "b" "c"', '"open', '{ }'])
    assert.throws(() => mapGroupMaps(text));
  assert.throws(() => mapGroupMaps('"a" "b" '.repeat(300000)));
  const deep = '"k" {'.repeat(30) + '}'.repeat(30);
  assert.throws(() => mapGroupMaps(deep));
});

test('the pinned downloader patch applies exactly once or stops preparation', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'cswatch-patch-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const [patch] = toolchainPins.patches;
  const file = join(root, patch.file);
  await mkdir(join(file, '..'), { recursive: true });
  const original = `class A {\n    private static bool IsUsableCdnServer(Server server) => server.AllowedAppIds.Length == 0\n${patch.find}\n}\n`;
  await writeFile(file, original);
  await applySourcePatch(root, patch);
  const patched = await readFile(file, 'utf8');
  assert.ok(patched.includes('server.Protocol == Server.ConnectionProtocol.HTTPS;'));
  assert.ok(!patched.includes(patch.find + '\n'));
  // Already patched, missing or duplicated text never builds a tool silently.
  await assert.rejects(applySourcePatch(root, patch), /exactly once/);
  await writeFile(file, original.replace(patch.find, patch.find + '\n' + patch.find));
  await assert.rejects(applySourcePatch(root, patch), /exactly once/);
  await assert.rejects(applySourcePatch(root, { ...patch, file: '../outside.cs' }), /Invalid/);
});
