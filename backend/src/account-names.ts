import { z } from 'zod';
import { accountDisplayName, accountName } from './credentials.js';
import type { Store } from './db.js';
import { HttpError } from './errors.js';

export const nameChange = z.discriminatedUnion('action', [
  z.strictObject({
    action: z.literal('change-display-name'),
    name: accountDisplayName,
    expected_name: z.string(),
  }),
  z.strictObject({
    action: z.literal('change-username'),
    name: accountName,
    expected_name: z.string(),
  }),
]);
export type NameChange = z.infer<typeof nameChange>;

/** Called under the same write lock as authorization, session renewal and the audit. */
export function changeName(db: Store, id: string, change: NameChange) {
  const prior = db.one(
    'SELECT username,coalesce(display_name,username) AS display_name FROM users WHERE id=?',
    id,
  )!;
  const username = change.action === 'change-username';
  const previous: string = username ? prior.username : prior.display_name;
  if (previous !== change.expected_name)
    throw new HttpError(409, 'This name changed. Review the current name and try again.');
  if (previous === change.name) return false;
  if (username) {
    if (previous.toLowerCase() === change.name.toLowerCase())
      throw new HttpError(409, 'Choose a different username.');
    if (db.one('SELECT 1 FROM users WHERE username=?', change.name))
      throw new HttpError(409, 'That username is taken.');
    db.run('UPDATE users SET username=? WHERE id=?', change.name, id);
  } else db.run('UPDATE users SET display_name=? WHERE id=?', change.name, id);
  return true;
}

/** Keep the account ID on the main event. Its linked values share its retention lifetime. */
export function auditUsernameValues(db: Store, parent: number, change: NameChange) {
  const event = db.one('SELECT actor,address,scope FROM audit WHERE id=?', parent)!;
  const details = {
    address: event.address,
    administrative: event.scope === 'operator',
    intentId: parent,
  };
  db.audit(event.actor, 'username.previous', { ...details, target: change.expected_name });
  db.audit(event.actor, 'username.new', { ...details, target: change.name });
}
