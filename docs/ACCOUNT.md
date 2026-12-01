# Your account

How to sign in, keep your account secure, manage sessions and linked services, and choose language and theme. The technical security contract is in [account security](ACCOUNT-SECURITY.md).

## Creating an account

If the instance allows new registrations, choose **New here? Create an account** on the sign-in page. Enter a **Display name**, an **Email address** and a **Password** of at least 12 characters, then choose **Create account**.

cswatch then shows **Save your sign-in name**: the username it assigned to your account. Copy it and choose **Continue**. You can sign in with that username or your email address. If the instance sends email, open the verification link sent to your address before you continue. When registrations are closed, an administrator creates your account and gives you a setup link instead.

## Signing in

The sign-in page offers the methods the instance allows:

- **Username or email** with your password.
- **Sign in with a passkey**.
- **Continue with Steam**, if Steam sign-in is turned on. Signing in with Steam doesn't give cswatch access to your Steam matches. See [Steam matches](LIBRARY.md#steam-matches).

If your account has a second factor, cswatch asks for it after your password or Steam sign-in. A session ends after 24 hours without activity, or after seven days whatever you do. The operator can change the seven-day limit.

### Forgotten password

Choose **Recover your account** on the sign-in page:

- If the instance sends email and your address is verified, request a reset link. It lasts ten minutes.
- Otherwise, ask an administrator for a one-time recovery link, or the operator for a reset code, which you enter as the **Password reset code**.

A reset changes only your password. Your passkeys and authenticator app keep working, and you still need one of them to finish signing in.

## Account settings

Open the account menu in the top bar to find **Account settings**, **Connections** and **Sign out**. Administrators also see **Administration** there. Account settings has three tabs: **Your account**, **Sessions** and **Connected accounts**.

Some changes ask you to **Confirm your identity** first, with your password, a passkey or Steam. A confirmation covers further changes for five minutes.

### Your account and email address

**Your account** shows your display name, your role and **Your sign-in username**, which you can copy. Choose **Change display name** or **Change username**, edit the field and select **Save name**. A username uses 3 to 32 letters, numbers, underscores or hyphens and must be unique regardless of case. Changing it requires recent proof, signs out your other sessions and makes the new name effective at your next sign-in. Changing your display name keeps your sessions.

Use **Change email address**, then **Save email address**, to replace your address. If the instance sends email, a new or unverified address needs confirming: choose **Send verification email**, open the link while signed in, then choose **Confirm email**. An administrator can also mark your saved address verified or unverified. Email recovery only works with a verified address.

## Password

Enter a **New password** of 12 to 128 characters, then choose **Update password**. This also signs out all your other sessions. An account created through Steam can add a password the same way.

## Passkeys

![The passkeys and authenticator app sections of Account settings](images/account.webp)

A passkey lets you sign in or confirm your identity with your fingerprint, face, device PIN or a security key.

- Type an optional name, then choose **Add passkey** and follow your device's prompt.
- **Rename** changes a passkey's label. **Remove passkey** stops it working.
- A passkey works only on the instance's current web address.
- If you see "Passkeys are unavailable on this browser or connection," the browser or connection doesn't support them.

If setup is interrupted, see [account sign-in and recovery](ACCESS-SETUP.md#account-sign-in-and-recovery).

## Authenticator app

1. Choose **Set up authenticator**.
2. Scan the QR code with an authenticator app, or type in the **Setup key**.
3. Enter the six-digit **Authenticator code** and choose **Activate authenticator**.

**Remove authenticator** stops the app's codes working for this account.

## Recovery codes

**Generate recovery codes** creates ten single-use codes for when you lose your second factor. Save them somewhere offline. **Unused codes** shows how many remain. Generating a new set stops the old codes working.

A recovery code completes the second step of signing in. It doesn't count as proof of identity for security changes.

### When a second factor is required

The instance can require a second factor for some roles. By default, administrators need one. If your role requires it, signing in leads to **Secure your account**, and you must add a passkey or an authenticator app before you can continue.

## Sessions

The **Sessions** tab lists your **Signed-in devices**. For each, it shows the device, an approximate network, when you signed in, when it was last active and when it expires. **This session** marks the browser you're using.

- **Sign out session** ends one session.
- **Sign out everywhere** ends every session, including this browser.

## Connected accounts

| Service | Actions                                                                                                                   |
| ------- | ------------------------------------------------------------------------------------------------------------------------- |
| Steam   | **Connect Steam** or **Verify Steam again**. Save your codes under **Steam match sync**. **Unlink Steam** disconnects it. |
| FACEIT  | **Verify FACEIT** finds the FACEIT profile linked to your Steam ID. **Remove FACEIT connection** disconnects it.          |

**View matches** opens the matching tab in your library. The full import steps are in [library and imports](LIBRARY.md#steam-matches). If Steam is your only way to sign in, add a password or passkey before you unlink it. A section shows "isn't set up on this instance" if the operator hasn't turned that service on.

## Language and theme

Use the language menu in the top bar to choose **English** or **Français**, and the theme button to switch between light and dark. In the viewer, both are in the **Viewer menu**. They're saved in this browser, not in your account.

## Deleting your account

You can't delete your own account. Ask an administrator, who can choose **Delete account** under **Administration → Users**. This removes the account and its demos permanently. See [administration](ADMINISTRATION.md#accounts).
