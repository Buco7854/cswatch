#!/usr/bin/env node
/** Operator maintenance: the character's official ground locomotion blend, from the pinned
 * game files. Reads the S2V text decompiles of
 * animation/graphs/worldmodel/worldmodel_locomotion.vnmgraph+{rifle,pistol,knife}.vnmgraph_c and
 * writes shared/agent-locomotion-blend.json: for each weapon class, the "Move" state's standing and
 * crouched 2D blend spaces. Each point is a clip placed at the local velocity it represents
 * (inches per second, x forward, y to the left, the graph's move_speed_x and move_speed_y), with
 * the blend space's own triangulation and hull. The idle point is the graph's duration-scaled
 * idle, with that duration. */
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { parseKv3Text } from './agent-ragdoll.mjs';

export const locomotionClasses = ['rifle', 'pistol', 'knife'];
const directions = new Set(['n', 'nw', 'w', 'sw', 's', 'se', 'e', 'ne']);

/** Every flow graph by its state path ("SM/Ground/Standing/Move"). */
function graphsByPath(document) {
  const found = new Map();
  const visit = (node, path) => {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) {
      for (const item of node) visit(item, path);
      return;
    }
    if (node._class === 'CNmGraphDocFlowGraph' && !found.has(path)) found.set(path, node);
    for (const [key, value] of Object.entries(node)) {
      if (key === 'm_pChildGraph' && node.m_name)
        visit(value, path ? path + '/' + node.m_name : node.m_name);
      else if (key !== 'm_pSecondaryGraph') visit(value, path);
    }
  };
  visit(document.m_pRootGraph, '');
  return found;
}

/** A clip node's role: idle_stand → idle, idle_crouch → crouch-idle, walk_ne_rifle → walk-ne. */
function clipRole(clip, weapon) {
  const name = /\/([a-z_]+)\.vnmclip$/.exec(clip ?? '')?.[1];
  if (!name) return;
  if (/^idle(_stand)?(_\w+)?$/.test(name) && !name.includes('crouch')) return 'idle';
  if (/^idle_crouch/.test(name)) return 'crouch-idle';
  const match = /^(walk|run|crouch)_([a-z]+)_([a-z]+)$/.exec(name);
  if (match && directions.has(match[2]) && match[3] === weapon) return `${match[1]}-${match[2]}`;
}

/** The standing and crouched blend spaces of the Move state of one class graph. */
export function locomotionBlend(text, weapon) {
  const graph = graphsByPath(parseKv3Text(text)).get('SM/Ground/Standing/Move');
  if (!graph) throw Error(`The ${weapon} locomotion graph has no Move state.`);
  const nodes = new Map(graph.m_nodes.map((node) => [node.m_ID, node]));
  const into = (node, pin) =>
    graph.m_connections.find(
      (edge) => edge.m_toNodeID === node.m_ID && edge.m_inputPinID === pin.m_ID,
    );
  const source = (node, pinName) => {
    const pin = node.m_inputPins.find((candidate) => candidate.m_name === pinName);
    const edge = pin && into(node, pin);
    return edge && nodes.get(edge.m_fromNodeID);
  };
  /** The control parameter feeding a pin, through cached floats. */
  const parameter = (node, pinName) => {
    let from = source(node, pinName);
    while (from?._class === 'CNmGraphDocCachedFloatNode') from = source(from, 'Value');
    return from?._class === 'CNmGraphDocFloatParameterReferenceNode'
      ? from.m_parameterName
      : undefined;
  };
  const spaces = {};
  for (const node of graph.m_nodes) {
    if (node._class !== 'CNmGraphDocBlend2DNode') continue;
    if (parameter(node, 'X') !== 'move_speed_x' || parameter(node, 'Y') !== 'move_speed_y')
      throw Error(`A ${weapon} Move blend is not driven by the local move speed.`);
    const { m_pointNames: names, m_points: places, m_indices: indices } = node.m_blendSpace;
    const hull = node.m_blendSpace.m_hullIndices;
    const pins = node.m_inputPins.slice(2);
    if (pins.length !== names.length || places.length !== names.length)
      throw Error(`A ${weapon} Move blend has unmatched points.`);
    const points = pins.map((pin, index) => {
      const edge = into(node, pin);
      let clip = edge && nodes.get(edge.m_fromNodeID);
      let duration;
      if (clip?._class === 'CnmGraphDocDurationScaleNode') {
        duration = clip.m_flDesiredDuration;
        if (source(clip, 'New Duration'))
          throw Error(`A ${weapon} idle duration is not a constant.`);
        clip = source(clip, 'Input');
      }
      const role = clipRole(clip?.m_pDefaultVariationData?.m_clip, weapon);
      const [x, y] = places[index];
      if (!role || !Number.isFinite(x) || !Number.isFinite(y))
        throw Error(`Unrecognized ${weapon} Move blend point ${names[index]}.`);
      if (role.endsWith('idle') && !(duration > 0))
        throw Error(`The ${weapon} idle point has no authored duration.`);
      return duration === undefined ? { role, x, y } : { role, x, y, duration };
    });
    const triangles = [];
    for (let i = 0; i + 2 < indices.length; i += 3) triangles.push(indices.slice(i, i + 3));
    if (
      indices.length % 3 ||
      !indices.every((index) => Number.isInteger(index) && index >= 0 && index < points.length) ||
      !hull.every((index) => Number.isInteger(index) && index >= 0 && index < points.length)
    )
      throw Error(`Invalid ${weapon} Move blend triangulation.`);
    const stance = points.some((point) => point.role === 'crouch-idle') ? 'crouch' : 'stand';
    if (spaces[stance]) throw Error(`Repeated ${weapon} ${stance} Move blend.`);
    spaces[stance] = { points, triangles, hull };
  }
  if (!spaces.stand || !spaces.crouch) throw Error(`Incomplete ${weapon} Move blend.`);
  return spaces;
}

export async function buildLocomotionBlend({ graphsDir, source }) {
  const classes = {};
  for (const weapon of locomotionClasses)
    classes[weapon] = locomotionBlend(
      await readFile(join(graphsDir, `worldmodel_locomotion.vnmgraph+${weapon}.vnmgraph`), 'utf8'),
      weapon,
    );
  return { schemaVersion: 1, source, classes };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { values } = parseArgs({
    options: {
      graphs: { type: 'string' },
      manifest: { type: 'string' },
      output: { type: 'string', default: 'shared/agent-locomotion-blend.json' },
    },
  });
  if (!values.graphs || !values.manifest)
    throw new Error('Pass --graphs (worldmodel graph decompiles dir) and --manifest.');
  const result = await buildLocomotionBlend({
    graphsDir: values.graphs,
    source: {
      depot: 2347770,
      manifest: values.manifest,
      files: locomotionClasses.map(
        (weapon) =>
          `animation/graphs/worldmodel/worldmodel_locomotion.vnmgraph+${weapon}.vnmgraph_c`,
      ),
      node: 'SM/Ground/Standing/Move',
    },
  });
  await writeFile(values.output, JSON.stringify(result, null, 1) + '\n');
}
