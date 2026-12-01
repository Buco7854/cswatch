# Library and imports

How to add CS2 demos to cswatch by uploading a file or importing a Steam or FACEIT match, and how to find them again in your library.

## Uploading a demo

- **Members:** open **Demo library**, choose **Add a demo**, then **Choose demo file** or drop the file onto the dialog.
- **Visitors without an account:** on a public instance with guest uploads turned on, the home page has the same file picker. See [guest uploads](#guest-uploads).

The public home page picks a random prepared map image on each visit. It opens without artwork if none is ready or the image takes more than 2.5 seconds to load.

| Upload                         | Accepted files                 |
| ------------------------------ | ------------------------------ |
| From the library or home page  | `.dem`, `.dem.zst`             |
| Paired with a Steam match row  | `.dem`, `.dem.zst`, `.dem.bz2` |
| Paired with a FACEIT match row | `.dem`, `.dem.zst`, `.dem.gz`  |

Only CS2 demos are accepted. CS:GO demos are refused. For an ordinary upload, extract a `.zip`, `.rar`, `.7z`, `.gz` or `.bz2` download first and choose the `.dem` inside it.

Closing the upload dialog cancels the upload. Once the file has been sent, the viewer opens and shows the processing state. Every demo is private when it is added. See [notes and sharing](NOTES-AND-SHARING.md).

## Processing

A separate worker reads each demo. You can leave the page while it works. The library's **Status** column shows where each demo is:

| Status           | Meaning                                                                                          |
| ---------------- | ------------------------------------------------------------------------------------------------ |
| **Uploading**    | The file is still being sent.                                                                    |
| **In queue**     | Waiting for the worker.                                                                          |
| **Processing…**  | The worker is reading the match.                                                                 |
| **Watch**        | Ready. Select the row to open the viewer.                                                        |
| **Parse failed** | The demo could not be read. Open it to see the reason and a demo reference to give the operator. |

After a replay format upgrade, an older ready demo briefly returns to the processing queue. The worker uses its stored input and keeps the same library entry, sharing settings and notes.

There is no retry button. To try a failed demo again, delete it and upload it again. If processing is interrupted, the demo is marked failed with "Processing was interrupted. Upload the demo again."

## Limits and expiry

The operator sets these limits in [.env.example](../.env.example):

| Setting             | Default | Limit                                                             |
| ------------------- | ------: | ----------------------------------------------------------------- |
| `MAX_UPLOAD_MB`     |     512 | Largest file you can upload, in MB                                |
| `MAX_EXPANDED_MB`   |    2048 | Largest demo after decompressing a `.zst`, `.bz2` or `.gz` file   |
| `USER_DEMO_LIMIT`   |      50 | Demos per member                                                  |
| `USER_STORAGE_MB`   |    2048 | Storage per member                                                |
| `GLOBAL_STORAGE_MB` |   20480 | Demo storage for the whole instance                               |
| `RETENTION_DAYS`    |      30 | Days after a demo is added before it is deleted. `0` keeps demos. |

Retention applies to every demo, including imports. The library footer shows the instance's value, for example "Demos retained for 30 days". If the instance runs out of storage, uploads fail with "Demo storage is full. Delete an older demo or try again later."

### Guest uploads

Guest uploads need a public instance with **Guest demo uploads** turned on. The home page shows how long a guest demo lasts, for example "Private upload · 24h maximum."

- Only the browser that uploaded the demo can open it. Keep the link and come back in the same browser before it expires.
- Defaults are `GUEST_RETENTION_HOURS=24` (1 to 168), `GUEST_DEMO_LIMIT=3` and `GUEST_STORAGE_MB=512`. A single guest upload can't be larger than the smaller of `GUEST_STORAGE_MB` and `MAX_UPLOAD_MB`.
- A guest can delete their demo with **Delete demo** in the viewer menu. Guest demos can't be renamed, shared or given notes.
- Signing in doesn't move a guest demo into your account.

The operator's side is covered in [guest upload policy](ACCESS-SETUP.md#guest-upload-policy).

![The public home page with the guest upload picker](images/landing.webp)

## Your library

![The demo library with uploaded and imported demos](images/library-dark.webp)

The library opens on **My demos**. **Shared with me** lists demos other members have shared with you. A **Steam** tab appears after you save your Steam sync codes, and a **FACEIT** tab appears after you verify your FACEIT profile. Use the arrow keys, Home and End to move between tabs.

- **Demo source** filters by **All sources**, **Upload**, **FACEIT** or **Steam**.
- **Search demos** matches map and match names. **Refresh demos** reloads the list, and **Load more demos** shows the next page.
- Each row shows the map, file name, score, source, rounds, date added and status. Only demos you've shared carry a badge: **Public** on a public instance, **Shared** on a private one.
- A row's **More actions** menu has **Delete demo**, which asks for confirmation first. You can't delete a demo while it is uploading or processing.

![The library on a phone](images/phone-library.webp)

### Shared with me

When you open a demo someone else has shared with you while you're signed in, it appears under **Shared with me**, most recently opened first. Rows show the same map, name, score and date as your own demos, and the same search and source filter apply. The owner's name isn't shown.

- A row's **More actions** menu has **Remove from list**. It only removes the row from your list; the demo and its sharing don't change. Opening the link again adds it back.
- A demo leaves every list as soon as its owner stops sharing it or deletes it. If it's shared again later, it comes back only when you open its link again.
- The list keeps the 500 demos you opened most recently. Visitors without an account keep no list.

![The Shared with me tab listing demos other members shared](images/library-shared.webp)

### Managing a demo

In the viewer, open the **Viewer menu** and choose **Manage demo**. There you can rename the demo (up to 120 characters) with **Save name**, or remove it with **Delete permanently**. Deleting removes the original file, the playback data and everyone's notes, and it can't be undone.

## Steam matches

Signing in with Steam doesn't give cswatch access to your matches. Match sync uses your own Steam codes, and it only works if the operator has turned Steam on and set `STEAM_API_KEY`. Setup is described in [Steam and FACEIT](ACCESS-SETUP.md#steam-and-faceit).

1. Open **Account settings → Connected accounts** and choose **Connect Steam**. Skip this step if you signed in with Steam.
2. Under **Steam match sync**, follow **Get your codes on Steam Support**. Enter your **Game authentication code** and a **Starting match sharing code**, then choose **Verify and save codes**.
3. Choose **View matches** to open the library's **Steam** tab.

![The Steam tab listing synced matches with their import actions](images/library-steam.webp)

In the Steam tab:

- **Sync Steam matches** adds up to five new matches per click. If more are waiting, cswatch says so; click again to continue.
- **Show matches** filters by **All**, **Downloaded** or **Not downloaded**. Page controls move through your history.
- Each row has one main action. The others are in its **More actions** menu:
  - **Import** fetches the demo on the server, if the operator has set up [shared Steam replay imports](ACCESS-SETUP.md#shared-steam-replay-imports).
  - **Import** can also read the demo from your CS2 `game/csgo/replays` folder, in browsers that support choosing a folder. Folder access lasts for this visit only. **Forget folder** releases it.
  - **Download in CS2** opens the desktop game to download the match. Keep the Steam tab open: cswatch imports the file when the download finishes.
  - **Upload this demo** lets you choose a `.dem`, `.dem.zst` or `.dem.bz2` file for that match yourself.
- **Automatically import Steam demos** appears when server import is available. With it on, the server checks your history regularly and adds demos from past and future matches to your private library. Turning it off removes any pending imports.

Steam's codes don't include the date, map or score. These appear once the demo has been processed. **Remove Steam sync** deletes your saved code and match list but keeps any demos you've added. **Unlink Steam** disconnects the Steam account entirely.

## FACEIT matches

FACEIT is the only service cswatch downloads demos from. To see your FACEIT history, the operator must turn FACEIT on and set `FACEIT_API_KEY`. Downloads also need an approved FACEIT download token (`FACEIT_DOWNLOAD_TOKEN`).

1. Connect Steam first. Your CS2 account on FACEIT must use the same Steam ID.
2. In **Connected accounts**, choose **Verify FACEIT**, then **View matches**.

![The FACEIT tab listing matches with their download actions](images/library-faceit.webp)

In the FACEIT tab:

- **Download** asks for confirmation, then adds the demo to your private library and queues it for processing. If the match has several demo files, choose one. **More demo files** lists the rest.
- **Import by FACEIT match URL** accepts a match ID or match room link for older matches. Choose **Find demo files** to look it up.
- If downloads aren't set up on the instance, the tab says "FACEIT downloads aren't set up on this instance." Use **Open on FACEIT** to download the demo from the match room, then **Upload demo** on the same row to choose the `.dem`, `.dem.zst` or `.dem.gz` file.

**Remove FACEIT connection** in Connected accounts stops FACEIT access and keeps any demos you've already added.
