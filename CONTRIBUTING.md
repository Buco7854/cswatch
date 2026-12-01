# Contributing to cswatch

Thanks for helping. This guide covers the development setup, the tests and what a change needs before review. Start with [architecture](docs/ARCHITECTURE.md), and read the doc for the area you change:

| Area                         | Read                                                                                                                     |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| Accounts, uploads, providers | [Access setup](docs/ACCESS-SETUP.md), [account security](docs/ACCOUNT-SECURITY.md), [SECURITY.md](SECURITY.md)           |
| Parser, replay, audio        | [Replay contract](docs/ARCHITECTURE.md#replay-contract), [replay metadata](docs/REPLAY-METADATA.md)                      |
| Viewer and rendering         | [Viewer](docs/VIEWER.md), [interface contract](docs/UX.md)                                                               |
| Maps and the asset worker    | [Maps and game assets](docs/MAP-ASSETS.md), [asset tools](tools/assets/README.md), [exporter](tools/cs2export/README.md) |

Report security issues privately as described in [SECURITY.md](SECURITY.md), not in public issues.

## Ground rules

- **No game files in Git or images.** Extracted or downloaded game files (maps, models, textures, sounds, artwork) and recordings stay out of the repository, test fixtures and container images. Tests use original synthetic content and the checksum-pinned public fixture. Screenshots of the running viewer in `docs/images` are allowed; they must not show private data.
- **No secrets.** Credentials stay server-side and out of logs, fixtures, screenshots and commits.
- **Evidence, not guesses.** Replay features show what the demo records. Missing values stay unknown. Player Steam IDs are strings.
- **Isolation stays required.** The parser and speech workers stay networkless under Landlock and seccomp. Asset conversion stays separate from application data, and network access uses fixed, pinned endpoints.
- **Every surface in both languages and both themes.** English and French, light and dark, on desktop, tablet, phone and TV, with keyboard, touch and reduced motion.
- **No compatibility layers.** An incompatible replay or database change bumps its version; old data is refused, not migrated.

## Development setup

Requirements: Linux, Node 26 and npm, a C compiler (for the parser sandbox launcher) and a kernel with Landlock ABI 3 or newer (Linux 6.2+). The map exporter also needs the .NET 11 SDK ([exporter build](tools/cs2export/README.md#build-inputs)). Docker is needed only to build and test the images.

```sh
npm ci && npm ci --prefix backend && npm ci --prefix frontend && npm ci --prefix tools/assets
npm ci --prefix tools/transcription        # only for caption work
npm run build
```

Run a local instance (data goes to `var/` by default):

```sh
cd backend
APP_URL=http://localhost:8000 COOKIE_SECURE=false npm start    # web service
APP_URL=http://localhost:8000 COOKIE_SECURE=false npm run worker  # parser worker, second terminal
```

`npm run dev:web` and `npm run dev:ui` start the backend with reload and the Vite dev server.

## Tests

```sh
node scripts/fetch-test-demo.mjs        # checksum-pinned public Mirage demo into var/fixture
npm test                                # backend: security, accounts, parsing, replay
npm run test:assets                     # asset worker, preparation, publication
npm run test:graphics                   # capture and reference checks
npm run format:check
npm run check:locales                   # after any message change
```

Browser journeys run against an isolated server on port 4174 (`E2E_BASE_URL` changes it). Install Chromium first with `npx --prefix frontend playwright install chromium`.

```sh
npm run test:e2e                                          # public instance
E2E_PRIVATE=1 E2E_REGISTRATIONS=false npm run test:e2e    # private, registrations closed
E2E_PRIVATE=1 E2E_REGISTRATIONS=true npm run test:e2e     # private, registrations open
E2E_SETUP=1 npm --prefix frontend run test:e2e -- tests/setup.spec.ts
npm run test:e2e:email                                    # signup and recovery via a loopback SMTP relay
```

Offline speech tests need a prepared model:

```sh
node tools/transcription/prepare-model.mjs --out var/transcription-models/whisper-tiny
CSWATCH_TRANSCRIPTION_TEST_MODEL="$PWD/var/transcription-models/whisper-tiny" npm test
```

Tests that need the fixture, the speech model or Docker Compose skip explicitly when it is missing. A skip is not a pass: say which suites skipped when you report results. Exporter tests are described in [tools/cs2export](tools/cs2export/README.md).

### Checks that run only in CI

[CI](.github/workflows/ci.yaml) also runs checks that need Docker:

- `docker compose --env-file .env.example --profile transcription --profile maintenance config --quiet`
- production `npm audit` for every package
- building both images, checking their revision label and health endpoint (`scripts/verify-image-build.mjs`)
- sandboxed parsing and caption smoke tests inside the hardened runtime image (`scripts/runtime-smoke.mjs`)
- confinement, queue and atomic publication inside the assets image (`scripts/asset-runtime-smoke.mjs`)
- a cold bootstrap of the pinned asset toolchain (`scripts/asset-bootstrap-smoke.mjs`)

When you change the Dockerfile's copied files or a tool's arguments, update the expectations in those smoke scripts in the same commit. Pushes and pull requests that touch only documentation skip the workflow.

## Verifying a change

- **UI.** Inspect the production build (`npm run build`) at desktop, tablet and phone sizes in both themes and both languages. Check touch targets, keyboard focus, overlays, and the loading, missing, error and access-denied states. Use isolated test accounts and data.
- **Rendering.** Check the actual WebGL output after layout changes; a model-ready flag or a CSS size does not prove anything was drawn. Software rendering (SwiftShader) is valid for correctness and counts, not frame rate.
- **Data and trust boundaries.** Test the contract and the boundary, not just the happy path. Fix the cause of a failing assertion or deadline; never loosen it to get green.
- **Measurements.** When you report a timing, size or frame rate, state the fixture, renderer, device and conditions.
- Run heavy jobs (native parsing, inference, map exports, software-rendered browser suites) one at a time on small machines.

## Documentation site

The [documentation site](https://buco7854.github.io/cswatch/) is a Docusaurus project in `website/` that renders `docs/*.md`, `CONTRIBUTING.md` and `SECURITY.md`. Edit those files, not copies: `website/scripts/sync-docs.mjs` copies them into a gitignored folder and turns links to other repository files into GitHub links. Add a new page to `website/sidebars.js`.

```sh
npm ci --prefix website
npm run --prefix website start     # http://localhost:3090/cswatch/, follows edits in docs/
npm run --prefix website build     # fails on broken links and anchors, as CI does
```

Screenshots in `docs/images` come from the production build: the viewer plays the checksum-pinned public Mirage fixture on the official map, and library, provider and administration pages use synthetic accounts and rows. Regenerate them with `npm run build && node website/scripts/capture.mjs --install <dir>`, where `<dir>` holds a prepared instance's `maps/`, `jobs/` and `catalog.json` with Mirage and the presentation banks ready (Chromium from `npx --prefix frontend playwright install chromium`; `--only name,…` limits the set). The install is only read. Keep the images in WebP and the set small. Pushes to `main` that touch the docs deploy the site to GitHub Pages.

## Commits and pull requests

- One focused change per commit. Write the subject in the imperative, in sentence case, without a type prefix or trailing period, saying what changes for the user or the code (for example "Evict older map snapshots only under storage pressure"). Use the body for the why.
- Add or update tests with the change, and update the docs it affects ([status](docs/STATUS.md) when a capability or limitation changes).
- Keep action pins as full commit SHAs. Dependabot groups npm, Docker and Actions updates monthly.
- By contributing you agree that your contribution is licensed under the [AGPL-3.0](LICENSE).

## Releases

Pushes to `main` publish `ghcr.io/buco7854/cswatch:latest` and `:assets-latest` after every check passes. Tagging a verified commit `vMAJOR.MINOR.PATCH` publishes `:MAJOR.MINOR.PATCH` and `:assets-MAJOR.MINOR.PATCH`. Every build also gets immutable `sha-<commit>-<run>` tags, and the image labels carry the source revision shown in Administration.
