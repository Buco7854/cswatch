import { packPayload } from './pack-files.mjs';
import { materialCap } from './texture-tiers.mjs';

// Drop whole authored levels, preserving the remaining Valve block payloads.
// The desktop tier takes the first plan whose estimate fits its budget; only material texture
// caps and texel density give way. A map that still exceeds the budget keeps its quality.
const desktopPlans = [
  { target: undefined, max: 1024 },
  { target: undefined, max: 512 },
  { target: 1, max: 512 },
  { target: 1, max: 256 },
  { target: 0.75, max: 256 },
];
const desktopBudget = 91 * 1024 ** 2;

export function selectDesktopLevels(scene, density, read, geometryBytes) {
  // Each texture level's stored size is measured once with the writer's own packing, so plans are
  // chosen on measured bytes rather than category ratios.
  const packedLevels = new Map();
  function packedLevel(texture, level) {
    const key = texture.file + ':' + level.offset;
    let size = packedLevels.get(key);
    if (size === undefined) {
      const bytes = read(texture.file).subarray(level.offset, level.offset + level.size);
      size = packPayload(bytes, texture.format).bytes.length;
      packedLevels.set(key, size);
    }
    return size;
  }
  function texturePlanCaps(plan) {
    const caps = new Map();
    for (const [name, material] of Object.entries(scene.materials)) {
      const cap = materialCap(material, density.get(name), plan.target, plan.max);
      for (const texture of Object.values(material.slots))
        caps.set(texture, Math.max(cap, caps.get(texture) ?? 0));
    }
    return caps;
  }
  function capFor(name, category, plan, caps) {
    if (category === 'cubemaps' || category === 'sky') return 128;
    // Baked lighting (lightmaps, sun shadows and probe volumes) keeps its full shipped
    // resolution on every plan; only material textures give way to the budget.
    if (category === 'lightmaps') return Infinity;
    return category === 'textures' ? (caps.get(name) ?? Math.min(256, plan.max)) : Infinity;
  }
  function desktopEstimate(plan) {
    const caps = texturePlanCaps(plan);
    let bytes = geometryBytes;
    for (const [name, texture] of Object.entries(scene.textures)) {
      const category = scene.files[texture.file].category;
      const cap = capFor(name, category, plan, caps);
      let kept = texture.levels.filter((level) => Math.max(level.w, level.h) <= cap);
      if (!kept.length) kept = texture.levels.slice(0, 1);
      // The shader samples a lightmap's top level only.
      if (category === 'lightmaps') kept = kept.slice(-1);
      bytes += kept.reduce((n, level) => n + packedLevel(texture, level), 0);
    }
    return bytes;
  }
  // When no plan fits, reducing material textures would lose detail without meeting the budget,
  // so the map keeps full detail and reports its overage.
  let desktopPlan;
  for (const plan of desktopPlans) {
    const size = desktopEstimate(plan);
    if (!desktopPlan || size <= desktopBudget)
      desktopPlan = {
        ...plan,
        overBudget: size > desktopBudget,
        estimateMiB: +(size / 1024 ** 2).toFixed(1),
      };
    if (size <= desktopBudget) break;
  }
  const textureCaps = texturePlanCaps(desktopPlan);
  const sourceLevels = new Map();
  for (const [name, texture] of Object.entries(scene.textures)) {
    sourceLevels.set(
      name,
      texture.levels.map((level) => ({ ...level })),
    );
    const category = scene.files[texture.file].category;
    const cap = capFor(name, category, desktopPlan, textureCaps);
    while (
      texture.levels.length > 1 &&
      Math.max(texture.levels.at(-1).w, texture.levels.at(-1).h) > cap
    ) {
      texture.levels.pop();
      texture.first++;
    }
    if (category === 'lightmaps') texture.levels = texture.levels.slice(-1);
    const skipped = texture.levels.at(-1).level;
    for (const level of texture.levels) level.level -= skipped;
  }
  return { desktopPlan, sourceLevels };
}
