# Configuration

cswatch reads its settings from `.env` next to `compose.yaml`. Only `APP_URL` is required; every other setting has a default. [.env.example](../.env.example) lists them all in this order.

After editing `.env`, apply it with `docker compose up -d`. The web service checks the configuration at start and stops with an explanation if a value is invalid.

## Instance policies

These switches can stay unset: administrators then change them in **Administration**, starting from the default below. Setting one in `.env` locks it: Administration shows the switch as **Managed by environment**.

| Setting                      | Default | Meaning                                                                        |
| ---------------------------- | ------- | ------------------------------------------------------------------------------ |
| `PUBLIC_ACCESS`              | `true`  | `false` makes a private instance: everything except sign-in needs an account   |
| `GUEST_UPLOADS_ENABLED`      | `true`  | Visitors without an account may upload demos (public instances only)           |
| `REGISTRATIONS_ENABLED`      | `true`  | Anyone may create an account; otherwise administrators create them             |
| `STEAM_ENABLED`              | `false` | Steam sign-in and linking; match sync also needs `STEAM_API_KEY`               |
| `FACEIT_ENABLED`             | `false` | FACEIT profile linking and match imports; needs `FACEIT_API_KEY`               |
| `EMAIL_DELIVERY_ENABLED`     | `false` | Send verification and password-reset email (needs the [SMTP settings](#email)) |
| `TRANSCRIPTION_ENABLED`      | `false` | Offline captions for recorded voice (needs the [captions](#captions) service)  |
| `AUTO_OFFICIAL_MAPS_ENABLED` | `true`  | Download and prepare official maps from Valve's depots automatically           |
| `MFA_REQUIRED_ROLES`         | `admin` | Roles that must enrol a second factor: `admin`, `admin,member` or `none`       |

## Network and images

| Setting                | Default                                  | Meaning                                                                        |
| ---------------------- | ---------------------------------------- | ------------------------------------------------------------------------------ |
| `APP_URL`              | required                                 | Public HTTPS origin, for example `https://cswatch.example.org`, with no path   |
| `HOST_BIND_IP`         | `0.0.0.0`                                | Address the web port is published on; `127.0.0.1` for a proxy on the same host |
| `HOST_PORT`            | `8000`                                   | Host port of the web service                                                   |
| `TRUSTED_PROXY_IPS`    | empty                                    | Proxy addresses or CIDRs whose `X-Real-IP` / `X-Forwarded-For` are trusted     |
| `ADMIN_ALLOWED_IPS`    | empty (any network)                      | Client addresses or CIDRs allowed to use Administration                        |
| `COOKIE_SECURE`        | `true`                                   | Keep `true` behind HTTPS; `false` only for plain-HTTP local testing            |
| `CSWATCH_IMAGE`        | `ghcr.io/buco7854/cswatch:latest`        | Application image; pin with `:<version>`                                       |
| `CSWATCH_ASSETS_IMAGE` | `ghcr.io/buco7854/cswatch:assets-latest` | Map worker image; pin with `:assets-<version>` from the same release           |

See [reverse proxy](GETTING-STARTED.md#reverse-proxy) and [administrative networks](ACCESS-SETUP.md#administrative-networks).

## Logging

| Setting         | Default | Meaning                                                        |
| --------------- | ------- | -------------------------------------------------------------- |
| `LOG_LEVEL`     | `info`  | `fatal`, `error`, `warn`, `info`, `debug`, `trace` or `silent` |
| `LOG_MAX_SIZE`  | `10m`   | Size of one Docker log file per service                        |
| `LOG_MAX_FILES` | `5`     | Log files kept per service                                     |

## First administrator and keys

| Setting          | Default                          | Meaning                                                                             |
| ---------------- | -------------------------------- | ----------------------------------------------------------------------------------- |
| `ADMIN_USERNAME` | unset                            | With `ADMIN_PASSWORD`, creates the first administrator at start instead of `/setup` |
| `ADMIN_PASSWORD` | unset                            | That administrator's password, at least 12 characters; no default exists            |
| `ADMIN_EMAIL`    | unset                            | Optional address for that administrator, recorded as verified                       |
| `SESSION_DAYS`   | `7`                              | Absolute session lifetime in days (1–365)                                           |
| `ENCRYPTION_KEY` | generated `/data/encryption.key` | 64 hexadecimal characters (`openssl rand -hex 32`) encrypting saved secrets         |

An existing administrator is never renamed or reset from these values. Changing the encryption key later needs a [deliberate command](ACCESS-SETUP.md#encryption-key).

## Email

Verification and password-reset email use authenticated SMTP over implicit TLS. Set all four required values, then turn on email delivery in Administration (or set `EMAIL_DELIVERY_ENABLED=true`). An HTTPS `APP_URL` is required.

| Setting         | Default | Meaning                    |
| --------------- | ------- | -------------------------- |
| `SMTP_HOST`     | unset   | Relay host name or address |
| `SMTP_PORT`     | `465`   | Implicit-TLS port          |
| `SMTP_FROM`     | unset   | Sender address             |
| `SMTP_USERNAME` | unset   | Relay user name            |
| `SMTP_PASSWORD` | unset   | Relay password             |

## Steam

Steam sign-in needs no key. Match history sync needs a Web API key; each member supplies their own game authentication code. More: [Steam and FACEIT](ACCESS-SETUP.md#steam-and-faceit).

| Setting                          | Default | Meaning                                                                        |
| -------------------------------- | ------- | ------------------------------------------------------------------------------ |
| `STEAM_API_KEY`                  | unset   | Steam Web API key for match history sync                                       |
| `STEAM_COORDINATOR_ENABLED`      | `false` | Use a shared Game Coordinator account for server-side replay imports           |
| `STEAM_COORDINATOR_USERNAME`     | unset   | That account's name (required when enabled, with `STEAM_API_KEY`)              |
| `STEAM_COORDINATOR_PASSWORD`     | unset   | That account's password                                                        |
| `STEAM_COORDINATOR_GUARD_SECRET` | unset   | Base64 Steam Guard mobile authenticator shared secret, if the account uses one |
| `STEAM_AUTO_SYNC_MINUTES`        | `120`   | Minimum minutes between automatic history checks per opted-in member (1–1440)  |

## FACEIT

FACEIT is the only provider cswatch downloads demos from, and only with a Downloads API token that FACEIT has approved for your instance.

| Setting                        | Default | Meaning                                                               |
| ------------------------------ | ------- | --------------------------------------------------------------------- |
| `FACEIT_API_KEY`               | unset   | Server-side Data API key for match history                            |
| `FACEIT_DOWNLOAD_TOKEN`        | unset   | Approved Downloads API token, needed for automatic downloads          |
| `FACEIT_RESOURCE_HOSTS`        | empty   | Extra resource hosts FACEIT confirmed for your approval (up to eight) |
| `FACEIT_SIGNED_DOWNLOAD_HOSTS` | empty   | Extra signed-download hosts FACEIT confirmed (up to eight)            |

## Provider rate limits

Requests per rolling minute, concurrent requests, concurrent replay downloads, and the first cooldown after throttling or an outage. The cooldown grows on repeated failures.

| Setting                                 | Default | Range  |
| --------------------------------------- | ------- | ------ |
| `STEAM_REQUESTS_PER_MINUTE`             | `60`    | 1–600  |
| `STEAM_MAX_CONCURRENT`                  | `4`     | 1–32   |
| `STEAM_MAX_DOWNLOADS`                   | `1`     | 1–8    |
| `STEAM_BACKOFF_SECONDS`                 | `60`    | 1–3600 |
| `STEAM_COORDINATOR_REQUESTS_PER_MINUTE` | `6`     | 1–60   |
| `STEAM_COORDINATOR_BACKOFF_SECONDS`     | `120`   | 1–3600 |
| `FACEIT_REQUESTS_PER_MINUTE`            | `90`    | 1–600  |
| `FACEIT_MAX_CONCURRENT`                 | `4`     | 1–32   |
| `FACEIT_MAX_DOWNLOADS`                  | `2`     | 1–8    |
| `FACEIT_BACKOFF_SECONDS`                | `30`    | 1–3600 |

## Uploads, storage and retention

| Setting                 | Default | Meaning                                                       |
| ----------------------- | ------- | ------------------------------------------------------------- |
| `MAX_UPLOAD_MB`         | `512`   | Largest upload                                                |
| `MAX_EXPANDED_MB`       | `2048`  | Largest demo after decompression                              |
| `USER_DEMO_LIMIT`       | `50`    | Demos per member                                              |
| `USER_STORAGE_MB`       | `2048`  | Storage per member                                            |
| `GLOBAL_STORAGE_MB`     | `20480` | Storage for all demos on the instance                         |
| `RETENTION_DAYS`        | `30`    | Days before a demo expires; `0` keeps demos                   |
| `GUEST_RETENTION_HOURS` | `24`    | Hours a guest upload is kept (1–168)                          |
| `GUEST_DEMO_LIMIT`      | `3`     | Demos per guest                                               |
| `GUEST_STORAGE_MB`      | `512`   | Storage per guest; a guest upload is also capped at this size |

Other growing data has its own bounds: [retention](ARCHITECTURE.md#retention).

## Demo parsing

| Setting                  | Default    | Meaning                                                               |
| ------------------------ | ---------- | --------------------------------------------------------------------- |
| `PARSER_TIMEOUT_SECONDS` | `300`      | Time limit for parsing one demo                                       |
| `PARSER_MEMORY_MB`       | `4096`     | Memory limit of the parser process                                    |
| `PARSER_SANDBOX`         | `required` | Landlock/seccomp sandbox; never set `off` on an instance with uploads |
| `PARSER_SANDBOX_BINARY`  | built in   | Absolute path of another sandbox launcher                             |

## Map preparation

| Setting             | Default | Meaning                                                                                                    |
| ------------------- | ------- | ---------------------------------------------------------------------------------------------------------- |
| `OFFICIAL_MAP_POOL` | `true`  | `false` keeps preparing maps for uploaded demos but stops preparing the active-duty pool in the background |

`AUTO_OFFICIAL_MAPS_ENABLED` (an [instance policy](#instance-policies)) turns automatic preparation off entirely; demos then use the 2D map. More: [maps and game assets](MAP-ASSETS.md).

## Captions

Used by the optional `transcription` service ([setup](GETTING-STARTED.md#captions)).

| Setting                           | Default | Meaning                                                        |
| --------------------------------- | ------- | -------------------------------------------------------------- |
| `TRANSCRIPTION_MODEL_DIR`         | unset   | Mounted, read-only directory of the prepared speech model      |
| `TRANSCRIPTION_LANGUAGE`          | `auto`  | `auto`, or a two- or three-letter language code such as `en`   |
| `TRANSCRIPTION_TIMEOUT_SECONDS`   | `600`   | Time limit for one demo's captions (1–3600)                    |
| `TRANSCRIPTION_MAX_AUDIO_SECONDS` | `600`   | Most recorded voice transcribed per demo, in seconds (1–10800) |
