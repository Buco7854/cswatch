# Interface and access contract

Routes, access rules and interface conventions for the app and the viewer. Code notes live in [viewer](VIEWER.md).

## Route families

| Route                                                   | Logged-out visitor                                                    | Signed-in member                                 | Private-instance visitor |
| ------------------------------------------------------- | --------------------------------------------------------------------- | ------------------------------------------------ | ------------------------ |
| `/`                                                     | One compact upload entry, subject to guest policy                     | Redirect to `/library`                           | Branded sign-in entry    |
| `/setup`                                                | Operator-code enrollment only while no admin exists                   | Redirect after initialization                    | Same initialization gate |
| `/watch/:id`                                            | Own temporary guest capability or explicit shared link, otherwise 404 | Own or explicitly shared demo                    | Sign-in gate             |
| `/watch/sample`                                         | Labeled internal practice fixture, no public CTA                      | Same, separate from history                      | Sign-in gate             |
| `/library`                                              | Account gate with safe return intent                                  | Own and shared demos, eligible provider tabs     | Sign-in gate             |
| `/account`, `/account/sessions`, `/account/connections` | Sign-in with return intent                                            | Own sign-in methods, sessions and linked sources | Sign-in gate             |
| `/admin`                                                | Sign-in then enforce role                                             | Authorized admin on an allowed network           | Sign-in then role check  |

Private mode must protect APIs and game assets independently of SPA navigation. It may serve the generic frontend shell for routes so users receive a useful gate; it must not fetch or show gated content before authentication. Public registration is independent: private + registrations enabled permits account creation; private + registrations disabled offers sign-in and operator contact guidance only.

## Navigation

Public shell: wordmark, shared custom language dropdown, theme, Sign in, one upload action and GitHub. No marketing navigation, brand subtitle, sample CTA or community catalogue. The smaller headline introduces the actual task.

Member shell: brand and personal demo library. Account, Connections and Administration belong in the user menu. `/account/connections` is canonical. Mobile navigation is a bounded named sheet. The viewer has its own whole-tab shell and an accurate home/library back destination. Signed-in root always redirects to the library.

An uninitialized instance redirects to `/setup` before account or upload entry. Enrollment requires the operator-only setup code from the private volume. Environment credentials can provision the first admin, never reset one. A successful enrollment followed by a failed configuration refresh offers Continue without repeating account creation.

## Intent-preserving authentication

An account-required action records a **safe local return path** and, where relevant, an action intent (upload/import/notes). Authentication success returns to the intended route and exposes that action. Steam callback returns through a local completion route/state, not a user-controlled external URL. Never lose a selected file silently: explain if a file must be selected again after an external redirect. Keep registration-disabled and provider-disabled states consistent at entry and submit time.

Public registration shows the assigned sign-in username before continuing. Members can add a passkey or an authenticator app and save single-use recovery codes. When a role requires a factor, setup and sign-in lead directly to enrollment. A pending challenge exposes only the available ways to finish sign-in and the sign-out action. Account security changes ask for current proof when needed. Administration shows accounts, audit records and instance policy to eligible administrators.

## First-use member journey

Library opens with a real empty state and an obvious import action. Upload accepts drag/drop and file selection, states size/formats, and explains privacy. Submission goes to the queued/processing object with a return-to-library option. Ready demos open in the viewer. Failed demos show a useful explanation and deletion/retry path. Sample content lives in a separate practice entry, never as fabricated personal history.

## Guest viewer journey

When policy allows, a logged-out visitor uploads their own file directly from home. The temporary owner receives an expiring HttpOnly browser capability and separate CSRF. The queued object opens immediately, with a reminder to keep its URL in the same browser. Retention and quota limits are explicit. There is no public catalogue. A URL without that capability cannot read a private guest demo. Signing in never silently transfers temporary ownership.

Explicit shared demos remain readable under public/private instance policy. Personal notes require an account and never expose another user's notes. Sharing, renaming and account management remain account-owner actions. Original download URLs are never exposed.

## Viewer hierarchy

When the interface is visible: play/pause, scrub time, speed, round selection, camera/player selection, current context and fullscreen. Secondary: next round, skip dead time, event jumps, notes. Advanced options use Visuals, Crosshair, Playback, Camera and Performance categories. They cover x-ray shapes, radar, feed, trails, grenade paths/effects, recorded overlays, hide/skip/moment preferences, full custom crosshair geometry, vertical 3D field of view and rendering quality. Open these in a named, keyboard-safe surface rather than showing an undifferentiated wall of toggles.

Mobile: prioritize match/camera/playback, then a compact player/round/event region. TV: readable labels, focus-visible actions and directional navigation; do not depend on hover or tiny pointer targets. Low-power/2D remains a real selectable mode.

The Play group stays centered. Wide views show both five- and fifteen-second jumps, adjacent round jumps, the speed row and direct camera choices. Compact views keep Play, a speed menu, Players and Replay tools within reach. Replay tools includes extra jumps and Timeline options, where a round can be selected directly. The timeline labels round segments on the seek axis, colours recorded winners and emphasizes the current round. The match/current-round range stays in the transport row. Primary controls use 44 px targets. Menus support keyboard selection, typeahead, Escape and viewport-aware scrolling. A chunk failure retains the timeline and exposes Retry.

## Policy-aware calls to action

- Public + guest uploads enabled: upload without an account, private temporary ownership and clear expiry.
- Public + guest uploads disabled: sign-in upload action. Registrations policy independently controls account creation.
- Public + registrations off: existing members can sign in, and enabled guest uploads remain available without creating members. New social accounts remain blocked.
- Private: branded sign-in entry, with account creation only when registrations policy permits. Anonymous demo/assets remain gated and guest uploads are ineffective.
- Provider disabled/missing approval: explain at connection setup or beside the affected library action. Never promise automatic Steam demo access or unapproved FACEIT downloads. The explanation is one short sentence for everyone, such as “FACEIT downloads aren’t set up on this instance.” Administrators also get a small _Setup instructions_ or _Open Administration_ link, never server variables or restart steps inline.

## Localization and themes

English/French apply to public content, app navigation, viewer options/status/errors, authentication, admin and accessibility names. Locale controls date/number formatting and plural forms. User-entered names, actual map/weapon identifiers and protocol codes are not translated. Language and theme persist locally. All four EN/FR × light/dark variants must preserve hierarchy and reflow.

## Full-tab viewer and quieter workspace

Viewer routes use their own shell. The canvas fills the entire viewport beneath small floating identity and action groups, with a centered recorded score/clock strip. The duplicate local round label is omitted when that strip is shown. Tapping the scene fades the menus and player HUD together; camera drags, long presses and pinches never toggle them. Mouse movement and H/Tab recover controls on desktop. Optional automatic hiding occurs after three seconds of playback, with guards for dialogs, keyboard focus and gestures. Captions remain visible when chrome fades. Language/theme/account/demo actions move into Viewer menu. The in-view bottom dock contains play/seek/speed, round selection/jumps, overlays/panel entry points and browser fullscreen. A finished upload opens paused in a living player’s POV at the first recorded live round. An explicit tick takes precedence over the position saved in this tab. The world lens defaults to 73.74° vertical and supports recorded scope changes. Starting Free uses a living player’s eye or an overhead overview. The loading view names the map and reports transfer progress when the total is known. Failed and unavailable assets restore the controls. Only one player/review side panel is open at a time; it scrolls internally and closes with Escape, restoring focus to its trigger. The deck keeps the round segment lane, event/seek row and transport row separate. The CT/T rosters and Kills/Utility panel are enabled on wide replay surfaces. Phones default to the compact controls and open Players in one tap. A saved right-only layout remains available. Equipment and health/armor occupy separate rows. Options use a left-edge native modal on desktop and a bounded phone sheet, five horizontal keyboard tabs, one scrolling active panel and a reachable close/communications footer. No viewing control requires scrolling the document.

The member library opens on **My demos**, with source labels, a source filter and a confirmed delete action on each owned demo. **Shared with me** lists shared demos the member has opened and can still access, with **Remove from list** in each row's menu. Eligible members can open **Steam** or **FACEIT** by tab or link. Provider tabs use local filters, page controls and row-level actions and feedback. The viewer returns to the active source, filter and page. Upload opens a focused modal instead of occupying a permanent right-hand column. No community or sample CTA competes with the private list. Existing upload/auth return intent opens that dialog after authentication; dismissing it clears the transient upload query flag.

## Spectator overlays

The replay studio uses neutral graphite/paper planes and an inset playback deck. Desktop controls gain readable labels and spacing; phone controls remain progressive with 44 px primary targets. Short landscape moves timecodes into the transport row and captions beside optional inputs. The mouse keeps enough physical width for LMB/RMB instead of scaling its text down. Movement keys stay above modifiers, and phones omit the redundant input-player caption. Roster viewports end at measured complete-row boundaries; all players remain internally scrollable. Closing Options with Escape or its close button restores focus after native-dialog teardown.

Keep the camera center clear. CT/T banks split across both edges on wide/tall screens, with a right-only preference and combined compact fallback, without role banners; physical mouse/key actions occupy a small lower-corner instrument. There is no centered equipment toolbar or duplicate selected-player card. Viewer controls and data overlays share one palette per theme, with selection only as the roster row highlight. Options alone control equipment, input visibility and raw input details; no inline Lineups/input display or collapse controls remain. Enabled compact rosters scroll internally. Full inventory remains in Players. Inputs and mouse default off independently. Timeline options and phone round actions are progressive in Replay tools; metadata and native event glyphs stay near the seek line. Scene taps/H fade the whole interface with inert hidden controls and focus recovery, while playback idleness is optional. Practice communications offer a silent, clearly labeled synthetic subtitle example; real communication controls retain their availability/provenance.

Timeline event positions share the seek thumb axis. Dense markers expose named, exact events; they are never evenly spaced chips. Match and current-round ranges are explicit. Objective progress shows recorded actor/site/kit and server deadlines, with elapsed/unavailable fallback. Missing map status belongs in round context instead of a central banner. Neutral surfaces and spacing replace decorative frames; focus indicators and form affordances remain visible.

The score strip keeps only official side artwork and scores, with accessible side names and a clock centered on the viewport independently of score widths. During a bomb lifecycle, the score centre instead shows the native bomb/defuse emblem, recorded circular progress and countdown; a shared full-width caption retains actor/site/kit. It replaces the separate objective card. Scores can be disabled without losing the standalone objective instrument.

## Moment shortcuts and low quality

After a recorded throw or elimination involving the observed player, one compact optional toast offers the relevant recorded perspectives. Combat has distinct Killer POV / Victim POV actions; utility has Replay / Landing and small input marks when the exact event has evidence. Missing landing coordinates disable landing only. One newest enabled moment occupies the card; every recorded moment remains available in the Kills/Utility round list. The utility and combat prompt switches are independent.

The kill prompt places the attacker, weapon, victim and both replay actions above the bottom-center deck. The observed player’s death can still show recorded damage. Live cards keep their slots when a player dies, with a smaller, dimmer treatment for the dead player. Team banks scroll internally when available height is constrained.

Replays select the corresponding immutable player and POV, rewind, and continue normally at the current speed. Landing jumps near the recorded detonation in the ordinary free camera; it may be an airborne flash, not simulated ground contact. 2D remains 2D. There is no temporary clip, end stop or return button. Network input snapshots are identified as such and never claim physical key bindings or a verified launch command. Inputs remain a compact ZQSD/WASD block with modifiers beneath and an independently optional mouse alongside.

The centered score strip opens the native scoreboard, also available in Replay tools and by holding plain Tab outside typing, menus and dialogs when replay data is ready. Keyup/Escape/blur dismiss safely. Shift+Tab preserves backward navigation. Native counters supply current match totals, including those before the recording began; missing fields show a dash. Compact stats keep readable columns in a horizontal viewport with sticky player/header cells and a scrolling hint. A requested compact Kills/Utility panel replaces background instruments while open, exposes complete touch-sized actions and restores them/focus on Close. Desktop review stays inline. Quality choices preserve recorded projectiles independently of paths and analytical zones.

## Selection, crosshair and confirmations

Player selection switches to POV and briefly emphasizes the top-right camera control, respecting reduced motion. Free camera accepts WASD and ZQSD plus E/C vertical movement, with typing/dialog guards and cleared held input after focus changes. Phone preferences do not inherit desktop overlay opt-ins. Inputs/mouse and the full Kills/Utility panel default off on mobile, while compact recorded death recaps remain enabled.

Crosshair options choose your device-local custom shape or supported recorded static geometry from the current player's controller share code. Missing/invalid/unsupported evidence remains unavailable. Native dynamic spread/recoil/scope rendering is not claimed.

Destructive or sharing confirmation uses the reusable native modal with a safe Cancel focus target, named heading/body, fullscreen support and route/unmount cancellation. Late mutation responses cannot overwrite a new demo. Global scrollbars are quiet, button presses do not shift geometry, and restrained keyboard focus outlines remain visible. UI copy avoids em dashes and semicolons.

## App surface actions and spacing

Each view or section has one primary action. Secondary actions use the neutral button, quiet ones (cancel, back, verify again) the ghost button, and destructive ones the danger tone, apart from routine actions: a _Danger zone_ in account detail, a panel footer for unlinking or revoking. A list row shows its main action as a small button and keeps the rest in a keyboard-operable _More actions_ menu named after the row; a row's status is a label. Administrative tasks are action rows that say what each does, with errors in that row. Spacing comes from one scale (4, 8, 12, 16, 24, 32, 48 px) and buttons never sit closer than 8 px. Enabled actions and their menu options use a pointer cursor. Controls are 40 px (32 px small) with a mouse and 44 px on touch screens. Panels that share a row have one height; summaries of several facts use one panel with headed groups rather than a mosaic of cards. Keyboard focus is one ring just outside each control, with a soft halo on fields; fields, selects and buttons share one corner radius. In the viewer, adjacent controls keep 8 px apart too, and a round on the timeline seeks to its live start.
