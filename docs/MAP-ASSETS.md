# Maps and game assets

A demo records the match, not the level. cswatch rebuilds the level from Valve's own files: the `assets` service downloads them from Valve's public Steam depots, converts them on the CPU and publishes a pack for browsers to draw. Neither the repository nor the container images contain game files. Each instance downloads what it needs from Valve at runtime, and nothing is redistributed.

- [Running the asset worker](#running-the-asset-worker)
- [How a map is prepared](#how-a-map-is-prepared)
- [Disk, time and download costs](#disk-time-and-download-costs)
- [Which map version is used](#which-map-version-is-used)
- [Shared player, weapon and sound banks](#shared-player-weapon-and-sound-banks)
- [Installed maps, removal and eviction](#installed-maps-removal-and-eviction)
- [Troubleshooting](#troubleshooting)
- [Approved historical sources](#approved-historical-sources)
- [Limits and isolation](#limits-and-isolation)

## Running the asset worker

The default Compose stack starts `assets` with the other services. Preparing official maps is on by default.

| Setting                            | Effect                                                                                                  |
| ---------------------------------- | ------------------------------------------------------------------------------------------------------- |
| `AUTO_OFFICIAL_MAPS_ENABLED=false` | Locks automatic preparation off. If you leave it unset, administrators can switch it in Administration. |
| `OFFICIAL_MAP_POOL=false`          | Keeps preparing each demo's map but stops preparing the active-duty pool in the background.             |
| `CSWATCH_ASSETS_IMAGE`             | Pins the asset image. Deploy it from the same release as `CSWATCH_IMAGE`.                               |

Update both images together:

```sh
docker compose pull web worker assets
docker compose up -d web worker assets
```

The worker needs Linux x86-64 with Landlock ABI 3 or newer and seccomp. It never receives `.env`, the application database, demos or provider credentials.

| Volume                | web         | assets             | worker, transcription |
| --------------------- | ----------- | ------------------ | --------------------- |
| `cswatch-map-assets`  | read-only   | read/write         | not mounted           |
| `cswatch-map-jobs`    | read/write  | read/write         | not mounted           |
| `cswatch-map-catalog` | read-only   | read-only          | not mounted           |
| `cswatch-map-cache`   | not mounted | private read/write | not mounted           |
| `cswatch-data`        | read/write  | not mounted        | read/write            |

## How a map is prepared

The web service queues a map as soon as the parser reads the demo header, usually within a second of the upload finishing. When the queue is empty, the worker also prepares the game's active-duty maps (the `mg_active` group of the official `gamemodes.txt`), one map at a time, so a viewer's map never waits behind more than the map in progress.

1. **Download.** The worker lists the official map files of app 730, depot 2347770, anonymously and with no game install or Steam login. It downloads only the selected map package and the `pak01` entries that map references, over HTTPS, checking each chunk and file against the depot manifest. Maps that keep content in an official community addon (de_debris, de_eldorado, de_poseidon) also fetch that addon from depot 2347773.
2. **Export.** A pinned .NET 11 exporter built on [ValveResourceFormat](https://github.com/ValveResourceFormat/ValveResourceFormat) 21.1 ([tools/cs2export](../tools/cs2export/README.md)) reads the compiled world, its 3D sky, entities, materials, textures, lightmaps, cubemaps, probe volumes and post-processing.
3. **Pack.** Geometry is packed with meshoptimizer. The desktop tier keeps Valve's BC texture blocks; a pinned astc-encoder 5.7.1 build adds the phone ASTC tier. A radar overview is rendered when the game ships none.
4. **Publish.** Every payload is hash-checked, its decoded size and Brotli copy validated, and the pack is published atomically under a new immutable generation.

Each step runs as a separate networkless child process with CPU, memory, time, output and scratch limits. Browsers download packs only through `GET /api/demos/:id/world/...`, which checks access to that demo first. The viewer chooses the desktop tier when the GPU supports BPTC, RGTC and S3TC with 16 texture units, the phone tier when it supports ASTC with 13. Otherwise it shows the 2D map and explains why.

Custom and Workshop maps are not prepared. A demo on such a map opens in 2D when an overview is available.

## Disk, time and download costs

Measured on a 3-CPU host without a GPU:

- **Per map:** 2–6 minutes from download to publication. Mirage on a fresh install took 2 min 50 s from the upload click to the first 3D frame. Once a map is prepared, the 3D view opens about 16 seconds after a 200 Mbit/s upload, because the browser downloads the world while the demo is parsed. Browsers cache world files, so reopening a demo on that map takes a few seconds.
- **Fresh install:** the shared banks take about 43 minutes. Peak disk use was 4.7 GB, mostly the source cache.
- **Active-duty pool:** about 17–20 minutes of worker time, 1.9 GiB of packs and 3–3.5 GiB of source cache.
- **Packs:** baked lighting keeps its full shipped resolution (usually 8192² irradiance), so packs are larger than a typical web download:

| Map        | Desktop download | Phone download | Export |
| ---------- | ---------------: | -------------: | -----: |
| de_mirage  |          125 MiB |         66 MiB |   61 s |
| de_dust2   |          160 MiB |         92 MiB |   83 s |
| de_nuke    |          156 MiB |         78 MiB |   80 s |
| de_inferno |          242 MiB |        135 MiB |      – |
| de_ancient |          286 MiB |        163 MiB |  146 s |
| de_cache   |          351 MiB |        118 MiB |  129 s |
| rush_001   |          387 MiB |        155 MiB |  183 s |

The source cache is capped at 16 GiB and published packs at 32 GiB. The worker refuses to start a job that would leave less than 4 GiB free. On a small disk, set `OFFICIAL_MAP_POOL=false` or `AUTO_OFFICIAL_MAPS_ENABLED=false`.

## Which map version is used

Demo headers name the map but carry no checksum of its contents, so a demo cannot prove which build of the map it was recorded on.

- If the operator approved a [historical source](#approved-historical-sources) that matches the recording exactly, that source is used.
- Otherwise the worker uses the **latest official snapshot**: the map file currently listed in Valve's depot, pinned by manifest, SHA-1 and size. The viewer says so and shows the manifest and the time the listing was checked.
- Names the official listing does not contain, recordings that name an addon and conflicting header fields stay unprepared.

The official listing refreshes at startup and about hourly. A new selection needs a listing no older than 24 hours. Queued jobs keep their pin, and older published snapshots stay valid when the listing changes. Clients never supply URLs, depots, manifests or paths.

## Shared player, weapon and sound banks

### Preparation order

After refreshing the official inventory, the worker prepares landing screenshots for every listed map with a native 720p preview. It publishes Mirage first and keeps existing operator previews. On a three-CPU host with empty tool and source caches, the inventory was ready in 26 seconds and all 23 screenshots were published in 48 seconds from worker startup.

Next comes the viewer’s requested map. Between map requests the worker prepares these shared banks in order:

1. CT/T player models and animations
2. Game sounds
3. First-person weapon rigs
4. Weapon and HUD icons
5. World weapon models
6. Effect textures
7. Recorded agent models requested by demos

The official map pool comes last. Each shared bank yields to a newly requested map. A bank waiting to retry yields to other eligible work. Viewing can begin as soon as the replay is available, and the viewer picks up published banks during the session. All artwork comes from hash-checked resources in the pinned depot. [Asset tools](../tools/assets/README.md)

## Installed maps, removal and eviction

**Administration → Installed maps** lists worker-prepared snapshots, operator-installed maps (read-only there) and the status of the shared banks, with a bounded retry for a failed bank.

A shared category marked **Waiting** has no published bank or recorded preparation step while the depot worker is online. An offline worker, or a worker using only a local game root, reports absent banks as **Not prepared**. The automatic map switch controls map requests and the official pool. Sound and effect textures publish as complete banks. Their individual conversion stages are visible in the worker logs.

**Removing a map** deletes that snapshot for every demo using it. Recordings, accounts, shared banks and source caches stay. A removed snapshot is not downloaded again automatically; a demo owner can request it again after the five-minute cooldown. The worker retires the pack with an atomic rename before deleting only its known files, so an interrupted removal recovers on restart. Unrecognised and operator files are never deleted.

**Eviction under storage pressure.** Old snapshots are kept until space runs out. When a new map would exceed the 32 GiB pack cap or leave less than the 4 GiB conversion space and 512 MiB reserve, or when map request records approach their cap (480 of 512), the worker removes the fewest snapshots needed, least recently served first. It never evicts a map's newest snapshot, the snapshot the current listing selects, a snapshot served in the last 24 hours, one being prepared or removed, an approved snapshot or a manual installation. Each eviction is journaled before anything changes, logged as `map.evicted` and `map.storage_relieved`, and shown in **Installed maps** and **Security events**. Demos on an evicted snapshot use the map's current snapshot, or prepare it on demand.

## Troubleshooting

The viewer explains why a map is missing: preparation disabled, worker unavailable, official listing missing or stale, unknown official map, invalid recording identity, or no permission to request it. While a job runs, it shows the worker phase: `tools`, `source`, `geometry`, `desktop`, `mobile`, `publishing`.

```sh
docker compose ps
docker compose logs --timestamps -f assets
```

Useful structured events:

| Event                                    | Meaning                                                                                      |
| ---------------------------------------- | -------------------------------------------------------------------------------------------- |
| `map.phase`, `map.ready`, `map.failed`   | Progress of one map job                                                                      |
| `map.auto_requested`, `map.auto_skipped` | (web) a demo's map was queued from its header (`from: header`) or at replay time, or skipped |
| `map.pool_requested`, `map.pool_ready`   | Background active-duty preparation                                                           |
| `presentation.failed`, `sound.failed`    | A shared bank failed; `step` names the stage and `detail` the reason class                   |
| `presentation.yielded`                   | A bank paused for a queued map (not a failure)                                               |

Listing failures carry a fixed `phase` (storage, toolchain, downloader, metadata, publication), `code`, `retryAt` and, when available, `exitCode`. Steam exit code 4 is `steam_rate_limited` and pauses Steam work for 15 minutes. A failed bank keeps its reason and the tails of its stage logs under `MAP_CACHE_DIR/diagnostics/` until it next succeeds. Share these fields rather than raw cache logs.

Owners can retry a failed map after a five-minute cooldown. A job gets three conversion attempts per request generation and a 45-minute deadline. Source mismatches and revoked approvals stay failed until the operator corrects them. Administration shows the web image's revision; updating the web image does not update the assets image.

## Approved historical sources

To pin a recording to the exact map build it was played on, an operator can approve a source. The catalog starts empty (`{ "schemaVersion": 1, "entries": [] }`). An entry must match the recorded `map`, `buildNum`, `patchVersion`, `demoVersionGuid` and `addonPresence: "none"`, and name app 730, depot 2347770, one manifest and the map package SHA-256. See the [shared contract](../shared/map-acquisition.d.ts) and [catalog schema](../backend/src/map-catalog.ts).

```sh
docker compose --profile maintenance run --rm -T catalog < /trusted/catalog.json
```

The networkless updater accepts at most 256 KiB and 512 entries and replaces the catalog atomically. Removing an entry revokes that source and its pack URLs; it does not block the latest-snapshot fallback. `node tools/assets/inspect-map-identity.mjs --replay manifest.json --catalog catalog.json` reports a replay's map identity and matching candidates without contacting Steam. An approval records the operator's judgement; it does not cryptographically prove the recording's geometry.

**Manual installation.** Put a worker output tree (`<map>/` and `overviews/<map>/`) in the assets volume. It is labelled version-unverified and used only while automatic preparation is off.

## Limits and isolation

| Bound                           | Value                                         |
| ------------------------------- | --------------------------------------------- |
| Pending / retained map requests | 32 / 512 (scans stop at 1,024 entries)        |
| Owner requests                  | 6 per hour per owner, 12 per hour per IP      |
| Source and tool cache           | 16 GiB, 2 manifests                           |
| Published packs                 | 32 GiB                                        |
| Conversion scratch              | 3 GiB, needs 4 GiB free; 512 MiB reserve kept |
| Job deadline                    | 45 minutes, 3 attempts per generation         |
| Container defaults              | 8 GiB RAM, 2 CPUs, 128 processes              |

The service has its own egress network and no published ports, a read-only root, UID/GID 1000, no capabilities and `no-new-privileges`. Conversion children run under `asset-network-deny`: Landlock limits writes to the job's scratch directory, and seccomp denies networking, process creation, metadata changes and cross-process signals. New volume roots are owned by UID 1000; bind mounts need the same owner. Pinned tools (.NET SDK, ValveResourceFormat, the Steam depot downloader and its NuGet packages, astc-encoder, Convection Texture Tools) are downloaded from fixed URLs and checked against SHA-256/SHA-512 pins before use. See [SECURITY.md](../SECURITY.md#official-game-files) for what is and is not verified about depot downloads.

Build the image locally with `docker build --target assets -t cswatch:assets .`.
