#!/usr/bin/env node
/** Operator maintenance: derive the viewer's gameplay mix from Valve's shipped definitions.
 * Reads, from the pinned depot manifest:
 *   - S2V text decompiles of soundevents/game_sounds_*.vsndevts_c (mix groups, volumes, offsets,
 *     unfiltered-stereo curves, occlusion and event blocking per event),
 *   - scripts/soundmixers.txt (KV3 text; the Default_Mix group volumes),
 *   - the S2V decompile of soundstacks/soundstacks_csgo_mega.vsndstck_c (the defaults every
 *     csgo_mega event inherits),
 *   - the S2V decompile of sounds/graphs/csgo_voice_main.vmix_c (the per-voice occlusion filter).
 * Writes shared/gameplay-sound-mix.json. Nothing is estimated: a field the files do not define
 * keeps the stack's default. */
import { readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const number = (text) => {
  const value = Number(text);
  if (!Number.isFinite(value)) throw new Error(`Not a number: ${text}`);
  return value;
};
const boolean = (text) => text === 'true' || text === '1' || text === '1.0';

/** The flat top-level blocks of a decompiled KV3 file: name → body text. */
export function topLevelBlocks(text) {
  const blocks = {};
  const header = /^\t([A-Za-z0-9_.:-]+) = ?\n\t\{\n/gm;
  let match;
  while ((match = header.exec(text))) {
    const end = text.indexOf('\n\t}', match.index + match[0].length - 1);
    if (end < 0) break;
    blocks[match[1]] = text.slice(match.index + match[0].length, end);
  }
  return blocks;
}

/** An event's own scalar and curve fields (two-tab indentation inside the event block). */
export function eventFields(body) {
  const fields = {};
  for (const m of body.matchAll(/^\t\t([a-z_0-9]+) = ([^\n[{]+)$/gm))
    fields[m[1]] = m[2].trim().replace(/^"|"$/g, '');
  for (const m of body.matchAll(/^\t\t([a-z_0-9]+) = ?\n\t\t\[\n([\s\S]*?)\n\t\t\]/gm)) {
    const rows = [...m[2].matchAll(/\[\s*([^\]]+)\]/g)].map((row) =>
      row[1]
        .split(',')
        .map((x) => x.trim())
        .filter(Boolean),
    );
    const files = [...m[2].matchAll(/"([^"]+)"/g)].map((x) => x[1]);
    fields[m[1]] = rows.length ? rows.map((row) => row.map(number)) : files;
  }
  const offset = /^\t\tposition_offset = \[ ?([-0-9.e]+), ([-0-9.e]+), ([-0-9.e]+),? ?\]$/m.exec(
    body,
  );
  if (offset) fields.position_offset = [number(offset[1]), number(offset[2]), number(offset[3])];
  return fields;
}

/** The public defaults of the csgo_mega stack. */
export function stackDefaults(text) {
  const start = text.search(/\tcsgo_mega = ?\n/);
  const end = text.indexOf('\t\t\t\tname = "game_get_source_player_info"', start);
  if (start < 0 || end < 0) throw new Error('csgo_mega public block not found.');
  const defaults = {};
  const block = text.slice(start, end);
  for (const m of block.matchAll(/^\t{5}([a-z_0-9]+) = ?\n\t{5}\{\n([\s\S]*?)\n\t{5}\}/gm)) {
    const type = /^\t{6}data_type = "([^"]+)"/m.exec(m[2])?.[1];
    const value = /^\t{6}value = "([^"]*)"/m.exec(m[2])?.[1];
    if (type === undefined || value === undefined) continue;
    defaults[m[1]] = type === 'bool' ? boolean(value) : type === 'float' ? Number(value) : value;
  }
  const offset = /position_offset = ?\n\t{5}\{[\s\S]*?value = "\[([^\]]*)\]"/.exec(
    text.slice(start, end),
  );
  defaults.position_offset = offset ? offset[1].split(',').map(number) : [0, 0, 0];
  return defaults;
}

/** Default_Mix: mix group → volume. Groups the mixer does not list play at 1. */
export function defaultMix(text) {
  const start = text.search(/Default_Mix = ?\r?\n/);
  if (start < 0) throw new Error('Default_Mix not found.');
  const end = text.indexOf('\n\t\t]', start);
  const volumes = {};
  for (const m of text.slice(start, end).matchAll(/mixgroup = "([^"]+)"\s*\n\s*vol = ([0-9.]+)/g))
    volumes[m[1]] = number(m[2]);
  return volumes;
}

/** The voice graph's occlusion curves: low-pass frequency and gain from `eq_occlusion`. */
export function occlusionCurves(text) {
  const node = (name) => {
    const start = text.indexOf(`name = "${name}"`);
    if (start < 0) throw new Error(`${name} not found.`);
    const end = text.indexOf('m_vDomainMins', start);
    const body = text.slice(start, end);
    const points = [
      ...body.matchAll(
        /x = ([-0-9.e]+)\s*y = ([-0-9.e]+)\s*m_flSlopeIncoming = ([-0-9.e]+)\s*m_flSlopeOutgoing = ([-0-9.e]+)/g,
      ),
    ].map((m) => [number(m[1]), number(m[2]), number(m[3]), number(m[4])]);
    const tangents = [
      ...body.matchAll(
        /m_nIncomingTangent = "CURVE_TANGENT_([A-Z]+)"\s*m_nOutgoingTangent = "CURVE_TANGENT_([A-Z]+)"/g,
      ),
    ].map((m) => [m[1] === 'LINEAR' ? 0 : 1, m[2] === 'LINEAR' ? 0 : 1]);
    if (points.length < 2 || tangents.length !== points.length)
      throw new Error(`${name} curve is incomplete.`);
    // [x, y, slope in, slope out, spline in, spline out]
    return points.map((point, i) => [...point, ...tangents[i]]);
  };
  // Wiring checked against m_EditorEdges: eq_occlusion → Curve4 → OcclusionFilter.Frequency,
  // eq_occlusion → Curve3 → Amp2.volume, eq_occlusion_mix → OcclusionFilter.mix.
  const edges = (from, to) =>
    text.includes(`plug0 = "${from}"\n`) && text.includes(`plug1 = "${to}"`);
  if (
    !edges('control.Curve4/valueOut', 'audio.Filter1/Frequency') ||
    !edges('control.Curve3/valueOut', 'audio.Amp2/volume') ||
    !edges('control.Input11/value', 'audio.Filter1/mix')
  )
    throw new Error('csgo_voice_main occlusion wiring changed.');
  const filter =
    /name = "audio\.Filter1"[\s\S]*?m_filterType = "FILTER_([A-Z]+)"[\s\S]*?m_flQ = ([0-9.]+)[\s\S]*?m_nFilterSlope = "FILTER_SLOPE_([0-9]+)dB"/.exec(
      text,
    );
  if (!filter) throw new Error('OcclusionFilter not found.');
  return {
    frequency: node('control.Curve4'),
    gain: node('control.Curve3'),
    filter: { type: filter[1].toLowerCase(), q: number(filter[2]), slopeDb: number(filter[3]) },
  };
}

const keep = (value, fallback) => (value === undefined ? fallback : value);

/** The mix of one csgo_mega event, resolving `base` inheritance and the stack defaults. */
export function resolveEvent(events, name, defaults) {
  // Event names are case-insensitive in the game (the registry spells some differently).
  const names =
    events.__names ?? new Map(Object.keys(events).map((key) => [key.toLowerCase(), key]));
  const named = (at) => events[at] ?? events[names.get(at.toLowerCase())];
  const chain = [];
  for (let at = name, depth = 0; at && named(at) && depth < 8; depth++) {
    chain.push(named(at));
    at = named(at).base;
  }
  if (!chain.length) return;
  const field = (key) => chain.find((fields) => fields[key] !== undefined)?.[key];
  const type = field('type') ?? 'csgo_mega';
  const useStereo = boolean(
    String(
      keep(
        field('use_distance_unfiltered_stereo_mapping_curve'),
        defaults.use_distance_unfiltered_stereo_mapping_curve,
      ),
    ),
  );
  const stereo = useStereo ? field('distance_unfiltered_stereo_mapping_curve') : undefined;
  const blocks = boolean(
    String(keep(field('block_matching_events'), defaults.block_matching_events)),
  );
  const offset = keep(field('position_offset'), defaults.position_offset);
  const result = {
    stack: type,
    mixgroup: keep(field('mixgroup'), defaults.mixgroup),
    volume: number(keep(field('volume'), defaults.volume)),
    offset: number(offset[2]),
    occlusion: [
      number(keep(field('occlusion_intensity'), defaults.occlusion_intensity)),
      number(keep(field('occlusion_frequency_scale'), defaults.occlusion_frequency_scale)),
    ],
    local: boolean(
      String(
        keep(
          field('use_entity_position_if_local_player'),
          defaults.use_entity_position_if_local_player,
        ),
      ),
    ),
    // use_world_position: the event's own position; otherwise the source entity's origin.
    world: boolean(String(keep(field('use_world_position'), defaults.use_world_position))),
  };
  if (Array.isArray(stereo) && stereo.length) result.stereo = stereo.map((row) => [row[0], row[1]]);
  if (blocks)
    result.block = [
      number(keep(field('block_duration'), defaults.block_duration)),
      boolean(String(keep(field('block_match_entity'), defaults.block_match_entity))),
      number(keep(field('block_distance'), defaults.block_distance)),
    ];
  const scale = number(keep(field('distance_multiplier'), defaults.distance_multiplier));
  if (scale !== 1) result.distanceScale = scale;
  return result;
}

export function buildSoundMix({ registry, eventTexts, mixerText, stackText, graphText, source }) {
  const events = {};
  for (const text of eventTexts)
    for (const [name, body] of Object.entries(topLevelBlocks(text)))
      events[name] = eventFields(body);
  Object.defineProperty(events, '__names', {
    value: new Map(Object.keys(events).map((name) => [name.toLowerCase(), name])),
  });
  const defaults = stackDefaults(stackText);
  const mixer = defaultMix(mixerText);
  const output = { events: {}, items: {} };
  const include = (name) => {
    if (output.events[name]) return true;
    const resolved = resolveEvent(events, name, defaults);
    if (!resolved) return false;
    output.events[name] = resolved;
    return true;
  };
  const missing = [];
  for (const name of Object.keys(registry.events)) if (!include(name)) missing.push(name);
  // A sample whose cues carry no event name takes the event that plays it. Registry events
  // come first; otherwise the first official event listing the file.
  const owners = new Map();
  for (const [name, event] of Object.entries(registry.events))
    for (const id of [event.soundId, ...(event.variants ?? [])])
      if (!owners.has(id)) owners.set(id, name);
  const byFile = new Map();
  for (const [name, fields] of Object.entries(events))
    for (const file of Array.isArray(fields.vsnd_files_track_01) ? fields.vsnd_files_track_01 : [])
      if (typeof file === 'string' && !byFile.has(file)) byFile.set(file, name);
  // A firearm sample no event lists (the registry's representative take) belongs to the
  // weapon's `.Single` event, the one that lists the other takes in the same directory.
  const single = (source) => {
    const directory = source.slice(0, source.lastIndexOf('/') + 1);
    return Object.entries(events).find(
      ([name, fields]) =>
        name.endsWith('.Single') &&
        Array.isArray(fields.vsnd_files_track_01) &&
        fields.vsnd_files_track_01.some(
          (file) => typeof file === 'string' && file.startsWith(directory),
        ),
    )?.[0];
  };
  const unowned = [];
  for (const [id, item] of Object.entries(registry.items)) {
    const owner =
      owners.get(id) ??
      byFile.get(item.source.replace(/_c$/, '')) ??
      (id.endsWith('-fire') ? single(item.source) : undefined);
    if (owner && include(owner)) output.items[id] = owner;
    else unowned.push(id);
  }
  const groups = [...new Set(Object.values(output.events).map((event) => event.mixgroup))].sort();
  return {
    mix: {
      schemaVersion: 1,
      source,
      mixgroups: Object.fromEntries(groups.map((group) => [group, mixer[group] ?? 1])),
      occlusion: occlusionCurves(graphText),
      events: Object.fromEntries(
        Object.entries(output.events).sort(([a], [b]) => a.localeCompare(b)),
      ),
      items: Object.fromEntries(
        Object.entries(output.items).sort(([a], [b]) => a.localeCompare(b)),
      ),
    },
    missing,
    unowned,
  };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { values } = parseArgs({
    options: {
      events: { type: 'string', multiple: true },
      mixer: { type: 'string' },
      stack: { type: 'string' },
      graph: { type: 'string' },
      manifest: { type: 'string' },
      registry: { type: 'string', default: 'shared/gameplay-sounds.json' },
      output: { type: 'string', default: 'shared/gameplay-sound-mix.json' },
    },
  });
  if (!values.events?.length || !values.mixer || !values.stack || !values.graph || !values.manifest)
    throw new Error('Pass --events (repeatable), --mixer, --stack, --graph and --manifest.');
  const registry = JSON.parse(await readFile(values.registry, 'utf8'));
  const { mix, missing, unowned } = buildSoundMix({
    registry,
    eventTexts: await Promise.all(values.events.map((path) => readFile(path, 'utf8'))),
    mixerText: await readFile(values.mixer, 'utf8'),
    stackText: await readFile(values.stack, 'utf8'),
    graphText: await readFile(values.graph, 'utf8'),
    source: {
      depot: 2347770,
      manifest: values.manifest,
      files: [
        'scripts/soundmixers.txt',
        'soundstacks/soundstacks_csgo_mega.vsndstck_c',
        'sounds/graphs/csgo_voice_main.vmix_c',
        ...values.events.map((path) => `soundevents/${path.split('/').pop()}_c`),
      ],
    },
  });
  await writeFile(values.output, JSON.stringify(mix, null, 1) + '\n');
  console.log(
    JSON.stringify({
      events: Object.keys(mix.events).length,
      items: Object.keys(mix.items).length,
      mixgroups: mix.mixgroups,
      missing,
      unowned,
    }),
  );
}
