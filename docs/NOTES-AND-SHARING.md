# Notes and sharing

Who can see your demos, how to keep private notes on them, and how to share a demo or stop sharing it.

## Private by default

A demo is private when it is added. Only its owner can open it. For a guest upload, only the browser that uploaded it can. Anyone else who opens its link gets "Demo not found", so a link alone grants no access. cswatch has no public catalogue of demos.

| Demo                          | Owner                      | Other signed-in members | Visitors without an account |
| ----------------------------- | -------------------------- | ----------------------- | --------------------------- |
| Private (the default)         | Yes                        | No                      | No                          |
| Shared, on a private instance | Yes                        | With the link           | No                          |
| Shared, on a public instance  | Yes                        | With the link           | With the link               |
| Guest upload                  | The uploading browser only | No                      | No                          |

Administrators follow the same rules and can't open other members' private demos. A demo's original download address is never shown to anyone.

## Notes

Notes mark a moment in a demo with a short label. Anyone with an account can add notes to any demo they can open, whether it's their own or shared with them.

1. Pause at the moment, then choose **Add note**. It's in the bottom bar on wide screens, or in **Replay tools** otherwise.
2. Type up to 100 characters at the "What happened here?" prompt, then choose **Save note**.

Your notes are under **Key moments → Your notes**. Select a note to jump to its moment, or use the bin icon to delete it. Each member can keep up to 500 notes per demo.

- Your notes are visible only to you. The owner of a shared demo can't read your notes, and you can't read theirs.
- Deleting a demo deletes everyone's notes on it.
- Without an account, **Save note** asks you to sign in. Guest uploads can't have notes.

## Sharing a demo

Only the owner can share a demo, and only from the viewer:

1. Open the demo and choose **Viewer menu → Share demo**.
2. Read the confirmation, then choose **Share demo**. If the browser allows it, the link is copied to your clipboard.

What sharing means depends on the instance:

| Instance | Who can open the link                         | Library badge |
| -------- | --------------------------------------------- | ------------- |
| Public   | Anyone with the link, even without an account | **Public**    |
| Private  | Members of this instance who are signed in    | **Shared**    |

People you share with can watch the replay and hear and read its recorded voice, chat and subtitles, and they can add their own notes. They can't see your notes, rename, delete or re-share the demo, or download the original file. Signed-in members who open the link find the demo again under **Shared with me** in their library; visitors without an account need to keep the link. See [Shared with me](LIBRARY.md#shared-with-me).

To stop sharing, choose **Viewer menu → Make private**. The link stops working at once and the demo leaves everyone's **Shared with me** list. Replay data someone has already loaded can't be taken back.

## Guest demos

A demo uploaded without an account belongs to that browser:

- It stays available until the instance's guest retention period runs out, 24 hours by default. The home page shows the limit.
- Keep the link and open it again in the same browser. While you're signed in to an account, the browser acts as that account, so sign out to reach the guest demo again. Signing in never moves a guest demo into your account.
- It can't be shared, renamed or given notes. Use **Viewer menu → Delete demo** to remove it early.
- If the operator turns off public access or guest uploads, existing guest demos can no longer be opened.

Operator details: [guest upload policy](ACCESS-SETUP.md#guest-upload-policy). The full access rules for each route are in the [interface and access contract](UX.md#route-families).
