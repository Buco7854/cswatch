import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import test from 'node:test';

const require = createRequire(import.meta.url);

test('Cheerio can select and traverse HTML with the patched domutils', () => {
  const { load } = require('cheerio');
  const $ = load('<main><section><p>A<b>B</b></p><p>C</p></section></main>');

  assert.equal($('section p').first().text(), 'AB');
  assert.equal($('main').find('p').length, 2);
  assert.equal($('p').parent().length, 1);
});

test('RenderKid renders errors with its older CSS selector engine', () => {
  const RenderKid = require('renderkid');

  assert.match(new RenderKid().render('<div>Hello <span>world</span></div>'), /Hello.*world/);
});

test('SVGO can optimize SVGs using CSS selectors', () => {
  const { optimize } = require('svgo');
  const svg =
    '<svg xmlns="http://www.w3.org/2000/svg"><style>path { fill: red }</style><path d="M0 0h5v5z"/></svg>';

  assert.match(optimize(svg).data, /<svg/);
});
