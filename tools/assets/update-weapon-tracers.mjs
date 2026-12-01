#!/usr/bin/env node
/** Operator maintenance: each firearm's official tracer, from the pinned game files.
 * Reads the S2V text decompiles of scripts/weapons.vdata_c (each weapon's m_szTracerParticle
 * and m_nTracerFrequency per weapon mode) and of the referenced
 * particles/weapons/cs_weapon_fx/*.vpcf_c, and writes shared/weapon-tracers.json with what the
 * viewer draws of each system:
 *  - trails (C_OP_RenderTrails): speed (inches/s, C_INIT_MoveBetweenPoints), colour range
 *    (C_INIT_RandomColor), radius (inches), initial alpha range (field 7), trail time range
 *    (field 10: the trail is speed × that time long), the C_OP_FadeAndKillForTracers alpha
 *    envelope (fractions of the particle's life), the C_INIT_DistanceToCPInit lifetime scale
 *    (inches) and per renderer layer its radius scale, length bounds and fade-in, screen size
 *    bounds and blend mode;
 *  - ropes (C_OP_RenderRopes): the texture scroll rate, its world size, the faded colour, the
 *    radius and the layers. Their lifetime and shader inputs come from control points the
 *    game's code sets, which the files do not define.
 * Values a file leaves out take the particle editor's defaults (stated below). */
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const number = (text) => {
  if (typeof text !== 'string' || !text.trim()) return;
  const value = Number(text);
  return Number.isFinite(value) ? value : undefined;
};

/** weapon (without "weapon_") → { system, frequency: [primary, secondary mode] }. */
export function weaponTracers(text) {
  const weapons = {};
  for (const m of text.matchAll(/\n\t(weapon_\w+) = ?\n\t\{([\s\S]*?)\n\t\}/g)) {
    const system =
      /m_szTracerParticle = resource_name:"particles\/weapons\/cs_weapon_fx\/(\w+)\.vpcf"/.exec(
        m[2],
      )?.[1];
    if (!system) continue;
    const frequency = /m_nTracerFrequency = ([^\n]+)/.exec(m[2])?.[1].trim() ?? '1';
    const values = frequency.startsWith('[')
      ? frequency
          .slice(1, -1)
          .split(',')
          .map((x) => number(x.trim()) ?? 1)
      : [number(frequency) ?? 1];
    weapons[m[1].replace(/^weapon_/, '')] = {
      system,
      frequency: [values[0], values[1] ?? values[0]],
    };
  }
  return weapons;
}

/** The operators of a decompiled particle system: class and its body (three-tab fields). */
function operators(text) {
  return [...text.matchAll(/\n\t\t\{\n\t\t\t_class = "([^"]+)"([\s\S]*?)\n\t\t\}/g)].map((m) => ({
    kind: m[1],
    body: m[2],
  }));
}
/** A field's own value line: `m_x = 1.0` or `m_x = "TEXT"`. */
function scalar(body, field) {
  return new RegExp(`\\n\\t\\t\\t${field} = ([^\\n{]+)(?=\\n|$)`).exec(body)?.[1].trim();
}
/** A float input's block (`m_x = { m_nType = ... }`), or undefined. */
function block(body, field) {
  return new RegExp(`\\n\\t\\t\\t${field} = ?\\n\\t\\t\\t\\{([\\s\\S]*?)\\n\\t\\t\\t\\}`).exec(
    body,
  )?.[1];
}
const inner = (text, field) =>
  number(new RegExp(`\\n\\t\\t\\t\\t${field} = ([-0-9.e]+)`).exec(text)?.[1] ?? '');
/** A field's range: a literal gives [v, v], a random input its [min, max], a curve over the
 * particle number the range of its output; else undefined. */
function range(body, field) {
  const direct = number(scalar(body, field) ?? '');
  if (direct !== undefined) return [direct, direct];
  const input = block(body, field);
  if (!input) return;
  const type = /m_nType = "(\w+)"/.exec(input)?.[1];
  if (type === 'PF_TYPE_LITERAL') {
    const value = inner(input, 'm_flLiteralValue');
    return value === undefined ? undefined : [value, value];
  }
  if (type === 'PF_TYPE_RANDOM_UNIFORM' || type === 'PF_TYPE_RANDOM_BIASED') {
    const min = inner(input, 'm_flRandomMin'),
      max = inner(input, 'm_flRandomMax');
    return min === undefined || max === undefined ? undefined : [min, max];
  }
  if (type === 'PF_TYPE_PARTICLE_NUMBER_NORMALIZED') {
    const mins = /m_vDomainMins = \[ ([-0-9.]+), ([-0-9.]+) \]/.exec(input),
      maxs = /m_vDomainMaxs = \[ ([-0-9.]+), ([-0-9.]+) \]/.exec(input);
    return mins && maxs ? [Number(mins[2]), Number(maxs[2])] : undefined;
  }
}
const rgb = (body, field) => {
  const m = new RegExp(`\\n\\t\\t\\t${field} = \\[ ([0-9]+), ([0-9]+), ([0-9]+)`).exec(body);
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : undefined;
};
const output = (op) => number(scalar(op.body, 'm_nOutputField') ?? '');
const setsInitial = (op) => !/m_nSetMethod = "PARTICLE_SET_SCALE/.test(op.body);
const blend = (op) =>
  /m_nOutputBlendMode = "PARTICLE_OUTPUT_BLEND_MODE_BLEND_ADD"/.test(op.body) ? 'blend-add' : 'add';

/** What the viewer draws from one tracer system. */
export function tracerSystem(text) {
  const ops = operators(text);
  const trails = ops.filter((op) => op.kind === 'C_OP_RenderTrails');
  const ropes = ops.filter((op) => op.kind === 'C_OP_RenderRopes');
  const floats = ops.filter((op) => op.kind === 'C_INIT_InitFloat');
  // The radius: an initial float without an output field (field 3, the radius; default 5).
  const radiusOp = floats.find((op) => output(op) === undefined);
  const radiusRange = radiusOp && range(radiusOp.body, 'm_InputValue');
  const radius = radiusRange ? (radiusRange[0] + radiusRange[1]) / 2 : 5;
  if (trails.length) {
    const move = ops.find((op) => op.kind === 'C_INIT_MoveBetweenPoints');
    const speed = move && (range(move.body, 'm_flSpeedMax') ?? range(move.body, 'm_flSpeedMin'));
    const color = ops.find((op) => op.kind === 'C_INIT_RandomColor');
    const alphaOp = floats.find((op) => output(op) === 7 && setsInitial(op));
    const trailOp = floats.find((op) => output(op) === 10 && setsInitial(op));
    const fade = ops.find(
      (op) => op.kind === 'C_OP_FadeAndKillForTracers' || op.kind === 'C_OP_FadeAndKill',
    );
    const fadeValue = (field, fallback) =>
      number(scalar(fade?.body ?? '', field) ?? '') ?? fallback;
    const distance = ops.find(
      (op) => op.kind === 'C_INIT_DistanceToCPInit' && scalar(op.body, 'm_nFieldOutput') === '1',
    );
    return {
      renderer: 'trails',
      ...(speed ? { speed: speed[1] } : {}),
      colorMin: (color && rgb(color.body, 'm_ColorMin')) ?? [255, 255, 255],
      colorMax: (color && rgb(color.body, 'm_ColorMax')) ?? [255, 255, 255],
      radius,
      alpha: (alphaOp && range(alphaOp.body, 'm_InputValue')) ?? [1, 1],
      trailTime: (trailOp && range(trailOp.body, 'm_InputValue')) ?? [1, 1],
      // C_OP_FadeAndKill defaults: fade in over 0–0.5 of the life from alpha 1, out over 0.5–1
      // to alpha 0.
      fade: {
        startFadeIn: fadeValue('m_flStartFadeInTime', 0),
        endFadeIn: fadeValue('m_flEndFadeInTime', 0.5),
        startFadeOut: fadeValue('m_flStartFadeOutTime', 0.5),
        endFadeOut: fadeValue('m_flEndFadeOutTime', 1),
        startAlpha: fadeValue('m_flStartAlpha', 1),
        endAlpha: fadeValue('m_flEndAlpha', 0),
      },
      ...(distance ? { lifetimeDistance: range(distance.body, 'm_flInputMax')?.[1] } : {}),
      // Renderer defaults: radius scale 1, lengths 0–2000, no fade-in, screen size 0–5000.
      layers: trails.map((op) => ({
        radiusScale: range(op.body, 'm_flRadiusScale')?.[1] ?? 1,
        minLength: number(scalar(op.body, 'm_flMinLength') ?? '') ?? 0,
        maxLength: number(scalar(op.body, 'm_flMaxLength') ?? '') ?? 2000,
        lengthFadeIn: number(scalar(op.body, 'm_flLengthFadeInTime') ?? '') ?? 0,
        minSize: number(scalar(op.body, 'm_flMinSize') ?? '') ?? 0,
        maxSize: number(scalar(op.body, 'm_flMaxSize') ?? '') ?? 5000,
        blend: blend(op),
      })),
    };
  }
  if (ropes.length) {
    const scroll = ropes
      .map((op) => range(op.body, 'm_flTextureVScrollRate')?.[1])
      .find((value) => value !== undefined);
    const world = ropes
      .map((op) => range(op.body, 'm_flTextureVWorldSize')?.[1])
      .find((value) => value !== undefined);
    const fade = ops.find((op) => op.kind === 'C_OP_ColorInterpolate');
    return {
      renderer: 'ropes',
      ...(scroll ? { speed: Math.abs(scroll) } : {}),
      ...(world ? { segment: world } : {}),
      ...(fade && rgb(fade.body, 'm_ColorFade')
        ? { colorFade: rgb(fade.body, 'm_ColorFade') }
        : {}),
      radius,
      layers: ropes.map((op) => ({
        radiusScale: range(op.body, 'm_flRadiusScale')?.[1] ?? 1,
        blend: blend(op),
      })),
    };
  }
  return { renderer: 'other' };
}

export async function buildWeaponTracers({ weaponsText, systemsDir, source }) {
  const weapons = weaponTracers(weaponsText);
  const systems = {};
  for (const name of [...new Set(Object.values(weapons).map((weapon) => weapon.system))].sort())
    systems[name] = tracerSystem(await readFile(join(systemsDir, `${name}.vpcf`), 'utf8'));
  return {
    schemaVersion: 2,
    source,
    weapons: Object.fromEntries(Object.entries(weapons).sort(([a], [b]) => a.localeCompare(b))),
    systems,
  };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { values } = parseArgs({
    options: {
      weapons: { type: 'string' },
      systems: { type: 'string' },
      manifest: { type: 'string' },
      output: { type: 'string', default: 'shared/weapon-tracers.json' },
    },
  });
  if (!values.weapons || !values.systems || !values.manifest)
    throw new Error(
      'Pass --weapons (weapons.vdata decompile), --systems (cs_weapon_fx dir) and --manifest.',
    );
  const result = await buildWeaponTracers({
    weaponsText: await readFile(values.weapons, 'utf8'),
    systemsDir: values.systems,
    source: {
      depot: 2347770,
      manifest: values.manifest,
      files: ['scripts/weapons.vdata_c', 'particles/weapons/cs_weapon_fx/*.vpcf_c'],
    },
  });
  await writeFile(values.output, JSON.stringify(result, null, 1) + '\n');
  console.log(JSON.stringify(result.systems));
}
