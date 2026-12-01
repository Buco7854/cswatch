import { expect, test } from '@playwright/test';
import { build } from 'esbuild';
import { fileURLToPath } from 'node:url';

// The shared output renders offline through the browser's own compressor and wave shaper.
test('the master output keeps single sounds at unity and busy moments within full scale', async ({
  page,
}) => {
  const bundle = await build({
    stdin: {
      contents: `export { connectOutputStage, outputStage } from './src/viewer-audio';`,
      resolveDir: fileURLToPath(new URL('../', import.meta.url)),
    },
    bundle: true,
    write: false,
    format: 'esm',
  });
  await page.route('**/__output_stage__/**', (route) =>
    route.fulfill(
      route.request().url().endsWith('.js')
        ? { contentType: 'text/javascript', body: bundle.outputFiles[0].text }
        : { contentType: 'text/html', body: '<p>output stage</p>' },
    ),
  );
  await page.goto('/__output_stage__/');
  const results = await page.evaluate(async () => {
    const { connectOutputStage } = await import('/__output_stage__/lib.js' as string);
    const rate = 48000;
    // `signal(t)` from 0.2 s for one second, rendered through the stage.
    const render = async (signal: (t: number) => number) => {
      const context = new OfflineAudioContext(1, rate * 1.4, rate);
      const buffer = context.createBuffer(1, rate * 1.4, rate);
      const input = buffer.getChannelData(0);
      for (let i = 0; i < input.length; i++) {
        const t = i / rate - 0.2;
        input[i] = t >= 0 && t < 1 ? signal(t) : 0;
      }
      const source = context.createBufferSource();
      source.buffer = buffer;
      connectOutputStage(context, source, context.destination);
      source.start();
      const output = (await context.startRendering()).getChannelData(0);
      const rms = (data: Float32Array, from: number, to: number) => {
        let sum = 0;
        for (let i = from * rate; i < to * rate; i++) sum += data[i] * data[i];
        return Math.sqrt(sum / ((to - from) * rate));
      };
      let peak = 0;
      for (const value of output) peak = Math.max(peak, Math.abs(value));
      // A steady window well after the onset and the stage's fixed delays.
      return { gainDb: 20 * Math.log10(rms(output, 0.7, 1.1) / rms(input, 0.7, 1.1)), peak };
    };
    const sine =
      (amplitude: number, hz = 440) =>
      (t: number) =>
        amplitude * Math.sin(2 * Math.PI * hz * t);
    // Ten overlapping decaying shots, 100 ms apart, like a spray beside the listener.
    const spray = (t: number) => {
      let sum = 0;
      for (let shot = 0; shot < 10; shot++) {
        const age = t - shot * 0.1;
        if (age >= 0)
          sum += 0.9 * Math.exp(-age * 6) * Math.sin(2 * Math.PI * (180 + shot * 23) * age);
      }
      return sum;
    };
    return {
      quiet: await render(sine(0.2)),
      single: await render(sine(0.6)),
      loud: await render(sine(1.7)),
      spray: await render(spray),
    };
  });
  // Under the threshold the stage is unity: a single sound keeps its level, and two sounds
  // keep their loudness relationship (the authored distance curves pass unchanged).
  expect(Math.abs(results.quiet.gainDb)).toBeLessThan(0.1);
  expect(Math.abs(results.single.gainDb)).toBeLessThan(0.1);
  // A full-scale-plus moment is pulled under full scale, including its onset.
  expect(results.loud.gainDb).toBeLessThan(-4);
  for (const busy of [results.loud, results.spray]) expect(busy.peak).toBeLessThanOrEqual(0.98);
});
