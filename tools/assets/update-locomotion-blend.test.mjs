import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readFileSync } from 'node:fs';
import {
  buildLocomotionBlend,
  locomotionBlend,
  locomotionClasses,
} from './update-locomotion-blend.mjs';

// Synthetic S2V text decompiles shaped like the pinned locomotion graphs.
function kv3(value, indent = '') {
  const inner = indent + '\t';
  if (Array.isArray(value))
    return `\n${indent}[\n${value.map((item) => inner + kv3(item, inner) + ',').join('\n')}\n${indent}]`;
  if (value && typeof value === 'object')
    return `\n${indent}{\n${Object.entries(value)
      .map(([key, item]) => `${inner}${key} = ${kv3(item, inner)}`)
      .join('\n')}\n${indent}}`;
  return typeof value === 'string' ? JSON.stringify(value) : String(value);
}
let ids = 0;
const pin = (name) => ({ m_ID: `pin-${++ids}`, m_name: name });
function node(kind, name, pins = [], extra = {}) {
  return {
    _class: kind,
    m_ID: `node-${++ids}`,
    m_name: name,
    m_inputPins: pins.map(pin),
    ...extra,
  };
}
const clip = (name, weapon) =>
  node('CNmGraphDocClipNode', name, ['Play In Reverse', 'Reset Time'], {
    m_pDefaultVariationData: {
      m_clip: `animation/anims/world/${weapon}/_default_${weapon}/${name}.vnmclip`,
    },
  });

function moveGraph(weapon, { xParameter = 'move_speed_x', idleDuration = 1 } = {}) {
  const nodes = [],
    edges = [];
  const link = (from, to, pinName) =>
    edges.push({
      m_fromNodeID: from.m_ID,
      m_toNodeID: to.m_ID,
      m_inputPinID: to.m_inputPins.find((p) => p.m_name === pinName).m_ID,
    });
  const speed = (parameter) => {
    const reference = node('CNmGraphDocFloatParameterReferenceNode', parameter, [], {
      m_parameterName: parameter,
    });
    const cached = node('CNmGraphDocCachedFloatNode', 'Cached Float', ['Value']);
    nodes.push(reference, cached);
    link(reference, cached, 'Value');
    return cached;
  };
  const space = (idle, points) => {
    const blend = node('CNmGraphDocBlend2DNode', 'Blend 2D', [
      'X',
      'Y',
      'Duration Scale (0, 0)',
      ...points.map(([name, x, y]) => `${name} (${x}, ${y})`),
    ]);
    blend.m_blendSpace = {
      m_pointNames: ['Duration Scale', ...points.map(([name]) => name)],
      m_points: [[0, 0], ...points.map(([, x, y]) => [x, y])],
      m_indices: points.flatMap((_, i) => [0, i + 1, ((i + 1) % points.length) + 1]),
      m_hullIndices: [...points.map((_, i) => i + 1), 1],
    };
    nodes.push(blend);
    link(speed(xParameter), blend, 'X');
    link(speed('move_speed_y'), blend, 'Y');
    const scale = node(
      'CnmGraphDocDurationScaleNode',
      'Duration Scale',
      ['Input', 'New Duration'],
      {
        m_flDesiredDuration: idleDuration,
      },
    );
    const rest = clip(idle, weapon);
    nodes.push(scale, rest);
    link(rest, scale, 'Input');
    link(scale, blend, 'Duration Scale (0, 0)');
    for (const [name, x, y] of points) {
      const source = clip(`${name}_${weapon}`, weapon);
      nodes.push(source);
      link(source, blend, `${name} (${x}, ${y})`);
    }
  };
  space('idle_stand', [
    ['walk_n', 136, 0],
    ['walk_w', 0, 136],
    ['walk_s', -136, 0],
    ['run_e', 0, -225],
  ]);
  space('idle_crouch', [
    ['crouch_n', 96, 0],
    ['crouch_w', 0, 96],
    ['crouch_s', -96, 0],
  ]);
  return { _class: 'CNmGraphDocFlowGraph', m_nodes: nodes, m_connections: edges };
}
const state = (name, child) => ({
  _class: 'CNmGraphDocStateNode',
  m_name: name,
  m_pChildGraph: child,
});
const machine = (name, children) => ({
  _class: 'CNmGraphDocStateMachineNode',
  m_name: name,
  m_pChildGraph: { _class: 'CNmGraphDocStateMachineGraph', m_nodes: children },
});
const graphText = (weapon, options) =>
  '<!-- kv3 encoding:text:version{e21c7f3c-8a33-41c5-9977-a76d3a32aa0d} -->' +
  kv3({
    _class: 'CNmGraphDocument',
    m_pRootGraph: {
      _class: 'CNmGraphDocFlowGraph',
      m_nodes: [
        machine('SM', [
          state('Ground', {
            _class: 'CNmGraphDocFlowGraph',
            m_nodes: [machine('Standing', [state('Move', moveGraph(weapon, options))])],
          }),
        ]),
      ],
    },
  });

test('reads the Move state blend spaces with their clips, idle duration and triangulation', () => {
  const { stand, crouch } = locomotionBlend(graphText('rifle'), 'rifle');
  assert.deepEqual(stand.points, [
    { role: 'idle', x: 0, y: 0, duration: 1 },
    { role: 'walk-n', x: 136, y: 0 },
    { role: 'walk-w', x: 0, y: 136 },
    { role: 'walk-s', x: -136, y: 0 },
    { role: 'run-e', x: 0, y: -225 },
  ]);
  assert.deepEqual(stand.triangles[0], [0, 1, 2]);
  assert.deepEqual(stand.hull, [1, 2, 3, 4, 1]);
  assert.deepEqual(
    crouch.points.map(({ role }) => role),
    ['crouch-idle', 'crouch-n', 'crouch-w', 'crouch-s'],
  );
});

test('rejects a Move blend that is not the local speed or lacks the idle duration', () => {
  assert.throws(
    () => locomotionBlend(graphText('pistol', { xParameter: 'move_speed_horizontal' }), 'pistol'),
    /local move speed/,
  );
  assert.throws(
    () => locomotionBlend(graphText('knife', { idleDuration: 0 }), 'knife'),
    /no authored duration/,
  );
  assert.throws(() => locomotionBlend(graphText('rifle'), 'pistol'), /Unrecognized/);
});

test('builds every class and records the pinned source', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'locomotion-blend-'));
  try {
    for (const weapon of locomotionClasses)
      await writeFile(
        join(folder, `worldmodel_locomotion.vnmgraph+${weapon}.vnmgraph`),
        graphText(weapon),
      );
    const result = await buildLocomotionBlend({ graphsDir: folder, source: { manifest: '1' } });
    assert.deepEqual(Object.keys(result.classes), locomotionClasses);
    assert.equal(result.classes.knife.stand.points[1].role, 'walk-n');
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
});

test('the committed blend is the pinned game’s: walk 136, run 225, crouch 96 u/s, idle 1 s', () => {
  const committed = JSON.parse(
    readFileSync(new URL('../../shared/agent-locomotion-blend.json', import.meta.url), 'utf8'),
  );
  assert.equal(committed.source.manifest, '5924479096069937098');
  for (const weapon of locomotionClasses) {
    const { stand, crouch } = committed.classes[weapon];
    for (const [space, radii] of [
      [stand, { idle: 0, walk: 136, run: 225 }],
      [crouch, { 'crouch-idle': 0, crouch: 96 }],
    ]) {
      assert.equal(space.points.length, space === stand ? 17 : 9);
      for (const { role, x, y } of space.points) {
        const radius = radii[role] ?? radii[role.split('-')[0]];
        assert.ok(Math.abs(Math.hypot(x, y) - radius) < 1.5, `${weapon} ${role}`);
      }
      assert.equal(space.points.find((point) => point.role.endsWith('idle')).duration, 1);
      assert.equal(space.triangles.length, space === stand ? 24 : 8);
    }
  }
});
