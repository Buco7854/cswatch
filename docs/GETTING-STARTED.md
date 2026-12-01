# Install

Run cswatch with Docker Compose behind your own HTTPS reverse proxy, create the first administrator and watch a demo. Every setting is described in [configuration](CONFIGURATION.md).

## Requirements

- **Linux with Docker Engine and Compose v2.** The parser sandbox needs Landlock ABI 3 or newer (kernel 6.2+). It fails closed: no sandbox, no parsing.
- **CPU only.** No GPU is needed on the server; browsers do all rendering.
- **Memory.** About 8 GB for the web and parser services, plus up to 8 GB while the map worker prepares a map (Compose limits: `web` 1.5 GB, `worker` 5 GB, `assets` 8 GB, optional `transcription` 4 GB).
- **Disk.** Demos (20 GB overall by default) plus a few GB for maps: the seven active-duty maps take about 1.9 GiB of packs and 3–3.5 GiB of download cache. The map worker refuses a job that would leave less than 4 GiB free. See [costs](MAP-ASSETS.md#disk-time-and-download-costs).
- **A domain and an HTTPS reverse proxy.** Sessions use secure cookies, and every request is checked against `APP_URL`.
- **Outbound HTTPS** from the `assets` service to Valve's Steam depots. No Steam account or game install is needed.

## Install with Docker Compose

```sh
mkdir cswatch && cd cswatch
curl -fsSLO https://raw.githubusercontent.com/Buco7854/cswatch/main/compose.yaml
curl -fsSL -o .env https://raw.githubusercontent.com/Buco7854/cswatch/main/.env.example
```

Edit `.env` and set `APP_URL` to the public HTTPS origin, for example `APP_URL=https://cswatch.example.org`. Nothing else is required. If the proxy runs on the same host, also set `HOST_BIND_IP=127.0.0.1` so port 8000 is not reachable from outside.

```sh
docker compose pull
docker compose run --rm worker ./dist/parser-sandbox --check   # confirms the kernel sandbox works
docker compose up -d
```

This starts three services: `web` (the app and API on port 8000), `worker` (the networkless demo parser) and `assets` (prepares official maps). The optional `transcription` service adds [captions](#captions). Data lives in named volumes; see [backups](#back-up).

## Reverse proxy

The proxy terminates HTTPS and forwards to port 8000 on the Docker host. It must:

- keep the original `Host` header: requests whose host differs from `APP_URL` are refused;
- accept request bodies up to `MAX_UPLOAD_MB` (512 MB by default) and give slow uploads time to finish;
- overwrite, not append to, client-supplied `X-Real-IP` and `X-Forwarded-For` headers.

Then set `TRUSTED_PROXY_IPS` to the address the `web` container sees the proxy connect from, so client addresses are used for rate limits, sign-in records and `ADMIN_ALLOWED_IPS`. For a proxy on the same host this is usually the Compose network gateway (for example `172.18.0.1`), not `127.0.0.1`. [Administrative networks](ACCESS-SETUP.md#administrative-networks) explains how to check it.

### Caddy

Caddy obtains certificates automatically, keeps the `Host` header and sets `X-Forwarded-For`.

```text
cswatch.example.org {
	request_body {
		max_size 520MB
	}
	reverse_proxy 127.0.0.1:8000
}
```

### nginx

```nginx
server {
    listen 443 ssl;
    http2 on;
    server_name cswatch.example.org;
    ssl_certificate     /etc/letsencrypt/live/cswatch.example.org/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/cswatch.example.org/privkey.pem;

    client_max_body_size 520m;

    location / {
        proxy_pass http://127.0.0.1:8000;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $remote_addr;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_request_buffering off;
        proxy_read_timeout 300s;
        proxy_send_timeout 300s;
    }
}
```

Keep request bodies, cookies and callback query strings out of proxy logs.

## First administrator

Open `APP_URL/setup`. It asks for a one-time code that only the operator can read:

```sh
docker compose exec web cat /data/setup-token
```

Enter it with a username, an email address and a password of at least 12 characters.

![The first-run setup page asking for the setup code, username, email address and password](images/setup.webp)
Administrators must enrol a second factor (a passkey or an authenticator app) by default; `MFA_REQUIRED_ROLES` changes that. Until an administrator exists, the instance serves nothing but the setup page.

For unattended installs, set `ADMIN_USERNAME` and `ADMIN_PASSWORD` (and optionally `ADMIN_EMAIL`) in `.env` before the first start instead. There is no default password. More: [first administrator](ACCESS-SETUP.md#first-administrator).

## First upload

1. Sign in, open **Demo library** and choose **Add a demo**, then choose or drop a `.dem` or `.dem.zst` file.
2. When the file has been sent, the viewer opens and shows the processing state while the worker parses the demo in the sandbox. The library's **Status** column shows it too.
3. As soon as the parser has read the header, the `assets` service starts preparing that map. The first time, this takes 2–6 minutes on a small server; the viewer shows each phase while it waits, and **Open timeline** starts reviewing on the 2D map meanwhile.
4. The demo opens paused, in a living player's first-person view at the first live round.

![The Add a demo dialog in the library](images/library-upload.webp)

The [user guide](LIBRARY.md) covers the library, Steam and FACEIT imports and the viewer.

## Captions

Optional offline speech-to-text for recorded voice runs on the CPU in its own networkless service. Prepare the model once ([speech model](../tools/transcription/README.md)), mount it read-only with a `compose.override.yaml`, then enable it:

```yaml
services:
  transcription:
    volumes:
      - /srv/cswatch-models/whisper-tiny:/models/whisper-tiny:ro
```

```sh
# .env: TRANSCRIPTION_MODEL_DIR=/models/whisper-tiny
docker compose --profile transcription up -d
```

Then turn captions on in **Administration**, or lock them with `TRANSCRIPTION_ENABLED=true`.

## Update

```sh
docker compose pull && docker compose up -d
```

To pin a release, set `CSWATCH_IMAGE=ghcr.io/buco7854/cswatch:<version>` and `CSWATCH_ASSETS_IMAGE=ghcr.io/buco7854/cswatch:assets-<version>`, always from the same release. **Administration** shows the running revision.

Starting with v0.1.0 (database schema 11), cswatch runs pending migrations automatically at startup. Update the web and workers together. Allow space in the data volume for a copy of the database. The process performing the upgrade logs its backup path, `replay.db.before-v<version>-<timestamp>-<uuid>`. It keeps the three most recent backups with mode 0600. A failed migration rolls back and startup stops. A downgrade or a pre-release database also stops startup.

The migration backup contains SQLite data only. Keep a full volume backup for recovery of demos and encryption keys. After a replay format change, the parser worker rebuilds older replays from their stored inputs. Maps, presentation banks and caches follow their own preparation and eviction policies.

## Back up

Stop the services, then back up these volumes:

| Volume                | Contents                                          | Back up |
| --------------------- | ------------------------------------------------- | ------- |
| `cswatch-data`        | SQLite database, demos, replays, `encryption.key` | Yes     |
| `cswatch-map-assets`  | Prepared map packs                                | Yes     |
| `cswatch-map-jobs`    | Map job queue and state                           | Yes     |
| `cswatch-map-catalog` | Installed map catalog                             | Yes     |
| `cswatch-map-cache`   | Downloaded source files, rebuilt on demand        | No      |

Without `encryption.key` (or your own `ENCRYPTION_KEY`), saved secrets such as authenticator seeds cannot be read. Keep it with the backup, but separate from the database copies you share.

## Recover access

From the host:

```sh
docker compose exec web node dist/cli.js list-admins
docker compose exec web node dist/cli.js reset-password USERNAME
docker compose exec web node dist/cli.js reset-factors USERNAME
```

More: [account sign-in and recovery](ACCESS-SETUP.md#account-sign-in-and-recovery).
