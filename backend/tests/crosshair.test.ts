import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  CROSSHAIR_LIMITS,
  crosshairGeometry,
  customCrosshairStyle,
  defaultCrosshairCode,
  defaultCrosshairStyle,
  formatCrosshairPreset,
  legacyDefaultCrosshairStyle,
  normalizeCrosshairStyle,
} from '../../frontend/src/crosshair.js';
import { decodeCrosshairShareCode } from '../../frontend/node_modules/csgo-sharecode/dist/index.js';
import {
  recordedCrosshair,
  recordedCrosshairGeometry,
} from '../../frontend/src/recorded-crosshair.js';

test('crosshair preferences bound and quantize finite values while rejecting unsafe colors and coercion', () => {
  const style = normalizeCrosshairStyle({
    color: 'url(https://invalid.test/style.svg)',
    length: 100000,
    thickness: -50,
    gap: 5.26,
    opacity: Infinity,
    outlineWidth: NaN,
    outline: 'false',
    centerDot: true,
    tStyle: 1,
  });
  assert.deepEqual(style, {
    ...defaultCrosshairStyle,
    length: 24,
    thickness: 1,
    gap: 5.5,
    centerDot: true,
  });
  for (const color of ['#abc', '#00ff00;fill:red', '#ffffffff', 'red', '<svg/>', '#00ff00\n'])
    assert.equal(normalizeCrosshairStyle({ color }).color, defaultCrosshairStyle.color);
  assert.equal(normalizeCrosshairStyle({ color: '#Aa12Ff' }).color, '#aa12ff');
  assert.deepEqual(normalizeCrosshairStyle(null), defaultCrosshairStyle);
  assert.deepEqual(normalizeCrosshairStyle([]), defaultCrosshairStyle);
  assert.deepEqual(
    normalizeCrosshairStyle(Object.create({ color: '#ffffff', length: 24 })),
    defaultCrosshairStyle,
  );
  assert.equal(normalizeCrosshairStyle({ opacity: -1 }).opacity, 0);
  assert.equal(normalizeCrosshairStyle({ opacity: 5 }).opacity, 1);
  assert.equal(normalizeCrosshairStyle({ opacity: 0.726 }).opacity, 0.75);
  assert.equal(normalizeCrosshairStyle({ length: '24' }).length, defaultCrosshairStyle.length);
});

test('classic geometry preserves the existing centered17px cross and T style removes only the upper arm', () => {
  // The former default (lime, 8.5 px arms) as a custom crosshair.
  const classic = crosshairGeometry(legacyDefaultCrosshairStyle);
  assert.equal(classic.size, 96);
  assert.equal(classic.color, '#c6f24e');
  assert.equal(classic.opacity, 1);
  assert.equal(classic.outlines.length, 0);
  const left = classic.fills.find((part) => part.id === 'left')!;
  const right = classic.fills.find((part) => part.id === 'right')!;
  assert.equal(left.x, 39.5);
  assert.equal(right.x + right.width, 56.5);
  assert.equal(right.x + right.width - left.x, 17);
  assert.equal(left.y + left.height / 2, 48);
  assert.equal(classic.fills.length, 4);
  const t = crosshairGeometry({
    ...legacyDefaultCrosshairStyle,
    tStyle: true,
    gap: 3,
    centerDot: true,
  });
  assert.deepEqual(
    t.fills.map((part) => part.id),
    ['left', 'right', 'bottom', 'dot'],
  );
  const dot = t.fills.find((part) => part.id === 'dot')!;
  assert.deepEqual(dot, { id: 'dot', x: 47, y: 47, width: 2, height: 2 });
  assert.equal(t.fills.find((part) => part.id === 'right')!.x, 51);
  assert.equal(t.fills.find((part) => part.id === 'bottom')!.y, 51);
});

test('outlines expand each drawn shape uniformly and all allowed geometry stays inside the shared viewport', () => {
  const values = crosshairGeometry({
    ...defaultCrosshairStyle,
    length: CROSSHAIR_LIMITS.length.max,
    thickness: CROSSHAIR_LIMITS.thickness.max,
    gap: CROSSHAIR_LIMITS.gap.max,
    outline: true,
    outlineWidth: CROSSHAIR_LIMITS.outlineWidth.max,
    centerDot: true,
    opacity: 0,
  });
  assert.equal(values.opacity, 0, 'zero alpha remains a deliberate preference');
  assert.equal(values.outlines.length, values.fills.length);
  for (const fill of values.fills) {
    const outline = values.outlines.find((rect) => rect.id === fill.id)!;
    assert.equal(outline.x, fill.x - 3);
    assert.equal(outline.y, fill.y - 3);
    assert.equal(outline.width, fill.width + 6);
    assert.equal(outline.height, fill.height + 6);
    assert.ok(outline.x >= 0 && outline.y >= 0);
    assert.ok(outline.x + outline.width <= values.size);
    assert.ok(outline.y + outline.height <= values.size);
  }
});

test('copied presets carry the normalized style in a versioned envelope', () => {
  const style = { ...defaultCrosshairStyle, color: '#a123ef', centerDot: true, length: 5 };
  const copied = JSON.parse(formatCrosshairPreset(style));
  assert.deepEqual(copied, { format: 'cswatch-crosshair', version: 1, style });
  assert.deepEqual(
    JSON.parse(formatCrosshairPreset({ ...style, length: 99, remoteAsset: 'x' })).style,
    normalizeCrosshairStyle({ ...style, length: 99 }),
  );
});

test('the default crosshair is a valid CS2 share code for a small classic static pro-style cross', () => {
  const code = decodeCrosshairShareCode(defaultCrosshairCode);
  assert.equal(code.format, 'legacy-v1');
  if (code.format !== 'legacy-v1') return;
  // cl_crosshairstyle 4 (classic static), size 2, thickness 0.5, gap −3, outline 0.5, green, opaque.
  assert.deepEqual(
    [code.style, code.length, code.thickness, code.gap, code.outlineEnabled, code.outline],
    [4, 2, 0.5, -3, true, 0.5],
  );
  assert.deepEqual([code.color, code.red, code.green, code.blue], [1, 0, 255, 0]);
  assert.deepEqual([code.alphaEnabled, code.alpha], [true, 255]);
  assert.deepEqual(
    [code.centerDotEnabled, code.tStyleEnabled, code.followRecoil],
    [false, false, false],
  );
  // Drawn by the recorded-crosshair renderer, scaled with the view like the game (480 lines).
  const at720 = recordedCrosshair(defaultCrosshairCode, 720)!;
  assert.deepEqual(
    [at720.color, at720.outlineColor, at720.length, at720.thickness, at720.gap, at720.outline],
    ['#00ff00', '#000000', 3, 0.75, 1.5, 0.75],
  );
  assert.equal(at720.dynamic, false);
  assert.equal(at720.dot, false);
  assert.equal(at720.tStyle, false);
  // Editing starts from the same crosshair at 1080 lines, in the editor's units.
  const at1080 = recordedCrosshair(defaultCrosshairCode, 1080)!;
  assert.deepEqual(
    defaultCrosshairStyle,
    normalizeCrosshairStyle({
      color: at1080.color,
      length: at1080.length,
      thickness: at1080.thickness,
      gap: at1080.gap,
      opacity: at1080.opacity,
      outline: at1080.outline > 0,
      outlineWidth: at1080.outline,
      centerDot: at1080.dot,
      tStyle: at1080.tStyle,
    }),
  );
});

test('only a crosshair the viewer edited is their own; both defaults leave the share code', () => {
  assert.equal(customCrosshairStyle(undefined), undefined);
  assert.equal(customCrosshairStyle('x'), undefined);
  assert.equal(customCrosshairStyle({ ...legacyDefaultCrosshairStyle }), undefined);
  assert.equal(customCrosshairStyle({ ...defaultCrosshairStyle }), undefined);
  assert.deepEqual(customCrosshairStyle({ ...legacyDefaultCrosshairStyle, gap: 2 }), {
    ...legacyDefaultCrosshairStyle,
    gap: 2,
  });
  assert.equal(
    customCrosshairStyle({ ...defaultCrosshairStyle, color: '#00ffff' })!.color,
    '#00ffff',
  );
});

test('recorded crosshairs are drawn on whole pixels and never lose a thin arm', () => {
  // The default at 720 lines: 0.75 px arms become one pixel, never zero.
  const at720 = recordedCrosshairGeometry(recordedCrosshair(defaultCrosshairCode, 720)!);
  assert.deepEqual([at720.thickness, at720.length, at720.gap, at720.outline], [1, 3, 2, 1]);
  assert.deepEqual(
    at720.arms.map(({ id, x, y, width, height }) => [id, x, y, width, height]),
    [
      ['left', -5, 0, 3, 1],
      ['right', 2, 0, 3, 1],
      ['bottom', 0, 2, 1, 3],
      ['top', 0, -5, 1, 3],
    ],
  );
  for (const height of [480, 720, 844, 1080, 1440])
    for (const arm of recordedCrosshairGeometry(recordedCrosshair(defaultCrosshairCode, height)!)
      .arms) {
      assert.ok(arm.width >= 1 && arm.height >= 1, `${height}: ${arm.id}`);
      for (const v of [arm.x, arm.y, arm.width, arm.height]) assert.ok(Number.isInteger(v));
    }
  // A player's thin crosshair (thickness 0.5) keeps its arms too.
  const thin = recordedCrosshairGeometry(
    recordedCrosshair('CSGO-aAhcL-YbVFH-SpAvG-dM3PV-9mUCP', 720)!,
  );
  assert.equal(thin.thickness, 1);
  assert.equal(thin.arms.length, 4);
});
