# cswatch

**Self-hosted Counter-Strike 2 demo review in the browser.** Upload a demo, or import it from Steam or FACEIT, and watch the match in 3D on the game's own maps, from any player's eyes or from above. It runs on an ordinary CPU-only server behind your own HTTPS reverse proxy.

**Documentation: [buco7854.github.io/cswatch](https://buco7854.github.io/cswatch/)** (built from [docs/](docs/)).

[![CI](https://github.com/Buco7854/cswatch/actions/workflows/ci.yaml/badge.svg?branch=main)](https://github.com/Buco7854/cswatch/actions/workflows/ci.yaml)
[![Docs](https://img.shields.io/badge/docs-buco7854.github.io%2Fcswatch-83e2cd)](https://buco7854.github.io/cswatch/)
[![Latest release](https://img.shields.io/github/v/release/Buco7854/cswatch?sort=semver)](https://github.com/Buco7854/cswatch/releases)
[![Container image](https://img.shields.io/badge/ghcr.io-buco7854%2Fcswatch-2496ED?logo=docker&logoColor=white)](https://github.com/Buco7854/cswatch/pkgs/container/cswatch)
[![License: AGPL-3.0](https://img.shields.io/badge/license-AGPL--3.0-blue)](LICENSE)

- [Features](#features)
- [Quick start](#quick-start)
- [Configuration](#configuration)
- [How maps are prepared](#how-maps-are-prepared)
- [Operations](#operations)
- [Architecture](#architecture)
- [Documentation](#documentation)
- [Contributing](#contributing)
- [Security](#security)
- [License and notices](#license-and-notices)

## Features

- **The real maps in 3D.** Maps are built from Valve's compiled worlds, with the game's meshes, materials, baked lighting, cubemaps, fog and colour grading, drawn by a WebGL2 port of the CS2 shaders. Doors, breakables and smokes follow the recording.
- **Every perspective.** First-person POV with the player's recorded aim, follow camera, free camera, overhead with player arrows through roofs, and a calibrated 2D radar view.
- **Review tools.** Round and event timeline, kill and utility replays, scoreboard, economy, recorded inputs and crosshairs, game sound, recorded voice and chat, and private notes.
- **Offline captions.** Optional speech-to-text for recorded voice, on the CPU; audio never leaves the server.
- **Private by default.** Demos belong to their uploader until shared. Optional guest uploads, closed private instances, passkeys and two-factor sign-in.
- **Steam and FACEIT.** Import Premier, Competitive and Wingman matches from Steam match history or the CS2 replays folder, and FACEIT matches with an approved download token.
- **Any screen.** Desktop, tablet, phone and TV, with keyboard, touch and remote navigation. Desktop GPUs get BC textures, phones ASTC; anything else gets the 2D map.
- **English and French**, light and dark themes.

Details and current limits: [feature status](docs/STATUS.md).

## Quick start

You need Linux with Docker Compose and Landlock ABI 3 or newer (kernel 6.2+), a reverse proxy that terminates HTTPS, about 8 GB of RAM for the web and parser services plus up to 8 GB for the map worker, and a few GB of disk for maps (see [costs](docs/MAP-ASSETS.md#disk-time-and-download-costs)).

```sh
mkdir cswatch && cd cswatch
curl -fsSLO https://raw.githubusercontent.com/Buco7854/cswatch/main/compose.yaml
curl -fsSL -o .env https://raw.githubusercontent.com/Buco7854/cswatch/main/.env.example
# Edit .env: set APP_URL to your public HTTPS origin, e.g. https://cswatch.example.org
docker compose pull
docker compose run --rm worker ./dist/parser-sandbox --check   # confirms the kernel sandbox works
docker compose up -d
```

1. Point your reverse proxy at port 8000 on the Docker host. Keep the original `Host` header, allow request bodies up to `MAX_UPLOAD_MB` (512 MB by default), and set `TRUSTED_PROXY_IPS` to the proxy's address if it forwards client IPs.
2. Open `APP_URL/setup` and enter the one-time code from `docker compose exec web cat /data/setup-token` to create the first administrator. (Or set `ADMIN_USERNAME` and `ADMIN_PASSWORD` in `.env` before the first start. There is no default password.)
3. Upload a demo. Its map starts preparing as soon as the parser has read the demo's header.

More: [install guide](docs/GETTING-STARTED.md), [access setup](docs/ACCESS-SETUP.md).

## Configuration

Only `APP_URL` is required. [`.env.example`](.env.example) lists every setting, grouped by purpose, with its default, and the [configuration reference](docs/CONFIGURATION.md) explains each one. Instance policies (public access, guest uploads, registrations, Steam, FACEIT, email, captions, automatic maps) can stay unset and be changed by administrators in the app; setting one in `.env` locks it.

| Topic                                 | Guide                                                                           |
| ------------------------------------- | ------------------------------------------------------------------------------- |
| First administrator, guests, privacy  | [Access setup](docs/ACCESS-SETUP.md)                                            |
| Steam and FACEIT                      | [Providers](docs/ACCESS-SETUP.md#steam-and-faceit)                              |
| Email verification and password reset | [Email](docs/ACCESS-SETUP.md#email-delivery-verification-and-password-reset)    |
| Maps                                  | [Maps and game assets](docs/MAP-ASSETS.md)                                      |
| Captions                              | [Speech model](tools/transcription/README.md), then the `transcription` profile |

**Captions.** Prepare the model once, mount it read-only into the `transcription` service (for example with a `compose.override.yaml` volume `/srv/cswatch-models/whisper-tiny:/models/whisper-tiny:ro`), set `TRANSCRIPTION_MODEL_DIR=/models/whisper-tiny` and start it with `docker compose --profile transcription up -d`.

## How maps are prepared

A demo records the match, not the level. The `assets` service rebuilds levels from Valve's own files, automatically and by default:

1. As soon as the parser reads a demo's header, the service queues that map. When idle, it also prepares the game's current active-duty maps.
2. It downloads only that map's files from Valve's public Steam depots, anonymously over HTTPS (no game install, no Steam account), verified against the depot manifest.
3. Networkless, resource-limited child processes export the compiled world with a pinned exporter built on ValveResourceFormat, keep Valve's texture blocks for desktops, encode an ASTC tier for phones, and render a radar if the game lacks one.
4. The pack is validated, every file hash-bound, published atomically and served only to viewers of demos on that map.

**Costs.** On a 3-CPU test host a map takes 2–6 minutes including the download; the viewer shows each phase while it waits. On a prepared map the 3D view opens about 16 seconds after a 200 Mbit/s upload. The seven active-duty maps take about 20 minutes of worker time, 1.9 GiB of packs and 3–3.5 GiB of download cache. Baked lighting keeps its full shipped resolution, so desktop downloads range from about 70 to 390 MB per map. The worker refuses a job that would leave less than 4 GiB free.

**Turning it off.** `AUTO_OFFICIAL_MAPS_ENABLED=false` (or the switch in Administration) stops automatic preparation; `OFFICIAL_MAP_POOL=false` stops only the background active-duty maps. Without a pack, the viewer uses the 2D map. Custom and Workshop maps are not prepared.

**Nothing is redistributed.** Neither this repository nor its images contain maps, models, sounds or artwork. Your instance downloads them from Valve at runtime, for your own use. More: [maps and game assets](docs/MAP-ASSETS.md).

## Operations

**Update.** `docker compose pull && docker compose up -d`. To pin a release, set `CSWATCH_IMAGE=ghcr.io/buco7854/cswatch:<version>` and `CSWATCH_ASSETS_IMAGE=ghcr.io/buco7854/cswatch:assets-<version>`; always deploy both from the same release. Administration shows the running revision.

**Back up.** Stop the services and back up the `cswatch-data` volume (SQLite, demos, replays and `encryption.key`) and the `cswatch-map-assets`, `cswatch-map-jobs` and `cswatch-map-catalog` volumes. `cswatch-map-cache` can be rebuilt.

**Recover an account** from the host:

```sh
docker compose exec web node dist/cli.js list-admins
docker compose exec web node dist/cli.js reset-password USERNAME
docker compose exec web node dist/cli.js reset-factors USERNAME
```

**Storage and retention.** By default demos up to 512 MB (2 GB decompressed), 2 GB per user and 20 GB overall, expiring after 30 days (`RETENTION_DAYS=0` keeps them). Logs rotate at 50 MB per service. Everything else that grows has a bound: [retention](docs/ARCHITECTURE.md#retention).

**Data compatibility.** Databases from v0.1.0 (schema 11) onward upgrade automatically. Before an upgrade, cswatch logs the path to a private SQLite backup and keeps the latest three. Newer databases and pre-release schemas are refused. The parser worker rebuilds older replays from the stored demo, preserving library entries and notes. See [updates and backups](docs/GETTING-STARTED.md#update).

## Architecture

```mermaid
flowchart LR
  browser[Browser<br/>React + WebGL2] -->|HTTPS| proxy[Your reverse proxy]
  proxy --> web[web<br/>Fastify API + app]
  web --- data[(cswatch-data<br/>SQLite, demos, replays)]
  worker[worker<br/>sandboxed parser, no network] --- data
  transcription[transcription<br/>optional captions, no network] --- data
  web -->|map jobs| assets[assets<br/>map preparation]
  steam[(Valve Steam depots)] -->|official files| assets
  assets --> packs[(map packs)]
  packs -->|demo-authorized| web
```

The web service handles accounts, uploads and streaming. The parser worker turns demos into bounded replay chunks inside a Landlock/seccomp sandbox with no network and no access to other users' data. The assets service is the only component with outbound network access, limited to Valve's depots and pinned tool downloads; its conversion children have none. All rendering happens in the browser. More: [architecture](docs/ARCHITECTURE.md).

## Documentation

The [documentation site](https://buco7854.github.io/cswatch/) renders these pages.

| For users and operators                          | For developers                                                                                                                |
| ------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------- |
| [Install](docs/GETTING-STARTED.md)               | [Contributing](CONTRIBUTING.md)                                                                                               |
| [Configuration](docs/CONFIGURATION.md)           | [Architecture](docs/ARCHITECTURE.md)                                                                                          |
| [Library and imports](docs/LIBRARY.md)           | [Replay metadata](docs/REPLAY-METADATA.md)                                                                                    |
| [Watching a demo](docs/WATCHING.md)              | [Viewer and renderer](docs/VIEWER.md)                                                                                         |
| [Notes and sharing](docs/NOTES-AND-SHARING.md)   | [Interface and access contract](docs/UX.md)                                                                                   |
| [Your account](docs/ACCOUNT.md)                  | [Account security](docs/ACCOUNT-SECURITY.md)                                                                                  |
| [Administration](docs/ADMINISTRATION.md)         | [Asset tools](tools/assets/README.md) · [exporter](tools/cs2export/README.md) · [speech model](tools/transcription/README.md) |
| [Access and account setup](docs/ACCESS-SETUP.md) |                                                                                                                               |
| [Maps and game assets](docs/MAP-ASSETS.md)       |                                                                                                                               |
| [Feature status and limits](docs/STATUS.md)      |                                                                                                                               |
| [Security policy](SECURITY.md)                   |                                                                                                                               |

## Contributing

Bug reports and pull requests are welcome. [CONTRIBUTING.md](CONTRIBUTING.md) covers the Node 26 setup, the test suites, the checks that run only in CI and the commit style.

```sh
npm ci && npm ci --prefix backend && npm ci --prefix frontend && npm ci --prefix tools/assets
npm run build && node scripts/fetch-test-demo.mjs && npm test
```

## Security

Every service runs as a non-root user on a read-only filesystem with dropped capabilities and resource limits. Uploads are parsed in a required kernel sandbox that fails closed. Requests are checked against `APP_URL` (Host, Origin, CSRF), and provider and encryption keys stay server-side. Report vulnerabilities privately: see [SECURITY.md](SECURITY.md).

## License and notices

cswatch is free software under the [GNU Affero General Public License v3.0](LICENSE). If you run a modified version for others, the AGPL requires you to offer them its source.

It builds on these projects, under their own licenses:

| Project                                                                                                                          | Use                                                    | License                                                                                                                       |
| -------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------- |
| [ValveResourceFormat](https://github.com/ValveResourceFormat/ValveResourceFormat) 21.1                                           | Map exporter, Source 2 Viewer CLI, ported shader logic | MIT ([notice](tools/cs2export/THIRD_PARTY_NOTICES.txt), [browser notice](frontend/public/licenses/valve-resource-format.txt)) |
| [Convection Texture Tools](https://github.com/elasota/ConvectionKernels)                                                         | BC texture encoding in the asset image                 | MIT                                                                                                                           |
| [Arm astc-encoder](https://github.com/ARM-software/astc-encoder) 5.7.1                                                           | ASTC phone tier                                        | Apache-2.0                                                                                                                    |
| [.NET SDK](https://github.com/dotnet/sdk)                                                                                        | Exporter runtime and downloader build                  | MIT                                                                                                                           |
| [SteamKit2](https://github.com/SteamRE/SteamKit) via [SteamFileDownloader](https://github.com/SteamTracking/SteamFileDownloader) | Anonymous depot downloads, pinned and built at runtime | LGPL-2.1 (SteamKit2)                                                                                                          |
| [meshoptimizer](https://github.com/zeux/meshoptimizer), [three.js](https://github.com/mrdoob/three.js)                           | Geometry packing and browser rendering                 | MIT                                                                                                                           |
| [csgo-sharecode](frontend/public/licenses/csgo-sharecode.txt)                                                                    | Recorded crosshair decoding                            | MIT                                                                                                                           |
| [Barlow Condensed](frontend/public/licenses/barlow-condensed.txt), [IBM Plex Sans](frontend/public/licenses/ibm-plex-sans.txt)   | Fonts                                                  | OFL-1.1                                                                                                                       |
| Simple Icons ([notice](frontend/public/licenses/provider-brands.txt))                                                            | Steam and FACEIT glyphs                                | CC0-1.0                                                                                                                       |
| [Whisper tiny](https://huggingface.co/Xenova/whisper-tiny) (optional, prepared by the operator)                                  | Offline captions                                       | Apache-2.0                                                                                                                    |

Exact versions are pinned in the lockfiles, the [Dockerfile](Dockerfile) and [tools/assets/toolchain-pins.mjs](tools/assets/toolchain-pins.mjs).

### Disclaimer

cswatch is an independent project. It is not affiliated with, endorsed by or sponsored by Valve Corporation, Steam or FACEIT. Counter-Strike, Counter-Strike 2, Steam and Valve are trademarks or registered trademarks of Valve Corporation; FACEIT is a trademark of its owner. No game files are included in this repository or its container images: maps, models, sounds and artwork are downloaded from Valve's servers at runtime by each operator's own instance and are never redistributed by this project. Documentation screenshots are captures of the running app.
