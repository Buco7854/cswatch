import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildWeaponTracers, tracerSystem, weaponTracers } from './update-weapon-tracers.mjs';

// Synthetic S2V text decompiles laid out like the pinned game's files (tabs, KV3 blocks).
const weapons = `{
\t_class = "CEntitySubclassVDataBase"
\tweapon_ak47 =
\t{
\t\t_class = "weapon_ak47"
\t\tm_szTracerParticle = resource_name:"particles/weapons/cs_weapon_fx/weapon_tracers_assrifle.vpcf"
\t\tm_nTracerFrequency = 3
\t}
\tweapon_m4a1_silencer =
\t{
\t\tm_szTracerParticle = resource_name:"particles/weapons/cs_weapon_fx/weapon_tracers_assrifle.vpcf"
\t\tm_nTracerFrequency = [ 3, 0 ]
\t}
\tweapon_knife =
\t{
\t\tm_nTracerFrequency = 0
\t}
}`;

const literal = (field, value) => `\t\t\t${field} =
\t\t\t{
\t\t\t\tm_nType = "PF_TYPE_LITERAL"
\t\t\t\tm_nMapType = "PF_MAP_TYPE_DIRECT"
\t\t\t\tm_flLiteralValue = ${value}
\t\t\t}`;
const op = (kind, ...fields) => `\t\t{
\t\t\t_class = "${kind}"
${fields.join('\n')}
\t\t},`;
const system = (...ops) => `{
\t_class = "CParticleSystemDefinition"
\tm_Operators =
\t[
${ops.join('\n')}
\t]
}`;

const random = (field, min, max) => `\t\t\t${field} =
\t\t\t{
\t\t\t\tm_nType = "PF_TYPE_RANDOM_UNIFORM"
\t\t\t\tm_flRandomMin = ${min}
\t\t\t\tm_flRandomMax = ${max}
\t\t\t}`;

const assrifle = system(
  op(
    'C_INIT_MoveBetweenPoints',
    literal('m_flSpeedMin', '20500.0'),
    literal('m_flSpeedMax', '20500.0'),
  ),
  // The alpha (output field 7) and trail time (field 10) are not the radius; a scaling
  // initializer on field 10 is not its value.
  op(
    'C_INIT_InitFloat',
    random('m_InputValue', '0.627451', '0.686275'),
    '\t\t\tm_nOutputField = 7',
  ),
  op('C_INIT_InitFloat', random('m_InputValue', '0.085', '0.1'), '\t\t\tm_nOutputField = 10'),
  op(
    'C_INIT_InitFloat',
    literal('m_InputValue', '5.0'),
    '\t\t\tm_nOutputField = 10',
    '\t\t\tm_nSetMethod = "PARTICLE_SET_SCALE_INITIAL_VALUE"',
  ),
  op('C_INIT_InitFloat', literal('m_InputValue', '1.0')),
  op('C_INIT_DistanceToCPInit', '\t\t\tm_nFieldOutput = 1', literal('m_flInputMax', '180.0')),
  op(
    'C_OP_FadeAndKillForTracers',
    '\t\t\tm_flStartFadeInTime = 0.2',
    '\t\t\tm_flStartAlpha = 0.0',
    '\t\t\tm_flStartFadeOutTime = 0.95',
    '\t\t\tm_flEndFadeInTime = 0.3',
  ),
  op(
    'C_OP_RenderTrails',
    '\t\t\tm_flMaxLength = 1200.0',
    '\t\t\tm_flLengthFadeInTime = 0.08',
    '\t\t\tm_flMinSize = 0.00075',
    '\t\t\tm_flMaxSize = 0.002',
    literal('m_flRadiusScale', '0.5'),
    '\t\t\tm_nOutputBlendMode = "PARTICLE_OUTPUT_BLEND_MODE_ADD"',
  ),
  op(
    'C_OP_RenderTrails',
    '\t\t\tm_flMaxLength = 1200.0',
    literal('m_flRadiusScale', '0.75'),
    '\t\t\tm_nOutputBlendMode = "PARTICLE_OUTPUT_BLEND_MODE_BLEND_ADD"',
  ),
);
const rope = system(
  op('C_INIT_InitFloat', literal('m_InputValue', '2.5')),
  op('C_OP_ColorInterpolate', '\t\t\tm_ColorFade = [ 229, 172, 112, 255 ]'),
  op(
    'C_OP_RenderRopes',
    literal('m_flTextureVWorldSize', '100.0'),
    literal('m_flTextureVScrollRate', '-18000.0'),
    literal('m_flRadiusScale', '0.75'),
  ),
);

test('each firearm keeps its official tracer system and frequency (and secondary mode)', () => {
  assert.deepEqual(weaponTracers(weapons), {
    ak47: { system: 'weapon_tracers_assrifle', frequency: [3, 3] },
    m4a1_silencer: { system: 'weapon_tracers_assrifle', frequency: [3, 0] },
  });
});

test('a trail system gives what the game draws: speed, colour, size, alpha, trail and fade', () => {
  assert.deepEqual(tracerSystem(assrifle), {
    renderer: 'trails',
    speed: 20500,
    colorMin: [255, 255, 255],
    colorMax: [255, 255, 255],
    radius: 1,
    alpha: [0.627451, 0.686275],
    trailTime: [0.085, 0.1],
    // Fields the file leaves out keep the editor's defaults (fade out to 0 at the end).
    fade: {
      startFadeIn: 0.2,
      endFadeIn: 0.3,
      startFadeOut: 0.95,
      endFadeOut: 1,
      startAlpha: 0,
      endAlpha: 0,
    },
    lifetimeDistance: 180,
    layers: [
      {
        radiusScale: 0.5,
        minLength: 0,
        maxLength: 1200,
        lengthFadeIn: 0.08,
        minSize: 0.00075,
        maxSize: 0.002,
        blend: 'add',
      },
      {
        radiusScale: 0.75,
        minLength: 0,
        maxLength: 1200,
        lengthFadeIn: 0,
        minSize: 0,
        maxSize: 5000,
        blend: 'blend-add',
      },
    ],
  });
  // A rope scrolls its texture: the scroll rate is its speed, one texture length its streak.
  assert.deepEqual(tracerSystem(rope), {
    renderer: 'ropes',
    speed: 18000,
    segment: 100,
    colorFade: [229, 172, 112],
    radius: 2.5,
    layers: [{ radiusScale: 0.75, blend: 'add' }],
  });
  assert.deepEqual(tracerSystem(system(op('C_OP_RenderSprites'))), { renderer: 'other' });
});

test('the build reads every referenced system and records its source', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'cswatch-tracers-'));
  try {
    await writeFile(join(dir, 'weapon_tracers_assrifle.vpcf'), assrifle);
    const source = { depot: 2347770, manifest: '1' };
    const result = await buildWeaponTracers({ weaponsText: weapons, systemsDir: dir, source });
    assert.equal(result.schemaVersion, 2);
    assert.deepEqual(result.source, source);
    assert.deepEqual(Object.keys(result.systems), ['weapon_tracers_assrifle']);
    // The checked-in data is this build's output for the pinned files.
    const shipped = JSON.parse(await readFile('shared/weapon-tracers.json', 'utf8'));
    assert.equal(shipped.schemaVersion, 2);
    assert.equal(shipped.source.depot, 2347770);
    for (const [weapon, entry] of Object.entries(shipped.weapons))
      assert.ok(shipped.systems[entry.system], weapon);
    assert.equal(shipped.systems.weapon_tracers_assrifle.speed, 20500);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
