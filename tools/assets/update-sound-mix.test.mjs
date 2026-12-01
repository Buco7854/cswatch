import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildSoundMix,
  defaultMix,
  eventFields,
  resolveEvent,
  stackDefaults,
  topLevelBlocks,
} from './update-sound-mix.mjs';

// Original synthetic KV3 in the shape S2V decompiles; no game data.
const events = `<!-- kv3 -->
{
	QA.Base =
	{
		type = "csgo_mega"
		mixgroup = "Steps"
		volume = 0.5
		position_offset = [ 0.0, 0.0, 12.0 ]
		block_duration = 0.2
		use_distance_unfiltered_stereo_mapping_curve = true
		distance_unfiltered_stereo_mapping_curve =
		[
			[
				10.0, 1.0, 0.0, 0.0,
				2.0, 3.0,
			],
			[
				20.0, 0.0, 0.0, 0.0,
				2.0, 3.0,
			],
		]
		vsnd_files_track_01 =
		[
			"sounds/qa/a.vsnd",
		]
	}
	QA.Child =
	{
		base = "QA.Base"
		volume = 0.25
		occlusion_intensity = 0.3
	}
	QA_Gun.Single =
	{
		type = "csgo_mega"
		mixgroup = "Guns"
		block_matching_events = false
		distance_multiplier = 2.0
		vsnd_files_track_01 =
		[
			"sounds/qa/gun_02.vsnd",
		]
	}
}
`;
const variable = (name, type, value) => `					${name} =
					{
						data_type = "${type}"
						value = "${value}"
					}
`;
const stack = `{
	csgo_mega =
	{
		operators =
		[
			{
				name = "public"
				operator = "util_null"
				operator_variables =
				{
${variable('mixgroup', 'string', 'Dialog')}${variable('volume', 'float', '1.000000')}${variable('occlusion_intensity', 'float', '0.000000')}${variable('occlusion_frequency_scale', 'float', '1.000000')}${variable('block_matching_events', 'bool', 'true')}${variable('block_match_entity', 'bool', 'true')}${variable('block_duration', 'float', '0.010000')}${variable('block_distance', 'float', '12.000000')}${variable('use_entity_position_if_local_player', 'bool', 'false')}${variable('use_distance_unfiltered_stereo_mapping_curve', 'bool', 'false')}${variable('distance_multiplier', 'float', '1')}				}
			},
			{
				name = "game_get_source_player_info"
			},
		]
	}
}`;
const mixer = `{
	Mixers =
	{
		Default_Mix =
		[
			{
				mixgroup = "Steps"
				vol = 0.8
			},
			{
				mixgroup = "Guns"
				vol = 0.6
			},
		]
		Other_Mix =
		[
			{
				mixgroup = "Steps"
				vol = 0.1
			},
		]
	}
}`;
const curve = (name, rows) => `				{
					name = "${name}"
					properties =
					{
						m_curve =
						{
							m_spline =
							[
${rows.map(([x, y]) => `								{\n									x = ${x}\n									y = ${y}\n									m_flSlopeIncoming = 0.0\n									m_flSlopeOutgoing = 0.0\n								},\n`).join('')}							]
							m_tangents =
							[
${rows.map(() => `								{\n									m_nIncomingTangent = "CURVE_TANGENT_LINEAR"\n									m_nOutgoingTangent = "CURVE_TANGENT_LINEAR"\n								},\n`).join('')}							]
							m_vDomainMins = [ 0.0, 0.0 ]
						}
					}
				},
`;
const edge = (from, to) => `				{\n					plug0 = "${from}"\n					plug1 = "${to}"\n				},\n`;
const graph = (wired = true) => `{
${curve('control.Curve4', [
  [0, 22000],
  [1, 1000],
])}${curve('control.Curve3', [
  [0, 1],
  [1, 0.5],
])}				{
					name = "audio.Filter1"
					m_filterType = "FILTER_LOWPASS"
					m_flQ = 0.2
					m_nFilterSlope = "FILTER_SLOPE_12dB"
				},
${wired ? edge('control.Curve4/valueOut', 'audio.Filter1/Frequency') : ''}${edge('control.Curve3/valueOut', 'audio.Amp2/volume')}${edge('control.Input11/value', 'audio.Filter1/mix')}}`;

test('events resolve through their base with the stack defaults beneath', () => {
  const blocks = topLevelBlocks(events);
  assert.deepEqual(Object.keys(blocks), ['QA.Base', 'QA.Child', 'QA_Gun.Single']);
  const parsed = Object.fromEntries(
    Object.entries(blocks).map(([name, body]) => [name, eventFields(body)]),
  );
  const defaults = stackDefaults(stack);
  assert.equal(defaults.mixgroup, 'Dialog');
  assert.equal(defaults.block_duration, 0.01);
  assert.equal(defaults.block_matching_events, true);
  assert.deepEqual(resolveEvent(parsed, 'qa.child', defaults), {
    stack: 'csgo_mega',
    mixgroup: 'Steps',
    volume: 0.25,
    offset: 12,
    occlusion: [0.3, 1],
    local: false,
    world: false,
    stereo: [
      [10, 1],
      [20, 0],
    ],
    block: [0.2, true, 12],
  });
  assert.deepEqual(resolveEvent(parsed, 'QA_Gun.Single', defaults), {
    stack: 'csgo_mega',
    mixgroup: 'Guns',
    volume: 1,
    offset: 0,
    occlusion: [0, 1],
    local: false,
    world: false,
    distanceScale: 2,
  });
});

test('the default mix and the voice graph curves are read, and a rewired graph is refused', () => {
  assert.deepEqual(defaultMix(mixer), { Steps: 0.8, Guns: 0.6 });
  const registry = {
    events: { 'QA.Child': { soundId: 'qa-a' } },
    items: {
      'qa-a': { source: 'sounds/qa/a.vsnd_c' },
      'qa-gun-fire': { source: 'sounds/qa/gun_01.vsnd_c' },
      'qa-orphan': { source: 'sounds/other/x.vsnd_c' },
    },
  };
  const { mix, missing, unowned } = buildSoundMix({
    registry,
    eventTexts: [events],
    mixerText: mixer,
    stackText: stack,
    graphText: graph(),
    source: { manifest: 'qa' },
  });
  assert.deepEqual(missing, []);
  assert.deepEqual(unowned, ['qa-orphan']);
  assert.deepEqual(mix.mixgroups, { Guns: 0.6, Steps: 0.8 });
  // A firearm take no event lists belongs to the `.Single` event of its directory only.
  assert.deepEqual(mix.items, { 'qa-a': 'QA.Child', 'qa-gun-fire': 'QA_Gun.Single' });
  assert.deepEqual(mix.occlusion.filter, { type: 'lowpass', q: 0.2, slopeDb: 12 });
  assert.deepEqual(mix.occlusion.frequency, [
    [0, 22000, 0, 0, 0, 0],
    [1, 1000, 0, 0, 0, 0],
  ]);
  assert.throws(
    () =>
      buildSoundMix({
        registry,
        eventTexts: [events],
        mixerText: mixer,
        stackText: stack,
        graphText: graph(false),
        source: {},
      }),
    /wiring changed/,
  );
});
