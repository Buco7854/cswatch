# Watching a demo

How to use the cswatch viewer: cameras, players, the timeline, review tools, sound, options and keyboard shortcuts.

![The viewer in first-person view, with team rosters, the kills and utility panel and the timeline](images/viewer-pov-dark.webp)

## Opening a demo

Select a ready demo in your [library](LIBRARY.md). A demo opens paused, in a living player's first-person view at the first live round. A link that names a tick opens at that tick instead. Press Space or **Play** to start.

The title bar shows the map and its status. **Latest official map** means cswatch is using Valve's current version of the map, which may differ from the version the match was played on. The **Viewer menu** at the top right holds language, theme, **Manage demo** and **Share demo**.

## Cameras

Choose a camera with the buttons at the top right, or with the **Camera mode** menu on narrow screens.

| Button   | Camera                  | What it shows                                                                                  |
| -------- | ----------------------- | ---------------------------------------------------------------------------------------------- |
| POV      | Player perspective      | The watched player's recorded view, aim and field of view, with their crosshair and viewmodel. |
| Follow   | Third-person follow     | A camera behind the watched player that stays clear of walls.                                  |
| Free     | Free camera             | Move freely around the map. See [free camera](#free-camera).                                   |
| Overhead | Overhead                | The 3D map from above, with players shown through roofs.                                       |
| 2D       | 2D tactical · low power | The flat map overview. Works on any device and uses the least power.                           |

While the map is preparing, choose **Open timeline**. Use **Match** in the playback bar to switch between the full match and the current round.

The 3D cameras are unavailable until the map's 3D files are ready. If your device can't draw the 3D map, the viewer switches to **2D map fallback**.

![The follow camera behind a player walking into a smoke](images/viewer-follow.webp)

![The overhead camera, with players drawn through roofs](images/viewer-overhead.webp)

### Free camera

Drag on the scene to look around. Drag with the middle mouse button to pan, and use the wheel to move forward or back. On a touch screen, drag with one finger to look, and drag or pinch with two fingers to pan and move. To move with the keyboard, see [keyboard shortcuts](#keyboard-shortcuts). Look sensitivity, inverted vertical look and movement speed (8 m/s by default) are under **Options → Camera**.

![The free camera looking across Mirage at a smoke](images/viewer-free.webp)

## Choosing a player

- Choose **Players** to open the team lists, then select a player.
- Select a player in the team rosters at the screen edges or in the scoreboard.
- Press 1 to 9, then 0, for the first ten players. The team rosters show each player's number.

Selecting a player switches to POV, unless you're in 2D. Their body stays hidden in POV, including after death. If you select a player who has no recorded position at that tick, the camera shows the map from above until their view is available again. When the watched player dies, the viewer moves to another player after three seconds, preferring a living teammate. You can turn this off with **Follow another player after death** under **Options → Playback**.

## Timeline and rounds

- The seek bar shows the elapsed time and the match length. Its round lane marks each round, coloured by the side that won. Select a round to jump to the moment it goes live.
- Markers on the seek bar show kills, deaths and bomb events. A numbered marker groups several close events. Select it to choose one.
- **Timeline range** switches the seek bar between **All match** and **Current round**.
- The transport buttons are **Previous round**, rewind 15 s and 5 s, **Play**, forward 5 s and 15 s, and **Next live round**. Playback speed can be 0.25×, 0.5×, 1×, 2× or 4×.
- **Replay tools** (the "…" button in the bottom bar) has **Timeline options**, **Skip dead time**, **Scoreboard**, and **Previous sample** and **Next sample** for stepping one recorded sample at a time. In **Timeline options** you can choose a round, show events for the **Selected player** or **All players**, and turn on **Show utility throws**.
- **Key moments** lists the current round's events, with a **Your notes** tab beside it. See [notes](NOTES-AND-SHARING.md#notes).
- To skip freeze time and timeouts on every round, turn on **Skip freeze time automatically** and **Skip timeouts automatically** under **Options → Playback**.

## Reviewing kills and utility

After a kill or a throw involving the watched player, a small card offers the recorded views of it:

- **Replay kill** shows a kill from the killer's view, and **Replay death** from the victim's view.
- **Replay throw** shows a grenade throw from the thrower's view. **View grenade landing** opens the free camera near the recorded detonation. It's unavailable if the landing wasn't recorded.

A replay rewinds a few seconds, selects that player and keeps playing at the current speed. By default it rewinds 3 s for kills and 1.5 s for utility. You can change both lead-ins under **Options → Playback**. In 2D, replays stay in 2D.

The **Kills and utility** panel lists every kill and throw in the current round, under **Kills** and **Utility** tabs, with the same replay actions. It's on by default on wide screens. On phones, open it from **Replay tools**.

## Scoreboard and economy

Hold Tab to show the scoreboard, and release Tab to hide it. You can also open it by selecting the score at the top, or from **Replay tools**. It lists kills, deaths, assists, headshot percentage, damage and money for each team. Select a player there to watch them. A dash means the demo didn't record that value.

![The scoreboard over the overhead view](images/viewer-scoreboard.webp)

**Economy and loadouts** shows every player's money, equipment, health, armor and inventory in team rosters along the screen edges. **Player overview layout** places the teams on both sides or both on the right. Phones start with the rosters and the kills and utility panel turned off.

## Sound and communications

**Options → Playback → Sound** controls the game sounds, which are played with locally prepared CS2 samples. Choose **Game sounds** to turn them on or off. **Sound settings** has **Mute all audio**, **Master volume**, **Game sound volume** and **Positional audio**, along with switches for each sound category: shots, footsteps, reloads, grenades, bomb actions and round cues. Browsers block audio until you interact with the page. If sound stays silent, choose **Enable audio**.

To review recorded voice and chat, choose **Review communications** at the bottom of **Options**. The panel has three tabs:

- **Voice:** turn on **Recorded voice** (off by default). Choose whose voice to hear with **Voice perspective**: **Selected player**, **Selected team** or **All recorded speakers**. **Voice volume** sets the level, and **Mute individual speakers** silences specific players.
- **Subtitles:** **Communication subtitles** shows captions of recorded voice. Captions only exist if the operator has turned on **Local speech transcription** and runs the transcription service with a speech model (see [captions](GETTING-STARTED.md#captions)). They are model estimates, so check important calls against the recording. If captions are missing or failed, the demo's owner can choose **Generate subtitles**.
- **Chat:** **Chat overlay** shows recorded text messages over the scene. Select a caption or message in the list to jump to it.

## Viewer options

**Options** opens a panel with five tabs. Only choices that differ from the defaults are saved on this device. Touch-only phones and tablets keep their own settings. Flashbang feedback defaults to **Reduced tint** on both profiles. Reduced motion keeps the flash indicator and hides the tint.

![The viewer options panel on the Visuals tab](images/viewer-options.webp)

| Tab         | Contents                                                                                                                                                                                                                                         |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Visuals     | X-ray silhouettes, player names and health, damage and flashbang feedback, shot effects and tracers, movement trails, radar, elimination feed, utility zones, grenade paths, recorded inputs, score and clock, kills and utility review, economy |
| Crosshair   | Crosshair on or off, its source, and your own crosshair's shape                                                                                                                                                                                  |
| Playback    | Sound, communications, replay shortcuts and lead-ins, automatic skips, following after death, hiding controls                                                                                                                                    |
| Camera      | Vertical field of view (73.74° by default), plus free camera sensitivity, inverted look and speed                                                                                                                                                |
| Performance | Rendering quality (**Auto**, **Low**, **High**), 3D render resolution, performance overlay and equipment model status                                                                                                                            |

**Crosshair source** is **Current player** by default. This shows the watched player's recorded crosshair whenever the demo has a usable one. Otherwise it shows your own crosshair, which by default is a classic static green CS2 crosshair. Choose **Your crosshair** to always use your own. You can change its colour, length, thickness, gap, opacity, outline, centre dot and T-style. **Copy custom preset** copies it as a cswatch preset, which is not a CS2 share code. Both crosshairs are static: weapon spread, recoil and scope animation are not simulated.

To hide the interface, tap the scene or press H. Turn on **Hide controls during playback** to fade it automatically after a few seconds.

## When the map isn't ready

When you open your own demo and its map hasn't been prepared yet, cswatch asks the asset worker to prepare it. The loading screen names the map and shows each step, such as **Retrieving map files**, **Building the desktop map** and **Installing the prepared map**. Leaving the viewer doesn't stop preparation.

Choose **Open timeline** to start reviewing before the map is ready. Until then, the scene uses the 2D overview if one is installed. If preparation fails, the owner can choose **Retry map preparation**. Custom and Workshop maps aren't prepared. See [maps and game assets](MAP-ASSETS.md) and [known limitations](STATUS.md#known-limitations).

The line below the map name shows when shared sounds, weapon models or artwork are waiting or unavailable. The viewer checks for new assets for up to 45 minutes. Sound and weapon models become available during review as their banks arrive. Administrators can follow the **Administration** link for details.

## Keyboard shortcuts

Shortcuts with Ctrl, Alt or Cmd held are ignored, and shortcuts don't work while the map is loading. Space, the arrow keys and F do nothing while a button, link or text field has focus. Number keys do nothing while you're typing or a menu or dialog is open.

| Key                          | Action                                                                                |
| ---------------------------- | ------------------------------------------------------------------------------------- |
| Space                        | Play or pause                                                                         |
| ← / →                        | Back or forward 5 seconds                                                             |
| 1–9, 0                       | Watch players 1 to 10                                                                 |
| Tab (hold)                   | Show the scoreboard until released                                                    |
| Shift+Tab (interface hidden) | Show the interface and move focus to **Options**                                      |
| H                            | Hide or show the interface                                                            |
| Enter (scene focused)        | Hide or show the interface                                                            |
| F                            | Toggle fullscreen                                                                     |
| Esc                          | Close the open panel, the kills and utility list, the scoreboard or a dialog          |
| W or Z / S                   | Free camera: forward / back                                                           |
| A or Q / D                   | Free camera: left / right                                                             |
| E / C                        | Free camera: up / down                                                                |
| Shift (with movement keys)   | Free camera: move three times faster                                                  |
| ← / → / Home / End           | In the round lane, **Kills and utility** tabs or **Options** tabs: move between items |

The free camera reads both WASD and ZQSD key positions. Otherwise Shift+Tab moves focus backwards as usual. Outside the viewer, the arrow keys move focus between buttons and links, so the app can be used with a TV remote.
