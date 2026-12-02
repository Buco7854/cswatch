# Feature status and known limitations

What works today, and where cswatch stops short of the game. For setup see the [README](../README.md); for design see [architecture](ARCHITECTURE.md).

## Replay and review

- **3D maps.** All 22 playable official maps prepare on the reference host with a desktop (BC) and phone (ASTC) texture tier, including the community-addon maps (de_debris, de_eldorado, de_poseidon) and rush_001. Doors, breakables and recorded visibility follow the demo. Devices with neither texture format, and maps without a pack, use the calibrated 2D map.
- **Cameras.** First-person POV with the recorded aim and FOV (73.74° default), follow camera with collision, free camera, overhead with player arrows through roofs, and 2D. Finished demos open in a living player's POV at the first live round.
- **Players.** Valve's player models with per-weapon carry, fire, reload and draw, two-hand grips, locomotion blended by recorded velocity, airborne, ladder, flinch and death clips and ragdolls. Recorded official agents are prepared on demand. POV hides the watched player’s world model through death and respawn and switches overhead when a newly selected player has no pawn.
- **Weapons and effects.** Recorded shot rays (eye plus recoil) drive tracers, impacts, decals, blood and impact sounds. Fire, HE and flashbang particles, spent brass, silencers and the CS2 smoke volume shader with HE clearing.
- **Sound.** Recorded shots, steps, hits, grenades, objectives and round announcements from the game's sound bank, with CS2's mix, distance curves, HRTF and occlusion.
- **Review.** Round and event timeline, kill and utility lists with killer/victim and throw/landing replays, recorded scoreboard and match clock, economy, recorded inputs, bomb objectives, recorded crosshairs, voice, chat and optional offline captions.
- **Asset readiness.** The viewer reports missing shared assets during review. The worker prepares official landing screenshots first, then requested maps, team models, sounds and first-person weapon rigs. Administration lists all seven shared categories, including sound and effects.
- **Upgrades.** Database migrations from v0.1.0 are automatic, with a private backup before schema changes. The parser rebuilds older versioned replays from retained uploads and imports.
- **Devices.** Desktop, tablet, phone and TV layouts with keyboard, touch and remote navigation, English and French, light and dark themes, reduced motion.

## Accounts and sources

- Editable display names and sign-in usernames, local accounts, Steam sign-in, passkeys, authenticator apps and recovery codes. Second factors are required for administrators by default.
- Administrator-created accounts with one-time setup links, administrator-managed email verification and optional verification and password-reset links over SMTP.
- Public instances with private temporary guest uploads and a random prepared map image on entry, or closed private instances.
- Private-by-default demos shared by link; members find shared demos they opened under **Shared with me**.
- Steam match history sync, import from the member's CS2 replays folder, the desktop CS2 download handoff and optional server-side imports through a shared Game Coordinator account.
- FACEIT match history and imports with an approved Downloads API token.

## Known limitations

- **Not the game engine.** Playback is reconstructed from sampled recorded state (16 Hz positions, per-tick aim where recorded), not by executing Source 2. Values the demo does not record stay unknown.
- **Map version.** Demo headers do not identify the exact map build. Unless an operator approves a historical source, the viewer uses the current official map and says so.
- **Custom and Workshop maps** are not prepared.
- **Download size.** Baked lighting is kept at full resolution, so most maps exceed 100 MB on desktop and 70 MB on phones (up to about 390 MB).
- **Rendering gaps.** World clutter, dynamic local lights, vertex animation and wind are not drawn; part of rush_001's radar area has no drawable floor. Rope-style tracers (SMGs, machine guns, AUG, SG 553) are approximated and the taser wire is not drawn. Smoke density is calibrated by eye, not measured against the game.
- **Animation.** Valve's full animation graphs are not run. 90°/180° turn loops and exit wounds are not shown. Feet slip on backward walking and slopes.
- **Crosshair.** The default crosshair is cswatch's choice; CS2's own default lives in the client binary, outside the depot.
- **Performance evidence.** Frame-rate measurements so far come from software rendering. Desktop GPU, phone and TV performance has not been benchmarked.
- **Providers.** Steam and FACEIT integrations are covered by tests with mocked upstreams; live credentialed checks are still pending. FACEIT downloads need partner approval.
- **Captions** are model estimates from a small offline Whisper model, not verified transcripts.
- **Scale.** One host, one SQLite database. See [scaling limits](ARCHITECTURE.md#scaling-limits).
- **Security review.** cswatch has not had an independent audit. See [SECURITY.md](../SECURITY.md).
