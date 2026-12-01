import { randomUUID } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';
import { chooseSelectOption } from './fixtures/select-control';
import { syntheticEmail } from './fixtures/account-status';

const oldPassword = 'Synthetic-member-credential-2026';
const newPassword = 'Synthetic-recovered-credential-2026';

async function login(page: Page, username: string, password: string) {
  await page.goto('/login?returnTo=%2Flibrary');
  await page.getByLabel('Username or email', { exact: true }).fill(username);
  await page.getByLabel('Password', { exact: true }).fill(password);
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
}

async function virtualAuthenticator(page: Page) {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('WebAuthn.enable');
  const { authenticatorId } = await cdp.send('WebAuthn.addVirtualAuthenticator', {
    options: {
      protocol: 'ctap2',
      transport: 'internal',
      hasResidentKey: true,
      hasUserVerification: true,
      isUserVerified: true,
      automaticPresenceSimulation: true,
    },
  });
  return { cdp, authenticatorId };
}

type Credential = { signCount: number } & Record<string, unknown>;
// The instance administrator enrols one passkey per server; later journeys reuse it.
let adminCredential: Credential | undefined;

async function signInAdmin(page: Page) {
  const { cdp, authenticatorId } = await virtualAuthenticator(page);
  const library = page.getByRole('heading', { name: 'Demo library', exact: true });
  if (adminCredential) {
    await cdp.send('WebAuthn.addCredential', {
      authenticatorId,
      // Assertions made after the export advanced the server's counter.
      credential: { ...adminCredential, signCount: adminCredential.signCount + 1000 } as never,
    });
    await login(page, 'e2e_instance_admin', 'synthetic-instance-password-2026');
    await page.getByRole('button', { name: 'Use a passkey', exact: true }).click();
    await expect(library).toBeVisible();
    return;
  }
  await login(page, 'e2e_instance_admin', 'synthetic-instance-password-2026');
  const enrollment = page.getByRole('heading', { name: 'Secure your account', exact: true });
  await expect(enrollment).toBeVisible();
  // Interrupt only the authoritative read after the factor has been saved.
  // The receipt must keep the codes and offer a read retry without a new write.
  let failRefresh = false;
  let writes = 0;
  await page.route('**/api/auth/factors/passkeys/confirm', async (route) => {
    writes++;
    const result = await route.fetch();
    failRefresh = result.ok();
    await route.fulfill({ response: result });
  });
  await page.route('**/api/auth/me', (route) => {
    if (!failRefresh) return route.continue();
    failRefresh = false;
    return route.abort('failed');
  });
  await page.getByRole('button', { name: 'Add passkey', exact: true }).click();
  await page
    .getByLabel('Name for a new passkey', { exact: true })
    .fill('Admin verification device');
  await page.getByRole('button', { name: 'Continue setup', exact: true }).click();
  const pending = page.getByRole('region', { name: 'Security method saved' });
  await expect(pending.getByRole('alert')).toBeVisible();
  await expect(page.locator('.recovery-code-list li')).toHaveCount(0);
  await expect(pending.getByRole('button', { name: 'Done', exact: true })).toHaveCount(0);
  await pending.getByRole('button', { name: 'Try again', exact: true }).click();
  const receipt = page.getByRole('region', { name: 'Save your recovery codes' });
  await expect(receipt.locator('.recovery-code-list li')).toHaveCount(10);
  await receipt.getByRole('button', { name: 'Done', exact: true }).click();
  expect(writes).toBe(1);
  await page.unroute('**/api/auth/me');
  await page.unroute('**/api/auth/factors/passkeys/confirm');
  await expect(library).toBeVisible();
  adminCredential = (await cdp.send('WebAuthn.getCredentials', { authenticatorId }))
    .credentials[0] as Credential;
}

test('account email and sessions, administrative reset audit, and browser-bound recovery', async ({
  page: admin,
  browser,
  baseURL,
  browserName,
}) => {
  test.skip(
    browserName !== 'chromium' ||
      Boolean(process.env.E2E_SETUP) ||
      Boolean(process.env.E2E_EXISTING_SERVER) ||
      process.env.E2E_REGISTRATIONS === 'false',
    'Uses an isolated Playwright server with a seeded admin and open registrations.',
  );
  const memberContext = await browser.newContext({ baseURL });
  const otherContext = await browser.newContext({ baseURL });
  try {
    const member = await memberContext.newPage();
    const other = await otherContext.newPage();
    const displayName = 'account_' + randomUUID().slice(0, 8);
    const registeredEmail = syntheticEmail();
    const memberEmail = syntheticEmail();
    const adminEmail = syntheticEmail();
    await member.goto('/register?returnTo=%2Flibrary');
    await member.getByLabel('Display name', { exact: true }).fill(displayName);
    await member.getByLabel('Email address', { exact: true }).fill(registeredEmail);
    await member.getByLabel('Password', { exact: true }).fill(oldPassword);
    await member.getByRole('button', { name: 'Create account', exact: true }).click();
    await expect(member.getByRole('heading', { name: 'Save your sign-in name' })).toBeVisible();
    let username = await member.getByLabel('Username', { exact: true }).inputValue();
    await member.getByRole('button', { name: 'Continue', exact: true }).click();

    const adminReads: string[] = [];
    member.on('request', (request) => {
      const path = new URL(request.url()).pathname;
      if (path.startsWith('/api/admin')) adminReads.push(path);
    });
    const denied = await member.goto('/admin?section=users');
    expect(denied?.status()).toBe(403);
    await expect(member).toHaveURL(/\/admin\?section=users$/);
    await expect(member.getByRole('alert')).toContainText('Administrator access required.');
    await member.getByRole('link', { name: 'Back to library', exact: true }).click();
    await expect(member.getByRole('heading', { name: 'Demo library', exact: true })).toBeVisible();
    await expect(member.getByRole('alert')).toHaveCount(0);
    expect(adminReads).toEqual([]);

    await member.goto('/account');
    await expect(member.getByText(registeredEmail, { exact: true })).toBeVisible();
    await expect(member.getByRole('button', { name: 'Send verification email' })).toHaveCount(0);
    await member.getByRole('button', { name: 'Change email address', exact: true }).click();
    const email = member.getByRole('textbox', { name: 'Email address', exact: true });
    await expect(email).toHaveValue(registeredEmail);
    await expect(email).toBeFocused();
    await email.fill(memberEmail);
    await member.getByRole('button', { name: 'Save email address', exact: true }).click();
    await expect
      .poll(async () => (await (await member.request.get('/api/auth/me')).json()).user?.email)
      .toBe(memberEmail);

    await login(other, memberEmail.toUpperCase(), oldPassword);
    await expect(other.getByRole('heading', { name: 'Demo library', exact: true })).toBeVisible();
    await member.goto('/account/sessions');
    const sessions = member.locator('.session-row');
    await expect(sessions).toHaveCount(2);
    await sessions
      .filter({ hasNotText: 'This session' })
      .getByRole('button', { name: 'Sign out session', exact: true })
      .click();
    await member
      .getByRole('dialog', { name: 'Sign out this session?' })
      .getByRole('button', { name: 'Sign out session', exact: true })
      .click();
    await expect(sessions).toHaveCount(1);
    await expect(member.getByText('This session', { exact: true })).toBeVisible();
    await other.goto('/account/sessions');
    await expect(other.getByRole('heading', { name: 'Sign in', exact: true })).toBeVisible();

    await signInAdmin(admin);
    const navigation = admin.getByRole('navigation', { name: 'Main navigation' });
    await navigation.getByRole('link', { name: 'Administration', exact: true }).click();
    await expect(admin.getByRole('heading', { name: 'Instance administration' })).toBeVisible();
    await admin.getByRole('link', { name: 'Users', exact: true }).click();
    await admin.getByLabel('Username or display name').fill(displayName);
    await chooseSelectOption(admin, 'Role', 'Member');
    await admin.getByRole('button', { name: 'Search', exact: true }).click();
    await admin.getByRole('link', { name: new RegExp(username) }).click();
    await expect(admin.getByRole('heading', { name: username, exact: true })).toBeVisible();
    const target = new URL(admin.url()).searchParams.get('user')!;
    const address = admin.getByRole('textbox', { name: 'Email address', exact: true });
    await expect(address).toHaveValue(memberEmail);
    await address.fill(adminEmail);
    await admin.getByRole('button', { name: 'Change email address', exact: true }).click();
    const emailWrite = admin.waitForRequest(
      (request) =>
        request.method() === 'POST' &&
        new URL(request.url()).pathname === `/api/admin/users/${target}/actions`,
    );
    await admin
      .getByRole('dialog', { name: 'Change email address for ' + username + '?' })
      .getByRole('button', { name: 'Change email address', exact: true })
      .click();
    expect((await emailWrite).postDataJSON()).toMatchObject({
      action: 'change-email',
      email: adminEmail,
      expected_email: memberEmail,
    });
    await expect(address).toHaveValue(adminEmail);
    await expect(
      admin.getByRole('button', { name: 'Change email address', exact: true }),
    ).toBeDisabled();
    const more = admin.getByRole('button', { name: 'More actions for ' + username });
    await more.click();
    await admin.getByRole('menuitem', { name: 'Mark email verified' }).click();
    const verification = admin.getByRole('dialog', {
      name: 'Mark email verified for ' + username + '?',
    });
    await expect(verification).toContainText('Reset links can be sent to ' + adminEmail);
    await verification.getByRole('button', { name: 'Cancel' }).click();
    await expect(more).toBeFocused();
    for (const [label, status] of [
      ['Mark email verified', 'Verified email address'],
      ['Mark email unverified', 'Unverified email address'],
    ]) {
      await more.click();
      const menu = admin.getByRole('menu');
      await expect(menu.getByRole('menuitem', { name: /^Mark email / })).toHaveCount(1);
      await menu.getByRole('menuitem', { name: label }).click();
      const confirm = admin.getByRole('dialog', { name: label + ' for ' + username + '?' });
      await expect(confirm).toContainText(adminEmail);
      await confirm.getByRole('button', { name: label, exact: true }).click();
      await expect(admin.getByText(status, { exact: true })).toBeVisible();
    }
    await member.goto('/account');
    await expect(member.getByRole('heading', { name: 'Sign in', exact: true })).toBeVisible();
    await login(other, memberEmail, oldPassword);
    await expect(other.getByRole('alert')).toHaveText('Username or password is incorrect.');
    await login(other, adminEmail, oldPassword);
    await expect(other.getByRole('heading', { name: 'Demo library', exact: true })).toBeVisible();

    await more.click();
    await admin.getByRole('menuitem', { name: 'Change display name' }).click();
    await admin.getByLabel('Display name', { exact: true }).fill('Updated display name');
    await admin.getByRole('button', { name: 'Save name', exact: true }).click();
    await expect(admin.getByText('Updated display name', { exact: true })).toBeVisible();
    await more.click();
    await admin.getByRole('menuitem', { name: 'Change username' }).click();
    const previousUsername = username;
    username = 'renamed_' + randomUUID().slice(0, 8);
    await admin.getByLabel('Username', { exact: true }).fill(username);
    await admin.getByRole('button', { name: 'Save name', exact: true }).click();
    await expect(admin.getByRole('heading', { name: username, exact: true })).toBeVisible();

    await admin.getByRole('button', { name: 'Reset password', exact: true }).click();
    await admin
      .getByRole('dialog', { name: 'Reset password for ' + username + '?' })
      .getByRole('button', { name: 'Reset password', exact: true })
      .click();

    const recoveryDialog = admin.getByRole('dialog', { name: 'Recovery link for ' + username });
    await expect(recoveryDialog).toBeVisible();
    const recovery = new URL(
      await recoveryDialog.getByLabel('One-time recovery link').inputValue(),
    );
    expect(recovery.pathname).toBe('/recover');
    expect(recovery.search).toBe('');
    expect(recovery.hash.length).toBe(65);
    await recoveryDialog.getByRole('button', { name: 'Done', exact: true }).click();
    await expect(recoveryDialog).toHaveCount(0);

    await admin.getByRole('link', { name: 'Security events', exact: true }).click();
    await admin.getByLabel('Action', { exact: true }).fill('admin.user.reset-password');
    await chooseSelectOption(admin, 'Outcome', 'Succeeded');
    await admin.getByLabel('Target ID', { exact: true }).fill(target);
    await admin.getByRole('button', { name: 'Apply filters', exact: true }).click();
    const event = admin.locator('.audit-event');
    await expect(event).toHaveCount(1);
    await expect(event.getByText('admin.user.reset-password', { exact: true })).toBeVisible();
    await expect(event.getByText(target, { exact: true })).toBeVisible();

    await admin.getByLabel('Action', { exact: true }).fill('admin.user.change-username');
    await admin.getByRole('button', { name: 'Apply filters', exact: true }).click();
    await expect(event).toContainText(previousUsername + ' → ' + username);

    // Use the link in a browser currently signed in to a different account.
    await admin.goto(recovery.href);
    await expect(admin.getByRole('heading', { name: 'Recover your account' })).toBeVisible();
    await expect.poll(() => new URL(admin.url()).hash.length).toBe(0);
    await admin.getByRole('button', { name: 'Sign out', exact: true }).click();
    await admin.getByRole('button', { name: 'Continue', exact: true }).click();
    await expect(admin.getByRole('heading', { name: 'Choose a new password' })).toBeVisible();
    await admin.reload();
    await expect(admin.getByRole('heading', { name: 'Choose a new password' })).toBeVisible();
    const claimId = await admin.evaluate(() => window.history.state.recoveryClaim as string);
    const competingTab = await admin.context().newPage();
    await competingTab.goto('/recover');
    await competingTab.evaluate(
      (claim) => window.history.replaceState({ ...window.history.state, recoveryClaim: claim }, ''),
      claimId,
    );
    await competingTab.reload();
    await competingTab.getByLabel('New password', { exact: true }).fill(oldPassword);
    await admin.getByLabel('New password', { exact: true }).fill(newPassword);
    let completions = 0;
    await admin.route('**/api/auth/recover/complete', async (route) => {
      completions++;
      expect((await route.fetch()).status()).toBe(200);
      await route.abort('failed');
    });
    await admin.getByRole('button', { name: 'Reset password', exact: true }).click();
    await expect(admin.getByRole('heading', { name: 'Password reset', exact: true })).toBeVisible();
    await competingTab.getByRole('button', { name: 'Reset password', exact: true }).click();
    await expect(competingTab.getByText(/Use the password from the completed reset/)).toBeVisible();
    await competingTab.close();
    await admin.reload();
    await expect(admin.getByLabel('Your sign-in username', { exact: true })).toHaveValue(username);
    expect(completions).toBe(1);
    await login(member, username, newPassword);
    await expect(member.getByRole('heading', { name: 'Demo library', exact: true })).toBeVisible();
  } finally {
    await memberContext.close();
    await otherContext.close();
  }
});

async function openUsers(admin: Page) {
  const navigation = admin.getByRole('navigation', { name: 'Main navigation' });
  await navigation.getByRole('link', { name: 'Administration', exact: true }).click();
  await expect(admin.getByRole('heading', { name: 'Instance administration' })).toBeVisible();
  await admin.getByRole('link', { name: 'Users', exact: true }).click();
  await expect(admin.getByRole('heading', { name: 'Users', exact: true })).toBeVisible();
}

test('an administrator creates accounts that their owners activate with a one-time setup link', async ({
  page: admin,
  browser,
  baseURL,
  browserName,
}) => {
  test.skip(
    browserName !== 'chromium' ||
      Boolean(process.env.E2E_SETUP) ||
      Boolean(process.env.E2E_EXISTING_SERVER),
    'Uses an isolated Playwright server with a seeded admin.',
  );
  const ownerContext = await browser.newContext({ baseURL });
  const strangerContext = await browser.newContext({ baseURL });
  try {
    const suffix = randomUUID().slice(0, 8);
    const operatorName = 'operator_' + suffix;
    const pendingName = 'pending_' + suffix;
    await signInAdmin(admin);
    await openUsers(admin);

    // Creation works whatever the registration policy, with mail off.
    await admin.getByRole('button', { name: 'Create account', exact: true }).click();
    const panel = admin.getByRole('region', { name: 'Create an account' });
    await expect(panel.getByRole('heading', { name: 'Create an account' })).toBeFocused();
    await expect(panel.getByRole('radio', { name: 'Send it to the email address' })).toBeDisabled();
    await expect(panel.getByText(/Email delivery is off on this instance/)).toBeVisible();
    await panel.getByLabel('Username', { exact: true }).fill('no');
    await panel.getByRole('button', { name: 'Create account', exact: true }).click();
    await expect(panel.getByLabel('Username', { exact: true })).toHaveJSProperty(
      'validity.valid',
      false,
    );
    await panel.getByLabel('Username', { exact: true }).fill('e2e_instance_admin');
    await panel.getByRole('button', { name: 'Create account', exact: true }).click();
    await expect(panel.getByRole('alert')).toHaveText('That username is unavailable.');
    await panel.getByLabel('Username', { exact: true }).fill(operatorName);
    await chooseSelectOption(panel, 'Role', 'Admin');
    const creation = admin.waitForRequest(
      (request) =>
        request.method() === 'POST' && new URL(request.url()).pathname === '/api/admin/users',
    );
    await panel.getByRole('button', { name: 'Create account', exact: true }).press('Enter');
    expect((await creation).postDataJSON()).toEqual({
      username: operatorName,
      role: 'admin',
      delivery: 'link',
    });
    const dialog = admin.getByRole('dialog', { name: 'Setup link for ' + operatorName });
    await expect(dialog).toBeVisible();
    const setup = new URL(await dialog.getByLabel('One-time setup link').inputValue());
    expect(setup.pathname).toBe('/recover');
    expect(setup.search).toBe('?purpose=setup');
    expect(setup.hash).toMatch(/^#[a-f0-9]{64}$/);
    await dialog.getByRole('button', { name: 'Done', exact: true }).click();
    await expect(dialog).toHaveCount(0);
    await expect(panel.getByRole('status')).toContainText(
      operatorName + ' was created and is waiting for setup.',
    );

    await panel.getByRole('button', { name: 'Create another account', exact: true }).click();
    await panel.getByLabel('Username', { exact: true }).fill(pendingName);
    await panel.getByLabel('Email address (optional)', { exact: true }).fill(syntheticEmail());
    await panel.getByRole('button', { name: 'Create account', exact: true }).click();
    const pendingDialog = admin.getByRole('dialog', { name: 'Setup link for ' + pendingName });
    const revokedLink = await pendingDialog.getByLabel('One-time setup link').inputValue();
    await pendingDialog.getByRole('button', { name: 'Done', exact: true }).click();
    await panel.getByRole('button', { name: 'Close', exact: true }).click();
    await expect(admin.getByRole('button', { name: 'Create account', exact: true })).toBeFocused();

    // Pending accounts are listed and filterable.
    await chooseSelectOption(admin, 'Status', 'Pending setup');
    await admin.getByRole('button', { name: 'Search', exact: true }).click();
    const pendingRows = admin.locator('.admin-user-link');
    await expect(pendingRows.filter({ hasText: operatorName })).toContainText('Pending setup');
    await expect(pendingRows.filter({ hasText: pendingName })).toContainText('Pending setup');
    await expect(pendingRows.filter({ hasText: 'e2e_instance_admin' })).toHaveCount(0);

    // The new owner opens the link in their own browser and must enrol a second factor.
    const owner = await ownerContext.newPage();
    const { cdp, authenticatorId } = await virtualAuthenticator(owner);
    await owner.goto(setup.href);
    await expect(owner.getByRole('heading', { name: 'Set up your account' })).toBeVisible();
    await expect.poll(() => new URL(owner.url()).hash.length).toBe(0);
    await expect(owner.getByLabel('Setup code', { exact: true })).toHaveValue(setup.hash.slice(1));
    await owner.getByRole('button', { name: 'Continue', exact: true }).click();
    await expect(owner.getByRole('heading', { name: 'Choose your password' })).toBeFocused();
    await owner.getByLabel('New password', { exact: true }).fill(newPassword);
    await owner.getByRole('button', { name: 'Set password', exact: true }).click();
    await expect(owner.getByRole('heading', { name: 'Account ready', exact: true })).toBeVisible();
    await expect(owner.getByLabel('Your sign-in username', { exact: true })).toHaveValue(
      operatorName,
    );
    await owner.getByRole('link', { name: 'Sign in', exact: true }).click();
    await owner.getByLabel('Username or email', { exact: true }).fill(operatorName);
    await owner.getByLabel('Password', { exact: true }).fill(newPassword);
    await owner.getByRole('button', { name: 'Sign in', exact: true }).click();
    await expect(owner.getByRole('heading', { name: 'Secure your account' })).toBeVisible();
    await owner.getByRole('button', { name: 'Add passkey', exact: true }).click();
    await owner.getByLabel('Name for a new passkey', { exact: true }).fill('Owner device');
    await owner.getByRole('button', { name: 'Continue setup', exact: true }).click();
    const codes = owner.getByRole('region', { name: 'Save your recovery codes' });
    await expect(codes.locator('.recovery-code-list li')).toHaveCount(10);
    await codes.getByRole('button', { name: 'Done', exact: true }).click();
    await expect(owner.getByRole('heading', { name: 'Demo library', exact: true })).toBeVisible();
    expect(
      (await cdp.send('WebAuthn.getCredentials', { authenticatorId })).credentials,
    ).toHaveLength(1);
    const status = await (await owner.request.get('/api/auth/me')).json();
    expect(status.user).toMatchObject({ username: operatorName, role: 'admin' });
    expect(status.session.stage).toBe('full');

    // The used link cannot be opened again.
    const stranger = await strangerContext.newPage();
    await stranger.goto(setup.href);
    await stranger.getByRole('button', { name: 'Continue', exact: true }).click();
    await expect(stranger.getByRole('alert')).toHaveText(
      'This recovery code has expired or was already used.',
    );

    // The administrator sees the account activated and the creation in the audit log.
    await admin.getByRole('button', { name: 'Search', exact: true }).click();
    await expect(pendingRows.filter({ hasText: operatorName })).toHaveCount(0);
    await pendingRows.filter({ hasText: pendingName }).click();
    await expect(admin.getByRole('heading', { name: pendingName, exact: true })).toBeFocused();
    const pendingId = new URL(admin.url()).searchParams.get('user')!;
    const setupPanel = admin.getByRole('region', { name: 'Account setup' });
    await expect(setupPanel).toContainText('A setup link is active until');
    await expect(admin.getByRole('button', { name: 'Reset password' })).toHaveCount(0);
    await setupPanel.getByRole('button', { name: 'Revoke setup link', exact: true }).click();
    await admin
      .getByRole('dialog', { name: 'Revoke setup link for ' + pendingName + '?' })
      .getByRole('button', { name: 'Revoke setup link', exact: true })
      .click();
    await expect(setupPanel).toContainText('No setup link is active.');
    await stranger.goto(revokedLink);
    await stranger.getByRole('button', { name: 'Continue', exact: true }).click();
    await expect(stranger.getByRole('alert')).toHaveText(
      'This recovery code has expired or was already used.',
    );

    await setupPanel.getByRole('button', { name: 'Show new setup link', exact: true }).click();
    await admin
      .getByRole('dialog', { name: 'Show new setup link for ' + pendingName + '?' })
      .getByRole('button', { name: 'Show new setup link', exact: true })
      .click();
    const reissued = admin.getByRole('dialog', { name: 'Setup link for ' + pendingName });
    expect(await reissued.getByLabel('One-time setup link').inputValue()).not.toBe(revokedLink);
    await reissued.getByRole('button', { name: 'Done', exact: true }).click();
    await expect(setupPanel).toContainText('A setup link is active until');

    await admin.getByRole('button', { name: 'Delete account', exact: true }).click();
    await admin
      .getByRole('dialog', { name: 'Delete account for ' + pendingName + '?' })
      .getByRole('button', { name: 'Delete account', exact: true })
      .click();
    await expect(admin.getByRole('heading', { name: 'Users', exact: true })).toBeVisible();

    await admin.getByRole('link', { name: 'Security events', exact: true }).click();
    for (const [action, target] of [
      ['admin.user.create', pendingId],
      ['admin.user.revoke-setup-link', pendingId],
      ['admin.user.issue-setup-link', pendingId],
      ['admin.user.delete', pendingId],
    ]) {
      await admin.getByLabel('Action', { exact: true }).fill(action);
      await admin.getByLabel('Target ID', { exact: true }).fill(target);
      await admin.getByRole('button', { name: 'Apply filters', exact: true }).click();
      await expect(admin.locator('.audit-event')).toHaveCount(1);
      await expect(admin.locator('.audit-event').getByText(action, { exact: true })).toBeVisible();
    }
  } finally {
    await ownerContext.close();
    await strangerContext.close();
  }
});

test('a member edits names inline and sees them in account settings after reopening', async ({
  page,
}) => {
  test.skip(
    Boolean(process.env.E2E_SETUP || process.env.E2E_EXISTING_SERVER) ||
      process.env.E2E_REGISTRATIONS === 'false',
  );
  await page.setExtraHTTPHeaders({ 'x-forwarded-for': '192.0.2.87' });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/register');
  await page.getByLabel('Display name', { exact: true }).fill('Name fixture');
  await page.getByLabel('Email address', { exact: true }).fill(syntheticEmail());
  await page.getByLabel('Password', { exact: true }).fill(oldPassword);
  await page.getByRole('button', { name: 'Create account', exact: true }).click();
  await page.getByRole('button', { name: 'Continue', exact: true }).click();
  await page.goto('/account');
  const account = page.getByRole('region', { name: 'Your account', exact: true });
  await account.getByRole('button', { name: 'Change display name' }).click();
  await account.getByLabel('Display name', { exact: true }).fill('Renamed member');
  await account.getByRole('button', { name: 'Save name' }).click();
  await expect(account.getByRole('heading', { name: 'Renamed member' })).toBeVisible();
  await account.getByRole('button', { name: 'Change username' }).click();
  const field = account.getByLabel('Username', { exact: true });
  await field.fill('E2E_INSTANCE_ADMIN');
  await account.getByRole('button', { name: 'Save name' }).click();
  await expect(account.getByRole('alert')).toHaveText('That username is taken.');
  const username = 'member_' + randomUUID().slice(0, 8);
  await field.fill(username);
  await account.getByRole('button', { name: 'Save name' }).click();
  await expect(account.getByLabel('Your sign-in username', { exact: true })).toHaveValue(username);
  await page.evaluate(() => {
    localStorage.setItem('cswatch.language', 'fr');
    localStorage.setItem('theme', 'light');
  });
  await page.reload();
  const french = page.getByRole('region', { name: 'Votre compte', exact: true });
  await expect(french.getByRole('heading', { name: 'Renamed member' })).toBeVisible();
  await expect(french.getByLabel('Votre nom d’utilisateur de connexion')).toHaveValue(username);
  await french.getByRole('button', { name: 'Modifier le nom d’utilisateur' }).click();
  await expect(french.getByRole('button', { name: 'Enregistrer le nom' })).toBeInViewport();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});
