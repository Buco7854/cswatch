import type { Manifest } from './format';
import type { TextureTier } from './textures';

/** The texture set one tier draws from. */
export const worldTextures = (manifest: Manifest, tier: TextureTier) =>
  tier === 'phone' ? manifest.phone : manifest;

/** The sky and the special textures (lighting, probes, cubemaps) the renderer binds. */
export function worldTextureSelection(manifest: Manifest, tier: TextureTier) {
  const textures = worldTextures(manifest, tier);
  // The main world's enabled env_sky, else any world's; its cube texture, else no backdrop.
  const skies = [...manifest.environments]
    .sort((a, b) => Number(a.sky) - Number(b.sky))
    .flatMap((environment) => environment.entities.filter((e) => e.classname === 'env_sky'))
    .sort((a, b) => Number(Boolean(a.startdisabled)) - Number(Boolean(b.startdisabled)));
  const isCube = (name: unknown) =>
    typeof name === 'string' && (textures.specials[name]?.levels.at(-1)?.d ?? 0) % 6 === 0;
  let skyEntity: (typeof skies)[number] | undefined,
    skyMaterial: (typeof manifest.materials)[number] | undefined,
    skyName: string | undefined;
  for (const entity of skies) {
    const material = manifest.materials.find((mat) => mat.name === entity.skyname);
    const slots = Object.entries(material?.slots ?? {});
    const name = [material?.slots.g_tSkyTexture, ...slots.map(([, value]) => value)].find(isCube);
    if (material && typeof name === 'string') {
      [skyEntity, skyMaterial, skyName] = [entity, material, name];
      break;
    }
  }
  const required = new Set(['vrf/brdf_lut', ...(skyName ? [skyName] : [])]);
  for (const env of manifest.environments) {
    if (tier === 'phone') required.add(manifest.phone.lightmaps[env.world]);
    else
      for (const kind of ['irradiance', 'directional_irradiance', 'direct_light_shadows'])
        required.add(env.world + '/lightmaps/' + kind + '.vtex');
    for (const e of env.entities)
      for (const key of ['cubemaptexture', 'lightprobetexture', 'lightprobetexture_dlshd'])
        if (typeof e[key] === 'string' && !(tier === 'phone' && key.endsWith('_dlshd')))
          required.add(e[key]);
  }
  return { textures, skyEntity, skyMaterial, skyName, required };
}

/** The master post-processing volume's grade and exposure. */
export function worldPost(manifest: Manifest) {
  const controller = manifest.environments
    .find((environment) => !environment.sky)
    ?.entities.find(
      (entity) =>
        entity.classname === 'post_processing_volume' && entity.master && !entity.startdisabled,
    );
  const params =
    manifest.post[String(controller?.postprocessing)] ?? Object.values(manifest.post)[0];
  const exposure = controller?.enableexposure ? Number(controller.minexposure ?? 1) : 1;
  return { params, exposure };
}

/**
 * Every payload the renderer reads for one tier, in the order it needs them: grade and
 * geometry, then the pages its first draw waits for, then finer mips smallest first.
 * The same rule as the texture stream's waves.
 */
export function worldPayloads(manifest: Manifest, tier: TextureTier): string[] {
  const { textures, required } = worldTextureSelection(manifest, tier);
  const pages = new Map<string, number>();
  const page = (file: string, mips: { file?: string; w: number; h: number }[]) =>
    mips.forEach((mip, index) => {
      const name = mip.file ?? file;
      const wave =
        !mip.file || index === 0 || Math.max(mip.w, mip.h) <= 16 ? 0 : Math.max(mip.w, mip.h);
      pages.set(name, Math.min(pages.get(name) ?? Infinity, wave));
    });
  for (const bank of textures.arrays) page(bank.file, bank.mips);
  for (const [name, texture] of Object.entries(textures.specials))
    if (required.has(name)) page(texture.file, texture.levels);
  const first = [
    worldPost(manifest).params.lut,
    manifest.geometry.ib,
    manifest.geometry.vb,
    ...(manifest.geometry.instances ? [manifest.geometry.instances.file] : []),
  ];
  const textured = [...pages].sort((a, b) => a[1] - b[1]).map(([name]) => name);
  return [...new Set([...first, ...textured])].filter((name) => name in manifest.files);
}
