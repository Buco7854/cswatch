-- Generated from the Store at 3c2cc24 (v0.1.0), in sqlite_schema creation order.
CREATE TABLE users(
    id TEXT PRIMARY KEY,username TEXT COLLATE NOCASE UNIQUE NOT NULL,password_hash TEXT,
    role TEXT NOT NULL DEFAULT 'member' CHECK(role IN ('member','admin')),
    created_at INTEGER NOT NULL,auth_generation INTEGER NOT NULL DEFAULT 0,
    webauthn_handle TEXT NOT NULL UNIQUE DEFAULT (lower(hex(randomblob(32)))),display_name TEXT,last_active INTEGER,
    email TEXT COLLATE NOCASE,email_verified_at INTEGER,email_revision INTEGER NOT NULL DEFAULT 0,
    profile_required INTEGER NOT NULL DEFAULT 0 CHECK(profile_required IN (0,1)),
    email_verification_required INTEGER NOT NULL DEFAULT 0 CHECK(email_verification_required IN (0,1)),
    setup_pending INTEGER NOT NULL DEFAULT 0 CHECK(setup_pending IN (0,1)),
    CHECK(email_verified_at IS NULL OR email IS NOT NULL),
    CHECK(setup_pending=0 OR password_hash IS NULL)
  );
CREATE UNIQUE INDEX users_email ON users(email) WHERE email IS NOT NULL;
CREATE TABLE identities(provider TEXT NOT NULL,subject TEXT NOT NULL,user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,PRIMARY KEY(provider,subject),UNIQUE(provider,user_id));
CREATE TABLE sessions(
    id TEXT NOT NULL UNIQUE,token_hash TEXT PRIMARY KEY,user_id TEXT REFERENCES users(id) ON DELETE CASCADE,
    csrf TEXT NOT NULL,stage TEXT NOT NULL CHECK(stage IN ('anonymous','challenge','enroll','full')),
    generation INTEGER NOT NULL,created_at INTEGER NOT NULL,last_used_at INTEGER NOT NULL,expires_at INTEGER NOT NULL,
    proof_at INTEGER,proof_kind TEXT CHECK(proof_kind IN ('password','steam','passkey','totp')),
    address TEXT,device TEXT NOT NULL,
    CHECK((stage='anonymous')=(user_id IS NULL)),CHECK((proof_at IS NULL)=(proof_kind IS NULL))
  );
CREATE INDEX sessions_user ON sessions(user_id,last_used_at);
CREATE INDEX sessions_expiry ON sessions(expires_at);
CREATE TABLE session_browser_bindings(
    session_hash TEXT PRIMARY KEY NOT NULL REFERENCES sessions(token_hash) ON DELETE CASCADE,
    browser_hash TEXT NOT NULL
  );
CREATE INDEX session_browser_scope ON session_browser_bindings(browser_hash,session_hash);
CREATE TABLE anonymous_grant_deliveries(
    previous_hash TEXT PRIMARY KEY NOT NULL,
    session_hash TEXT NOT NULL UNIQUE REFERENCES sessions(token_hash) ON DELETE CASCADE,
    expires_at INTEGER NOT NULL
  );
CREATE TABLE guest_sessions(
    owner_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,token_hash TEXT UNIQUE NOT NULL,
    csrf TEXT NOT NULL,expires_at INTEGER NOT NULL,
    browser_session_id TEXT UNIQUE REFERENCES sessions(id) ON DELETE SET NULL,delivery_retry_at INTEGER
  );
CREATE INDEX guest_sessions_expiry ON guest_sessions(expires_at);
CREATE TABLE instance_setup(id INTEGER PRIMARY KEY CHECK(id=1),token_hash TEXT NOT NULL);
CREATE TABLE auth_states(
    token_hash TEXT PRIMARY KEY,user_id TEXT REFERENCES users(id) ON DELETE CASCADE,
    session_hash TEXT NOT NULL,expires_at INTEGER NOT NULL,return_to TEXT NOT NULL,
    purpose TEXT NOT NULL CHECK(purpose IN ('login','link','step-up')),subject TEXT,policy TEXT NOT NULL,
    claimed INTEGER NOT NULL DEFAULT 0 CHECK(claimed IN (0,1))
  );
CREATE INDEX auth_states_session ON auth_states(session_hash);
CREATE TABLE steam_nonces(nonce_hash TEXT PRIMARY KEY,expires_at INTEGER NOT NULL);
CREATE TABLE steam_history(user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,steam_id TEXT NOT NULL,encrypted_code BLOB NOT NULL,cursor TEXT NOT NULL,generation TEXT NOT NULL,needs_codes INTEGER NOT NULL DEFAULT 0);
CREATE TABLE steam_matches(seq INTEGER PRIMARY KEY,user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,match_id TEXT NOT NULL,code TEXT NOT NULL,UNIQUE(user_id,match_id),UNIQUE(user_id,code));
CREATE INDEX steam_matches_user_seq ON steam_matches(user_id,seq);
CREATE TABLE demos(id TEXT PRIMARY KEY,owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,name TEXT NOT NULL,source TEXT NOT NULL,status TEXT NOT NULL,size INTEGER NOT NULL,created_at INTEGER NOT NULL,started_at INTEGER,public INTEGER NOT NULL DEFAULT 0,map TEXT,duration REAL,rounds INTEGER,error TEXT,metadata TEXT,faceit_match_id TEXT,source_ref TEXT,transcription_status TEXT NOT NULL DEFAULT 'disabled',transcription_started_at INTEGER,transcription_job_id TEXT,transcription_bytes INTEGER NOT NULL DEFAULT 0,transcription_artifact TEXT);
CREATE INDEX demos_transcription_queue ON demos(transcription_status,created_at);
CREATE INDEX demos_owner_source ON demos(owner_id,source_ref);
CREATE INDEX demos_queue ON demos(status,created_at);
CREATE TABLE guest_upload_grants(
    demo_id TEXT PRIMARY KEY NOT NULL REFERENCES demos(id) ON DELETE CASCADE,
    original_hash TEXT NOT NULL,
    session_hash TEXT NOT NULL REFERENCES sessions(token_hash) ON DELETE CASCADE,
    expires_at_ms INTEGER NOT NULL
  );
CREATE INDEX guest_upload_grants_session ON guest_upload_grants(session_hash);
CREATE TABLE pending_demo_deletions(id TEXT PRIMARY KEY,size INTEGER NOT NULL,ready_at INTEGER NOT NULL);
CREATE INDEX pending_demo_deletions_ready ON pending_demo_deletions(ready_at,id);
CREATE TABLE shared_demo_visits(user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,demo_id TEXT NOT NULL REFERENCES demos(id) ON DELETE CASCADE,opened_at INTEGER NOT NULL,PRIMARY KEY(user_id,demo_id)) WITHOUT ROWID;
CREATE INDEX shared_demo_visits_recent ON shared_demo_visits(user_id,opened_at);
CREATE INDEX shared_demo_visits_demo ON shared_demo_visits(demo_id);
CREATE TABLE bookmarks(id TEXT PRIMARY KEY,demo_id TEXT NOT NULL REFERENCES demos(id) ON DELETE CASCADE,user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,tick INTEGER NOT NULL,label TEXT NOT NULL);
CREATE TABLE auth_relying_party(id INTEGER PRIMARY KEY CHECK(id=1),hostname TEXT NOT NULL);
CREATE TABLE settings(key TEXT PRIMARY KEY,value INTEGER NOT NULL);
CREATE TABLE rate_limits(key TEXT PRIMARY KEY,count INTEGER NOT NULL,expires_at INTEGER NOT NULL);
CREATE INDEX rate_limits_expiry ON rate_limits(expires_at);
CREATE TABLE audit(id INTEGER PRIMARY KEY,actor TEXT,action TEXT NOT NULL,created_at INTEGER NOT NULL,target TEXT,address TEXT,outcome TEXT NOT NULL CHECK(outcome IN ('success','denied','authorized','unknown')),intent_id INTEGER REFERENCES audit(id) ON DELETE CASCADE,scope TEXT NOT NULL CHECK(scope IN ('operator','account','public')));
CREATE INDEX audit_intent ON audit(intent_id) WHERE intent_id IS NOT NULL;
CREATE TRIGGER audit_retire_intent AFTER DELETE ON audit WHEN OLD.intent_id IS NOT NULL BEGIN
    DELETE FROM audit WHERE id=OLD.intent_id AND outcome='authorized';
  END;
CREATE INDEX audit_expiry ON audit(created_at);
CREATE INDEX audit_outcome ON audit(outcome,scope,id);
CREATE TABLE auth_passkeys(
    id TEXT PRIMARY KEY NOT NULL,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    public_key BLOB NOT NULL,
    counter INTEGER NOT NULL CHECK(counter BETWEEN 0 AND 4294967295),
    device_type TEXT NOT NULL CHECK(device_type IN ('singleDevice','multiDevice')),
    backed_up INTEGER NOT NULL CHECK(backed_up IN (0,1)),
    created_at INTEGER NOT NULL,
    last_used_at INTEGER
  ) STRICT;
CREATE INDEX auth_passkeys_user ON auth_passkeys(user_id);
CREATE TABLE auth_passkey_enrollments(
    session_hash TEXT NOT NULL REFERENCES sessions(token_hash) ON DELETE CASCADE,
    attempt_hash TEXT NOT NULL,
    expires_at INTEGER NOT NULL,
    retain_until INTEGER NOT NULL,
    nonce TEXT,
    challenge_hash TEXT,
    id TEXT,
    name TEXT,
    public_key BLOB,
    counter INTEGER,
    device_type TEXT,
    PRIMARY KEY(session_hash,attempt_hash),
    CHECK((nonce IS NULL)=(challenge_hash IS NULL)),
    CHECK(id IS NULL OR (nonce IS NOT NULL AND name IS NOT NULL AND public_key IS NOT NULL
      AND counter IS NOT NULL AND device_type IS NOT NULL))
  ) STRICT, WITHOUT ROWID;
CREATE INDEX auth_passkey_enrollments_retention ON auth_passkey_enrollments(retain_until);
CREATE TABLE auth_totp(
    user_id TEXT PRIMARY KEY NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    encrypted_secret BLOB NOT NULL,
    last_step INTEGER NOT NULL,
    created_at INTEGER NOT NULL
  ) STRICT;
CREATE TABLE auth_otp_clock(
    user_id TEXT PRIMARY KEY NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    next_at_ms INTEGER NOT NULL,
    last_checked_ms INTEGER NOT NULL DEFAULT 0
  ) STRICT;
CREATE TABLE auth_otp_pacing(
    session_hash TEXT PRIMARY KEY NOT NULL REFERENCES sessions(token_hash) ON DELETE CASCADE,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    address_hash TEXT NOT NULL,
    attempt_id TEXT NOT NULL,
    expires_at_ms INTEGER NOT NULL,
    UNIQUE(user_id,address_hash)
  ) STRICT;
CREATE INDEX auth_otp_pacing_address ON auth_otp_pacing(address_hash);
CREATE INDEX auth_otp_pacing_expiry ON auth_otp_pacing(expires_at_ms);
CREATE TABLE auth_recovery_codes(
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    code_hash TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    PRIMARY KEY(user_id,code_hash)
  ) STRICT, WITHOUT ROWID;
CREATE TABLE auth_passkey_challenges(
    session_hash TEXT NOT NULL REFERENCES sessions(token_hash) ON DELETE CASCADE,
    purpose TEXT NOT NULL CHECK(purpose IN ('login','challenge','step-up')),
    challenge_hash TEXT NOT NULL,
    expires_at INTEGER NOT NULL,
    PRIMARY KEY(session_hash,purpose)
  ) STRICT, WITHOUT ROWID;
CREATE INDEX auth_passkey_challenges_expiry ON auth_passkey_challenges(expires_at);
CREATE TABLE auth_totp_enrollments(
    session_hash TEXT PRIMARY KEY NOT NULL REFERENCES sessions(token_hash) ON DELETE CASCADE,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    enrollment_hash TEXT NOT NULL,
    encrypted_secret BLOB NOT NULL,
    expires_at INTEGER NOT NULL
  ) STRICT;
CREATE INDEX auth_totp_enrollments_expiry ON auth_totp_enrollments(expires_at);
CREATE TABLE password_resets (
    user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    verifier TEXT UNIQUE NOT NULL,
    claim_id TEXT UNIQUE NOT NULL DEFAULT (lower(hex(randomblob(16)))),
    generation INTEGER NOT NULL,
    email_revision INTEGER,
    purpose TEXT NOT NULL DEFAULT 'reset' CHECK(purpose IN ('reset','setup')),
    expires_at INTEGER NOT NULL,
    claimed_by TEXT REFERENCES sessions(id) ON DELETE CASCADE
  );
CREATE UNIQUE INDEX password_resets_claim ON password_resets(claimed_by) WHERE claimed_by IS NOT NULL;
CREATE INDEX password_resets_expiry ON password_resets(expires_at);
CREATE TABLE recovery_receipts (
    browser_id TEXT PRIMARY KEY REFERENCES sessions(id) ON DELETE CASCADE,
    user_id TEXT UNIQUE NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    claim_hash TEXT NOT NULL,
    attempt_hash TEXT NOT NULL,
    purpose TEXT NOT NULL DEFAULT 'reset' CHECK(purpose IN ('reset','setup')),
    generation INTEGER NOT NULL,
    expires_at INTEGER NOT NULL
  );
CREATE INDEX recovery_receipts_expiry ON recovery_receipts(expires_at);
CREATE TABLE email_verifications (
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    verifier TEXT PRIMARY KEY NOT NULL,
    email_revision INTEGER NOT NULL,
    created_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL
  );
CREATE INDEX email_verifications_user ON email_verifications(user_id,created_at);
CREATE INDEX email_verifications_expiry ON email_verifications(expires_at);
CREATE TABLE email_recovery_codes (
    user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    verifier TEXT UNIQUE NOT NULL,
    generation INTEGER NOT NULL,
    email_revision INTEGER NOT NULL,
    expires_at INTEGER NOT NULL
  );
CREATE INDEX email_recovery_codes_expiry ON email_recovery_codes(expires_at);
PRAGMA user_version=11;
