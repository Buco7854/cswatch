import type { Store } from './db.js';
import { now } from './db.js';
import { canOpenDemo } from './ingestion.js';

/** Shared demos remembered per member for the library's "Shared with me" tab. */
export const sharedDemoLimit = 500;

/** Remembers a demo a member opened through sharing; their own demos are not listed. */
export function rememberSharedDemo(db: Store, user: { id: string }, demo: Record<string, any>) {
  if (demo.owner_id === user.id || !canOpenDemo(demo, user)) return;
  db.run(
    `INSERT INTO shared_demo_visits(user_id,demo_id,opened_at) VALUES(?,?,?)
     ON CONFLICT(user_id,demo_id) DO UPDATE SET opened_at=excluded.opened_at`,
    user.id,
    demo.id,
    now(),
  );
  db.run(
    `DELETE FROM shared_demo_visits WHERE user_id=? AND demo_id NOT IN (
       SELECT demo_id FROM shared_demo_visits WHERE user_id=?
       ORDER BY opened_at DESC,demo_id DESC LIMIT ?)`,
    user.id,
    user.id,
    sharedDemoLimit,
  );
}

/** Forgets every member's entry for a demo that is no longer shared. Deleting a demo
 * removes its entries through the foreign key. */
export function forgetSharedDemo(db: Store, demoId: string) {
  db.run('DELETE FROM shared_demo_visits WHERE demo_id=?', demoId);
}
