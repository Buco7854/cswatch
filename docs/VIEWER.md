# Viewer and renderer

Developer notes for `frontend/src`. The [UX contract](UX.md) covers layout and interaction rules, the [replay contract](ARCHITECTURE.md#replay-contract) covers transport, and [replay metadata](REPLAY-METADATA.md) covers recorded evidence and availability.

## Playback

- `Viewer.tsx` owns transport and selection. `playback.ts`, `playback-clock.ts` and `player-pose.ts` stay independent of three.js.
- The clock is bounded by contiguous decoded chunks and rebases on seek, speed, visibility and buffering without clamping elapsed demo time. Categorical fields stay on their recorded sample.
- Positions, crouch and the eye point follow one monotone cubic curve through the neighbouring samples from `poseTimingAt`, so bodies, cameras, foot plants and tracer origins agree. A respawn, teleport, round boundary or missing neighbour keeps that end of the interval straight. Angles use wrap-safe interpolation shared by players, camera and equipment.
- Components that move during playback must draw from the scene's time (`useSceneTick`, or `replayFrames.tick` inside `useFrame`), not from the tick React publishes ten times a second for the HUD. `tests/scene-time.spec.ts` fails when the scene repeats frames.
- `replay-opening.ts` picks the first live round and a living player's POV. An explicit tick in the URL, then a position saved in the tab, override it.
- A chunk that fails to load is a wait: `useReplay.ts` requests it again after 1, 2, 4 and then every 8 seconds while that moment is needed, and resumes playback if it was playing.
- `review-prompts.ts` and `review-moments.ts` associate throws, detonations and kills with immutable player IDs and exact ticks. A trajectory's last sample is never claimed as a landing. Moment actions are ordinary seeks and camera changes.

## World renderer

Maps are native packs from [tools/cs2export](../tools/cs2export/README.md), drawn by `world/`, a WebGL2 port of ValveResourceFormat 21.1's CS2 shaders (MIT).

- `renderer.ts` streams geometry and textures, compiles one program per material role set, and draws the sky, then each world (main and 3D sky) with its own depth clear: opaque, cutout, then sorted translucent ranges. Ranges outside the frustum or hidden by recorded entity state are skipped.
- `world.frag.glsl` covers the shader families in exported maps: complex/generic, environment and two-layer blend, vertex-lit, glass, foliage, overlays and decals, effects, water, unlit and sky. Unknown shaders use the generic path. Lighting uses baked irradiance, directional and sun-shadow lightmaps or probe volumes, box-projected cubemaps, the authored sun and fog, and the map's tonemap.
- Repeated geometry is drawn instanced: each instance reads its transform, cubemap, probe volume and tint from a table, as ValveResourceFormat's `SceneAggregate` does. `tools/cs2export/expand.mjs` writes the expanded equivalent for comparison.
- `compositor.ts` owns the frame: native world, three.js players and equipment, smoke, x-ray, the first-person rig and labels, graded once. It renders on demand; tick, camera, asset, resize and held-key changes invalidate. Programs for players, equipment and effects are linked when they mount and kept, so playback never compiles a shader mid-frame.
- `queries.ts` builds a triangle BVH from opaque ranges for the follow camera, feet, labels, tracers and wall-impact sounds. `entity-playback.ts` applies recorded doors, breakables and visibility to ranges and BVHs on play, seek and rewind.
- `textures.ts` picks the tier: desktop (BC as stored, 16 texture units) or phone (ASTC, lightmaps packed into arrays, HDR log-encoded per channel, 13 units). Materials with more roles than the device has units drop their least important roles first. Without either, the viewer shows the 2D map.
- The drawing context supplies the GPU class and texture tier. Desktop packs contain DXT1/5 in linear and sRGB, BC4/5 and BC6H/7, so all four WebGL compression extensions are required. Chromium (including Edge), Firefox and Safari expose these extensions according to the adapter and graphics driver. Either float or half-float color-buffer support suffices for the RGBA16F render target. [ANGLE backend support](https://github.com/google/angle/blob/main/doc/ExtensionSupport.md) · [Firefox extension checks](https://github.com/mozilla-firefox/firefox/blob/main/dom/canvas/WebGLContextExtensions.cpp) · [WebKit extension checks](https://github.com/WebKit/WebKit/blob/main/Source/WebCore/html/canvas/WebGL2RenderingContext.cpp)
- On Windows and Linux the available formats depend on the driver and backend. Khronos documents all four BC extensions on modern Intel adapters. Apple Silicon supports both BC and ASTC through Metal, including in Safari, while Intel Macs use BC for the desktop pack. macOS OpenGL lacks BC7. The viewer prefers BC whenever the drawing context exposes the required formats. [Khronos WebGL platform guide](https://github.com/KhronosGroup/3D-Formats-Guidelines/blob/main/KTXDeveloperGuideWebGL.md)
- Each pack lists its limits in `unsupported`: for example frustum-only culling, static vertex animation and wind, static effect time and no dynamic local lights.
- **Coordinates.** The native world stays in Source inches, Z-up. three.js actors use `(X, Z, -Y) × 0.0254` metres, Y-up; `world/space.ts` holds the one transform. Keep equipment's offline rotation and agent rigs' runtime rotation distinct.

## Players, weapons and effects

- **POV visibility.** POV excludes the selected controller’s world rig and any live rig sharing its recorded player-pawn handle. The selected corpse stays hidden during the death camera. A gap in the same player’s samples holds their last eye position. Selecting an absent pawn or losing a pawn that is still rendered under another controller switches to overhead until the selected pawn returns. Living POV actors cast no world shadow. A corpse still contributes to the native sun-shadow pass while shadows are enabled.
- **Third person.** The shared action bank (`agents/actions.glb`) gives each firearm its carry pose, fire, reload and draw; two-bone IK returns both hands to the weapon's grip. Locomotion blends Valve's walk, run, idle and crouch clips with the game's own blend space (`shared/agent-locomotion-blend.json`). Airborne, ladder, flinch and death clips follow the recorded pawn state, and deaths use the agent's ragdoll. Missing rigs fall back to class poses, then capsules.
- **First person.** Prepared hands and weapon rigs use their own depth pass and projection inside the graded frame. Draw, fire, reload, inspect, pin pull and plant clips play only from recorded evidence (`pov-actions.ts`).
- **Shots.** Every shot presentation shares one recorded ray (`recorded-shot.ts`): tracer, impact, decal, sound, smoke tunnel and blood. Tracers use each weapon's official tracer particle and frequency (`shared/weapon-tracers.json`).
- **Smoke** ports the CS2 smoke volume shader (`smoke-volume-shaders.ts`, constants in `smoke-field.ts`). Label occlusion marches the same samples on the CPU, so change both together. `smokeShaderDensity` is the one calibrated density mapping.
- **Sound** uses CS2's mix from the pinned game files (`shared/gameplay-sound-mix.json`): event volumes, mix groups, distance curves, per-entity blocking and the voice graph's occlusion. `viewer-audio.ts` ends in a limiter; change its threshold together with the makeup trim and `output-stage.spec.ts`.
- **Generated registries.** `weapon-tracers.json`, `agent-locomotion-blend.json` and `gameplay-sound-mix.json` are generated by `tools/assets/update-*.mjs` from pinned game files. Regenerate them rather than editing by hand.

## Resources

- `model-cache.ts` and `scoped-gltf-loader.ts` own bounded leases for players, equipment and rigs. Cancel transfers promptly, let in-flight decoding settle before releasing, and dispose instance clones without touching shared cache entries.
- Native x-ray shares the posed skeleton and draws only an outline using stencil bits; it never disposes cached geometry, textures or the skeleton.
- Late equipment and artwork discovery keeps valid partial catalogs and stops on completion, 401/403 or identity change. Missing artwork falls back to the recorded equipment name.
- Auto quality uses the desktop profile on fine-pointer laptops, including integrated GPUs. Touch-only phones and tablets, software rendering and limited GPU capabilities use lower detail. The Performance overlay identifies the profile and GPU class. Auto quality classifies the WebGL context before loading geometry. Adaptive resolution holds each level at least 8 seconds and 15 seconds before raising, because each canvas resize stalls the GPU. Options › Performance shows frame rate, frame times, draw calls, triangles, estimated GPU memory, render scale and tier.

## Interface

- `viewer-layout.css` owns responsive geometry; `viewer-presentation.css` owns the shared palette and visibility. Instrument geometry stays with the instrument. `useReviewLayout` keeps radar, score, objective, feed and roster footprints apart.
- `ActorOverlays.tsx` projects posed heads into one DOM layer after the world samples camera and player transforms. Labels shrink or hide on collision and are never moved off their player. Keep DOM measurements and React state out of the projection pass.
- `useViewerChrome.ts` owns tap, keyboard and idle visibility. Hidden controls stay inert and recoverable; captions stay independent.
- Reuse the confirmation and control components, and scope identity-aware mutations across asynchronous work.

## Debugging

| Symptom                       | Where to look                                                                                                                                                                                         |
| ----------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A map looks wrong             | Capture the same pose on both tiers with `node tools/cs2export/capture.mjs` (`CS2_LAB_TIER=phone`) and compare with `compare.mjs`. Check the pack's `unsupported` list and the material at that spot. |
| Overhead view shows holes     | `tools/cs2export/coverage.mjs` measures radar coverage (near-black radar pixels count as solid).                                                                                                      |
| Stepped motion                | The component reads React's HUD tick instead of the scene time.                                                                                                                                       |
| Stutter                       | A shader linked inside a frame; check that new materials mount through the compositor's warm-up.                                                                                                      |
| Doors or breakables wrong     | `world/entity-playback.ts` against the recorded track at that tick, on play, seek and rewind.                                                                                                         |
| Player holds a weapon wrongly | `agents/actions.glb` is published beside `ct.glb` and `t.glb`, and the bank has `weapon:KEY:idle`. Airborne, ladder and spine twist need a replay with the `pawnMovement` capability.                 |
| Recorded agent not shown      | `agent-model-requests.json` in the jobs volume, the `agent-models` category status and `/api/assets/agents`.                                                                                          |
| Missing game sounds           | A verification build exposes `__cswatchCapture.gameplayAudio` counters (`waited`, `late`, `over`, `burst`, `limited`, `inaudible`). Replays keep the events recognised when they were parsed.         |
| Slow first open               | Follow the worker's `map.phase` events separately from the browser download; see [maps](MAP-ASSETS.md#troubleshooting).                                                                               |

Replays processed by an older parser lack newer capabilities (recorded shot rays, tracer frequency, pawn movement). Upload the demo again to get them.
