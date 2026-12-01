# Administration

What administrators can do in the app (accounts, instance policies, maps and security events) and the host commands for recovering accounts. Initial setup is covered in [access and account setup](ACCESS-SETUP.md).

## Opening Administration

Administrators find **Administration** in the account menu, at `/admin`. It has three tabs: **Instance settings**, **Users** and **Security events**.

- Saving a change asks you to **Confirm your identity**. Administrators must have a second factor by default.
- If `ADMIN_ALLOWED_IPS` is set, Administration only opens from those addresses or networks. From anywhere else, the page says "Administration is unavailable from this network." It also shows the connection address and the client address cswatch detected, to help fix proxy settings. The account keeps its ordinary member access everywhere. See [administrative networks](ACCESS-SETUP.md#administrative-networks).
- An account with the member role sees "Administrator access required."

## Instance settings

### Access & providers

Each policy is a switch. If its environment variable is set, the environment value wins: the switch is locked and shows **Managed by environment**. Remove the variable to control the policy here. Choose **Save settings** to apply your changes.

![Instance settings with the access and provider switches](images/admin-settings.webp)

| Switch                                       | Variable                     | Default | Effect                                                                                    |
| -------------------------------------------- | ---------------------------- | ------- | ----------------------------------------------------------------------------------------- |
| **Public access**                            | `PUBLIC_ACCESS`              | on      | Off makes the instance private: everything needs sign-in.                                 |
| **New registrations**                        | `REGISTRATIONS_ENABLED`      | on      | Lets people create their own accounts.                                                    |
| **Guest demo uploads**                       | `GUEST_UPLOADS_ENABLED`      | on      | Lets visitors upload from the home page. Works only on a public instance.                 |
| **Automatic official map preparation**       | `AUTO_OFFICIAL_MAPS_ENABLED` | on      | Downloads and prepares official maps from Valve's depots without being asked.             |
| **Steam sign-in**                            | `STEAM_ENABLED`              | off     | Steam sign-in and linking. Match sync also needs `STEAM_API_KEY`.                         |
| **FACEIT integration**                       | `FACEIT_ENABLED`             | off     | FACEIT match history. Needs `FACEIT_API_KEY`, and downloads need `FACEIT_DOWNLOAD_TOKEN`. |
| **Local speech transcription**               | `TRANSCRIPTION_ENABLED`      | off     | Offline captions for recorded voice. Needs the transcription service and a speech model.  |
| **Email verification and password recovery** | `EMAIL_DELIVERY_ENABLED`     | off     | Verification and reset emails. Can't be turned on until SMTP is configured.               |

Provider keys are set only in the environment and never appear in the app. cswatch won't turn off Steam sign-in while an account still depends on Steam as its only way to sign in. See [disabling Steam](ACCESS-SETUP.md#disabling-steam).

### Required second factor

**Required second factor** has a switch for each role, **Admin** and **Member**. Accounts with a selected role must set up a passkey or an authenticator app. The default is administrators only. Setting `MFA_REQUIRED_ROLES` (`admin`, `admin,member` or `none`) locks this choice. If someone else changes the policy while you're editing it, cswatch shows that instead of overwriting their change.

### Map preparation

**Service status** reports whether automatic preparation is on, whether the asset worker is available, how many maps Valve's official inventory lists, and whether any historical map versions have been approved. Inventory failures show a hint and a diagnostic code. **Shared viewer assets** shows player models, game sounds, first-person rigs, weapon icons, weapon models, effect textures and recorded agent models. **Waiting** means the worker is online and the category is queued. **Not prepared** means there is no active worker to prepare it. For eligible failures, **Try again** queues another attempt. The full guide is [maps and game assets](MAP-ASSETS.md).

### Installed maps

**Prepared snapshots** lists the maps this instance has prepared. **Find a map** searches by **Map name**.

- **Delete map** removes that snapshot for every demo that uses it. Demo recordings are kept. Deleted maps aren't downloaded again automatically: a demo owner can ask for preparation again from the viewer once a cooldown has passed. Deleting needs the assets service to be running.
- **Operator-managed maps** were installed by hand on the server. They're listed as **Managed on the server** and can't be deleted here.

Older snapshots of a map are kept. The asset worker removes some only when space runs short: the disk is nearly full, prepared maps reach their 32 GiB limit, or the list of preparation requests is full. It then removes as few superseded snapshots as possible, least recently used first. It never removes a map's newest snapshot, the snapshot currently selected, one used in the last 24 hours, one being prepared or removed, an approved historical snapshot or an operator-managed map. The page says when space was last freed and why. See [installed maps, removal and eviction](MAP-ASSETS.md#installed-maps-removal-and-eviction).

![Installed maps listing prepared snapshots with their delete actions](images/admin-maps.webp)

### Processing queue and revision

**Processing queue** shows how many demos are in each processing state. Demos are processed by a separate worker, so run both Compose services. At the bottom of the tab, **Application revision** shows the running commit, linked to the repository, and **Built** shows its build time.

## Accounts

**Users** lists accounts. Search by **Username or display name**, and filter by **Role** or **Status**. Choose **Pending setup** to find accounts nobody has activated yet.

![The Users tab listing accounts, their role and pending setup](images/admin-users.webp)

**Create account** adds an account even when registrations are closed:

1. Enter a **Username** (3 to 32 letters, numbers, hyphens or underscores) and a **Role**, and optionally an email address. You can only give roles whose permissions you hold.
2. Under **Setup link**, choose whether to show the link here so you can pass it on privately, or send it to the email address. Sending needs email delivery to be on.
3. The owner opens the link and chooses a password. An unopened link lasts 24 hours.

A pending account's **Account setup** section offers **Show new setup link**, **Email new setup link** and **Revoke setup link**.

Open an account to see its **Overview**: activity, stored demos and storage used, second factors, connected identities and sessions. Then act on it:

| Section              | Actions                                                                                                                                                                                                |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Account actions      | **Change role** (also ends the account's sessions), **Change email address**                                                                                                                           |
| Sign-in and recovery | **Sign out everywhere**, **Reset password** (gives a one-time recovery link for the owner), **Reset authenticator**, **Reset passkeys**, **Reset recovery codes**, **Unlink Steam**, **Unlink FACEIT** |
| Danger zone          | **Delete account** removes the account and its demos permanently                                                                                                                                       |

Under **Account actions**, open **More actions** and choose **Mark email verified** or **Mark email unverified**. A verified address can receive password-reset links when email delivery is enabled. Marking it unverified cancels outstanding verification and recovery links sent to that address. Both changes appear in **Security events** and neither sends an email.

The same menu offers **Change display name** and **Change username**. Enter the new name and choose **Save name**. A username change ends the account’s active sessions. Security events show the previous and new usernames.

Sensitive actions ask for confirmation. Only the actions that apply to that account are shown. Accounts can't be disabled or suspended, only deleted. Administrators can't open other members' private demos. More detail: [accounts created by an administrator](ACCESS-SETUP.md#accounts-created-by-an-administrator).

## Security events

**Security events** is the audit log. Filter by **Action**, **Outcome** (**Succeeded**, **Denied**, **Authorized** or **Outcome unknown**) and **Target ID**, then choose **Apply filters**. Each event shows the time, actor ID, target ID, network address and the ID of the authorization it belongs to. It records account and sign-in changes, administrator reads and actions, map deletions and storage evictions. See [administrative audit](ACCOUNT-SECURITY.md#administrative-audit).

![Security events listing account creations and sign-ins](images/admin-audit.webp)

## Host commands

Anyone with shell access to the host can run `backend/src/cli.ts` in the web container, for example `docker compose exec web node dist/cli.js list-admins`. Commands that ask for a password need an interactive terminal. Passwords are never passed as arguments.

| Command                         | What it does                                                                                                                                             |
| ------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `list-admins`                   | Lists administrator usernames.                                                                                                                           |
| `create-admin USERNAME`         | Creates an administrator. Prompts for a password (12 to 128 characters) and an optional email address.                                                   |
| `reset-password USERNAME`       | Removes the password, ends all sessions and prints a single-use recovery code that expires in 10 minutes.                                                |
| `reset-factors USERNAME`        | Removes the account's passkeys, authenticator app and recovery codes and ends all sessions. Prints a recovery code if the account can no longer sign in. |
| `encryption-key change`         | Re-encrypts saved secrets with the current key. Stop the web service first.                                                                              |
| `encryption-key forget [--yes]` | Counts saved secrets the current key can't open. With `--yes`, removes them.                                                                             |

The owner enters a recovery code as the **Password reset code** under **Recover your account**. A reset that would leave no administrator able to sign in is refused: create another administrator first. Commands that change data are recorded under **Security events**. The encryption key commands are explained in [encryption key](ACCESS-SETUP.md#encryption-key).
