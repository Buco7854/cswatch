# Architecture

cswatch is a single-host TypeScript application: a Fastify web service with SQLite, networkless workers that parse demos and transcribe voice, a separate asset service that prepares official maps, and a React/WebGL2 viewer that does all rendering in the browser. The server needs no GPU.

- [Services and data flow](#services-and-data-flow)
- [Repository layout](#repository-layout)
- [Demo ingestion](#demo-ingestion)
- [Replay contract](#replay-contract)
- [Maps and shared assets](#maps-and-shared-assets)
- [Viewer](#viewer)
- [Accounts, guests and providers](#accounts-guests-and-providers)
- [API shape](#api-shape)
- [Retention](#retention)
- [Scaling limits](#scaling-limits)

## Services and data flow

```mermaid
flowchart LR
  Browser[Browser<br/>React + WebGL2] --> Proxy[Operator HTTPS proxy]
  Proxy --> Web[web<br/>Fastify API and app]
  Web --> DB[(SQLite WAL)]
  Web --> Files[(Private demo files)]
  Worker[worker<br/>no network] --> DB
  Worker --> Parser[Native parser child<br/>Landlock + seccomp]
  Parser --> Files
  Speech[transcription<br/>optional, no network] --> Files
  Web --> Jobs[(Map job queue)]
  Jobs --> Assets[assets<br/>map and bank preparation]
  Steam[(Valve Steam depots)] --> Assets
  Assets --> Convert[Networkless export<br/>and texture encoding]
  Convert --> Packs[(Immutable map packs)]
  Packs --> Web
```

| Service         | Image              | Network            | Role                                                                                          |
| --------------- | ------------------ | ------------------ | --------------------------------------------------------------------------------------------- |
| `web`           | `cswatch`          | Inbound from proxy | Accounts, uploads, access checks, streaming replays and map packs, provider APIs              |
| `worker`        | `cswatch`          | None               | Claims queued demos, runs the sandboxed parser, validates and publishes replays, housekeeping |
| `transcription` | `cswatch`          | None               | Optional offline Whisper captions for recorded voice                                          |
| `assets`        | `cswatch:assets-*` | Valve depots only  | Downloads and converts official maps and shared banks in networkless children                 |
| `catalog`       | `cswatch:assets-*` | None               | One-shot installer for the approved historical map catalog                                    |

`WORKER_ROLE=parse|transcription|all` selects what a worker process schedules, so long speech jobs never delay uploads.

### Database startup

Every store opener takes a SQLite write lock with `BEGIN IMMEDIATE` before reading `user_version`. On an upgrade from schema 11 or later, the lock holder takes a private `VACUUM INTO` snapshot through a second, read-only connection. The lock prevents concurrent writes while the snapshot includes committed WAL data. Other processes wait up to 30 seconds for the lock and then see the committed version or fail with a lock error. All pending steps, their version bumps, `foreign_key_check` and `quick_check` share a transaction. A failure rolls back the batch. Fresh installations create the current schema directly. The three newest migration backups stay beside `replay.db`.

## Repository layout

| Path                  | Contents                                                                                          |
| --------------------- | ------------------------------------------------------------------------------------------------- |
| `backend/src`         | Web server, workers, parser supervisor, storage, accounts, providers, asset delivery              |
| `backend/native`      | Landlock/seccomp launcher for the parser (`parser-sandbox.c`)                                     |
| `frontend/src`        | React app, viewer, playback, audio and HUD; `world/` is the WebGL2 map renderer                   |
| `shared`              | Types, registries and validators shared by the server, the browser and the asset tools            |
| `tools/assets`        | Asset worker and preparation tools ([README](../tools/assets/README.md))                          |
| `tools/cs2export`     | .NET map exporter on ValveResourceFormat and the packers ([README](../tools/cs2export/README.md)) |
| `tools/transcription` | Offline speech model preparation ([README](../tools/transcription/README.md))                     |
| `scripts`             | Test fixture download, container smoke tests, locale and graphics checks                          |

## Demo ingestion

1. The web service streams an upload into a quota reservation (maximum size first, actual size once received), checks the file signature and queues the demo. It never parses or decompresses untrusted data itself.
2. A worker atomically claims the row, copies the input into a random job directory and starts the native parser through the required Landlock/seccomp launcher. The child reads runtime code and its own job only: no database, other demos, provider environment, network, forks or process escape. Unsupported kernels fail closed.
3. The parent polls bounded scratch files, validates the compressed artifacts against versioned schemas and quotas, and promotes them only if the row still owns the processing state. Failed publication removes promoted fragments.
4. The parser writes the map name from the header within about a second, so the web service can queue the map before parsing finishes.

States: `uploading → queued → processing → ready | failed`. Interrupted jobs fail after their deadline instead of retrying a crashing input. Workers poll every two seconds; maintenance runs every minute. Failure codes are stage-specific and never include raw native output.

## Replay contract

`shared/playback.d.ts` defines the replay data and the version 3 streamed transport.

- **Layout.** Prepared output is `manifest.json.gz` plus `chunks/<index>.json.gz`. The manifest holds global events, rounds, dead-time indexes, whole-match ticks and world bounds. Each chunk has at most 480 new samples, one shared boundary frame and 80 preceding spatial frames for trail context, within 4 MiB decoded. Limits: 16 MiB metadata, 512 MiB aggregate decoded chunks, 160 MiB stored output, all validated before publication.
- **Sampling.** Player state is sampled every four recorded ticks (16 Hz at 64 tick), keeping off-grid endpoints. Optional per-tick aim tracks and horizontal travel anchors refine angles and locomotion. Events keep their recorded ticks. Player IDs are strings; positions and angles stay in Source coordinates (inches, Z-up).
- **Evidence only.** Optional native fields (inputs, economy, counters, crosshairs, items, sounds, communications) carry explicit capability flags. Missing values stay unknown and are never inferred from partial segments. See [replay metadata](REPLAY-METADATA.md).
- **Access.** The server checks access on the manifest and on every chunk.
- **Browser.** `replay-cache.ts` keeps at most three decoded slices and two requests, prefetches forward and cancels on seek. The playback clock follows monotonic elapsed time but advances only through contiguous decoded chunks, so buffering never produces catch-up jumps. One recorded-pose sampler interpolates positions on a monotone cubic through neighbouring samples and shortest-angle yaw/pitch, shared by cameras, players and equipment.
- **Audio.** Gameplay sound cues are optional chunk data (at most 100,000 cues, 4,096 per chunk). If they overflow the budget, the writer republishes the primary data intact and marks audio coverage truncated.
- **Versioning.** On startup a parser worker queues ready demos whose recorded replay version is older than its own. It copies the retained input, retires derived chunks, manifest and captions, and releases their storage reservation before parsing. The demo ID, owner, sharing and bookmarks survive. Captions follow the usual transcription policy after publication.

## Maps and shared assets

The asset service is the only component with outbound network access, restricted to fixed Valve and pinned tool endpoints. It has no application database, demos, accounts or provider secrets. It exports each official map with `tools/cs2export`, packs a desktop BC tier and a phone ASTC tier, validates every payload hash and publishes an immutable generation with a same-parent no-replace rename. `shared/native-world-format.mjs` validates packs in the worker, the server and the browser. The web service serves pack files only through demo-authorized, generation- and hash-bound URLs, cached immutably by browsers.

Map jobs live in a bounded filesystem queue under one `flock` owner. Request IDs hash the selected source; content pack IDs also include the downloaded SHA-256, and both include the preparer format revision. Operator guide: [maps and game assets](MAP-ASSETS.md).

## Viewer

`frontend/src/world` draws the native pack in WebGL2: a port of ValveResourceFormat's CS2 shaders with baked lightmaps, probe volumes, cubemaps, fog and the map's tonemap. `world/compositor.ts` composes the world, three.js players and equipment, volumetric smoke, x-ray and the first-person rig into one HDR frame and grades it once. `world/queries.ts` builds a triangle BVH for camera, floor, label and sound queries. Devices without BC or ASTC support, and demos without a pack, get the calibrated 2D map. Maintenance notes: [viewer](VIEWER.md).

## Accounts, guests and providers

- **Accounts.** A user owns credentials, sessions, demos and notes. `identities(provider, subject, user_id)` keeps external identities separate from accounts. Passwords use Argon2id; sessions are random tokens stored as SHA-256 digests. Login and password changes revalidate the account inside a synchronous SQLite transaction after asynchronous hashing. Passkeys, TOTP and recovery codes are described in [account security](ACCOUNT-SECURITY.md).
- **First run.** An instance without an administrator serves only health, configuration and setup. `setup.ts` writes a one-time code to a private file and stores its hash.
- **Guests.** `guest.ts` issues an opaque HttpOnly capability with its own CSRF value. A guest principal owns files but cannot sign in or appear in account lists. Every read checks the capability; maintenance deletes expired guests before their files.
- **Steam.** Sign-in and linking use verified OpenID assertions. Match sync stores an encrypted game authentication code, a cursor and a bounded list of share codes. An optional shared Game Coordinator session imports a member's replays after checking the roster and the returned replay path. Steam sign-in alone never authorizes a demo download.
- **FACEIT.** A profile is linked through the verified Steam ID. Imports require the linked subject in the match roster and an approved Downloads API token.
- **Remote downloads.** `remote-download.ts` enforces an exact host policy, public DNS pinning, no redirects and streaming byte and time bounds. There is no general URL fetch endpoint.

## API shape

| Route                                                                                         | Purpose                                                                         |
| --------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------- |
| `/api/config`, `/api/health`                                                                  | Non-secret instance configuration, build identity, health                       |
| `/api/setup`                                                                                  | One-time first administrator enrolment                                          |
| `/api/auth/*`                                                                                 | Local accounts, Steam, passkeys, factors, sessions, recovery                    |
| `/api/guest/session`                                                                          | Expiring guest capability with separate CSRF                                    |
| `/api/demos`, `/api/demos/:id`                                                                | Streamed uploads, owned and shared library, rename, visibility, delete          |
| `/api/shared-demos/:id`                                                                       | Remove a demo from the member's Shared with me list                             |
| `/api/demos/:id/playback`, `.../playback/chunks/:index`                                       | Authorized replay manifest and chunks                                           |
| `/api/demos/:id/map-assets`, `.../world/...`, `.../world-prefetch`                            | Map readiness, owner-authorized preparation, pack payloads                      |
| `/api/demos/:id/captions`                                                                     | Caption status and artifact; owner retry                                        |
| `/api/demos/:id/bookmarks`, `/api/bookmarks/:id`                                              | Private notes                                                                   |
| `/api/connections/*`                                                                          | Steam sync and FACEIT history and imports                                       |
| `/api/maps/*`, `/api/assets/*`, `/api/sound-assets`, `/api/effect-assets`, `/api/map-preview` | Overviews, models, artwork, sounds and effects under the instance access policy |
| `/api/admin/*`                                                                                | Instance policy, users, audit, installed maps, preparation diagnostics          |

Errors return a safe `detail`; provider responses, tokens and native messages are never exposed. Unknown API paths return 404. Unsafe requests require the exact Origin and a CSRF token.

## Retention

Everything a long-running instance accumulates has a bound. Operator-managed files are never removed by these rules.

| What grows                                                                                                                            | Bound                                                                                                                                                                                                      | Enforced by                                                  |
| ------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------ |
| Container output                                                                                                                      | `LOG_MAX_SIZE` (10m) × `LOG_MAX_FILES` (5) per service                                                                                                                                                     | Compose `json-file` logging                                  |
| Request log lines                                                                                                                     | One pair per API request. Routine fetches of chunks, world payloads, sounds, models and bundles are skipped at the default level; their failures are logged                                                | `bulkFileRoutes` in `server.ts`                              |
| Sessions, auth states, nonces, rate limits, grants, reset and setup links, receipts, mail codes, passkey and authenticator enrolments | Deleted at their deadline, every minute even when idle                                                                                                                                                     | `sweepExpiredRecords` in the parse and transcription workers |
| Audit                                                                                                                                 | 90 days, plus per-outcome caps (58,000 rows in total), applied every 128 writes                                                                                                                            | `Store.audit`, worker sweep                                  |
| Demos, replays, notes                                                                                                                 | Per-user and global storage quotas, `RETENTION_DAYS`, guest expiry; 500 notes per member and demo                                                                                                          | Upload reservation, worker housekeeping                      |
| Parser and transcription scratch                                                                                                      | Removed after the job; leftovers after the parser timeout                                                                                                                                                  | Worker housekeeping                                          |
| Steam match history                                                                                                                   | Newest 500 matches per member                                                                                                                                                                              | `steam-history.ts`                                           |
| Shared with me entries                                                                                                                | Newest 500 opened shared demos per member; removed when the owner stops sharing or deletes the demo, and filtered by the access rule when listed                                                           | `shared-demos.ts`, `demos` foreign key                       |
| Map job requests and results                                                                                                          | 512 retained and 1,024 scanned per folder; earlier-revision records retired hourly; at 480 records, failed latest-official records and then least recently served older snapshots retire                   | `retireSupersededMapJobs`, `relieveMapStorage`               |
| Map removal records                                                                                                                   | 512 retained; kept because a removed snapshot must not download again                                                                                                                                      | `map-removals.ts`                                            |
| Snapshot serve times, eviction journal                                                                                                | One stamp per snapshot, dropped with it; journal entries until audited by the web                                                                                                                          | `map-eviction.ts`                                            |
| Map source downloads                                                                                                                  | 2 manifests in a 16 GiB cache                                                                                                                                                                              | `sourceCache`                                                |
| Map installation logs (`install-*`)                                                                                                   | Newest 8 runs per source download, failures included until superseded                                                                                                                                      | `pruneInstallRuns`                                           |
| Preparation diagnostics                                                                                                               | Last failure per fixed category, 32 log tails of 256 KiB                                                                                                                                                   | `presentation-diagnostics.mjs`                               |
| Published map packs                                                                                                                   | 32 GiB and the 4 GiB conversion reserve; older latest-official snapshots evicted least recently served first, never a map's newest or selected snapshot, one served in 24 hours, an approved or manual map | `relieveMapStorage`, asset worker                            |

## Scaling limits

One SQLite database and one data volume keep deployment and backup simple, and make this a single-host design. Several workers can claim jobs on the same host, but each needs memory and expansion headroom. Do not put SQLite on network storage or run web replicas across hosts. Application quotas and 500 ms scratch polling are not hard filesystem quotas, so use host disk quotas as the hard boundary. A larger deployment would replace the store with PostgreSQL and object storage while keeping the replay and provider interfaces.
