import type { Store } from '../../src/db.js';
import { now } from '../../src/db.js';

/** Trusted fixture initialization keeps ordinary account/access tests focused on
 * their boundary. First-run enrollment itself has a separate adversarial suite. */
export function initializeFixture(db: Store) {
  db.run(
    'INSERT INTO users(id,username,password_hash,role,created_at) VALUES(?,?,?,?,?)',
    'fixture-instance-admin',
    'fixture_instance_admin',
    'isolated-fixture-password-marker',
    'admin',
    now(),
  );
}

export function insertFixtureUser(db: Store, id: string, role: 'member' | 'admin' = 'member') {
  db.run(
    'INSERT INTO users(id,username,password_hash,role,created_at) VALUES(?,?,NULL,?,?)',
    id,
    id,
    role,
    now(),
  );
}
