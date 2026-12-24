# Security policy

## Reporting a vulnerability

Report vulnerabilities privately through [GitHub private vulnerability reporting](https://github.com/Buco7854/cswatch/security/advisories/new). Please include the affected version or image tag, the steps to reproduce and the impact you expect. Never put real session cookies, provider tokens, credentials or private demos in a report or a public issue; use test accounts and public demos.

Fixes land on `main` and ship in the next `latest` image and release. Only the latest release is supported.

cswatch has not had an independent security audit or penetration test.

## Security model

cswatch accepts untrusted demo files from the internet, so parsing is isolated from everything else.

**Accounts and sessions.** Argon2id passwords (12–128 characters, no default password); random server-side sessions stored as SHA-256 digests; HttpOnly, SameSite=Lax, `__Host-` Secure cookies on HTTPS; rotation on sign-in and password change. Passkeys, authenticator apps and recovery codes, with second factors required for administrators by default. The first administrator is created with a one-time 256-bit setup code from a private file, or from environment credentials that can never reset an existing account. Details: [account security](docs/ACCOUNT-SECURITY.md).

**Requests.** Exact Host and Origin checks against `APP_URL`, CSRF tokens on unsafe requests, no permissive CORS, a restrictive CSP, frame and MIME-sniffing protection, no-referrer and HSTS on HTTPS. Persistent rate limits on authentication, registration, uploads, notes and provider requests. Forwarding headers are trusted only from `TRUSTED_PROXY_IPS`. Administration can be limited to `ADMIN_ALLOWED_IPS`.

**Data access.** Demos are private to their owner until shared. Notes are always private. Guests get expiring hashed capability cookies with separate CSRF, quotas and limits; guest principals cannot sign in or hold identities. Every replay manifest, chunk, caption, map pack and asset request is authorized on the server, and private instances gate all of them.

**Uploads and parsing.** Uploads are streamed into atomic quota reservations with format signatures and capped decompression. The native parser runs per job under a required Landlock (ABI 3+, Linux 6.2+) and seccomp sandbox: no network, no subprocesses, no access to the database, other demos or the provider environment. Unsupported kernels fail closed. Output is schema- and size-validated before publication. `PARSER_SANDBOX=off` is for trusted local development only and must never process public uploads.

**Containers.** Every service runs as UID 1000 with a read-only root, all capabilities dropped, `no-new-privileges` and memory, CPU and process limits. npm and npx are used only during builds and omitted from published images. The parser and transcription workers have no network. The assets service can reach Valve and pinned tool endpoints only, and holds no application data or secrets; its conversion children have no network and write only to their scratch directory.

**Secrets.** Provider keys, SMTP and Steam credentials stay in the web service environment. Saved Steam game authentication codes and authenticator secrets are encrypted with AES-256-GCM under the instance key; the web service refuses to start if that key does not open every saved secret. Remote downloads use exact host policies, public DNS pinning, no redirects and byte and time bounds; there is no general URL fetch endpoint.

**Captions and audio.** Speech recognition runs offline on the CPU from a read-only, operator-supplied model; recordings never leave the server. Opus packets, sound files and captions are treated as untrusted and bounded. Chat and captions render as plain text.

### Official game files

Map preparation downloads anonymously from Valve's Steam depots with a pinned SteamKit2-based downloader.

- **Verified:** the Steam directory is read from `https://api.steampowered.com`; the CM connection is a WebSocket over TLS; depot manifests come only from CDN servers that require HTTPS; every chunk is checked against its SHA-1 from the manifest and every file against its manifest SHA-1; the installer checks SHA-1 and size again against the listing and binds the map file's SHA-256 into the pack identity.
- **Not verified:** SteamKit does not check the manifest signature and Valve does not publish the key, so manifest authenticity rests on TLS to the CDN host Valve's directory named.
- **Tools:** the Source 2 Viewer CLI and exporter are built from the same checksum-pinned ValveResourceFormat source with pinned SkiaSharp packages. The downloader SDK, source and NuGet packages are downloaded from fixed URLs and checked by SHA-256/SHA-512 before use. The downloader is restored offline from exactly those packages.
- Downloaded game content is only read, by the exporter and encoders inside networkless conversion children and by bounded parsers in the supervisor. Nothing downloaded is executed except the pinned tools.

## Operator responsibilities

- Run behind a maintained HTTPS reverse proxy and keep the web port reachable only from it. Set `TRUSTED_PROXY_IPS` precisely.
- Keep the host kernel, Docker and both cswatch images up to date. Deploy the web and assets images from the same release.
- Enforce host disk quotas and monitoring: application quotas and scratch polling are not hard filesystem limits.
- Back up `cswatch-data` (including `encryption.key` unless you set `ENCRYPTION_KEY`) with the same care as credentials.
- Keep callback query strings, request bodies and cookies out of proxy and APM logs.
- Public instances with open registration may need extra abuse controls; IP limits alone do not stop distributed abuse.

## Known boundaries

- The native parser, speech runtime and image decoders remain substantial attack surfaces; kernel or sandbox bugs are possible.
- The assets supervisor runs bounded image validation outside the conversion sandbox.
- Shared demos expose player names, Steam IDs, positions and any extracted voice, chat and captions. Revoking a share cannot recall copies already downloaded.
- Valve sometimes serves replay files over plain HTTP; those transfers have no transport integrity, though they are still bounded and parsed in the sandbox.
- Recovery trusts the mail relay, the mailbox, the operator handing over reset codes and the reverse proxy.
