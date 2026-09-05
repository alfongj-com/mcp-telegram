-- Offline migration only. Runtime handlers must never create or alter tables.
-- __SCHEMA__ is replaced only with a validated operator-selected identifier.
CREATE SCHEMA "__SCHEMA__";
--> statement-breakpoint
REVOKE ALL ON SCHEMA "__SCHEMA__" FROM PUBLIC;
--> statement-breakpoint
CREATE TABLE "__SCHEMA__".accounts (
  account text PRIMARY KEY CHECK (account IN ('work', 'personal')),
  enabled boolean NOT NULL DEFAULT false
);
--> statement-breakpoint
INSERT INTO "__SCHEMA__".accounts (account) VALUES ('work'), ('personal');
--> statement-breakpoint
CREATE TABLE "__SCHEMA__".proposals (
  account text NOT NULL REFERENCES "__SCHEMA__".accounts(account),
  action_id uuid NOT NULL,
  owner_hash text NOT NULL CHECK (owner_hash ~ '^[0-9a-f]{64}$'),
  client_hash text NOT NULL CHECK (client_hash ~ '^[0-9a-f]{64}$'),
  payload_digest text NOT NULL CHECK (payload_digest ~ '^[0-9a-f]{64}$'),
  payload_ciphertext text CHECK (octet_length(payload_ciphertext) BETWEEN 32 AND 65536),
  state text NOT NULL DEFAULT 'pending' CHECK (state IN ('pending', 'approved', 'declined', 'expired')),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  expires_at timestamptz NOT NULL,
  decided_at timestamptz,
  PRIMARY KEY (account, action_id),
  CHECK (expires_at > created_at AND expires_at <= created_at + interval '10 minutes')
);
--> statement-breakpoint
CREATE INDEX proposals_expiry ON "__SCHEMA__".proposals (expires_at);
--> statement-breakpoint
CREATE INDEX proposals_quota ON "__SCHEMA__".proposals (account, created_at);
--> statement-breakpoint
CREATE TABLE "__SCHEMA__".outbox (
  account text NOT NULL,
  action_id uuid NOT NULL,
  approval_id uuid NOT NULL,
  approver_hash text NOT NULL CHECK (approver_hash ~ '^[0-9a-f]{64}$'),
  receipt_digest text NOT NULL CHECK (receipt_digest ~ '^[0-9a-f]{64}$'),
  receipt_ciphertext text CHECK (octet_length(receipt_ciphertext) BETWEEN 32 AND 65536),
  random_id text NOT NULL CHECK (random_id ~ '^[1-9][0-9]{0,18}$' AND random_id::numeric <= 9223372036854775807),
  state text NOT NULL DEFAULT 'queued' CHECK (state IN ('queued', 'executing', 'sent', 'failed', 'unknown', 'expired')),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  expires_at timestamptz NOT NULL,
  PRIMARY KEY (account, action_id),
  UNIQUE (account, approval_id),
  UNIQUE (account, random_id),
  FOREIGN KEY (account, action_id) REFERENCES "__SCHEMA__".proposals(account, action_id),
  CHECK (expires_at > created_at AND expires_at <= created_at + interval '10 minutes')
);
--> statement-breakpoint
-- All mutators lock the account first, serializing quotas, revocation, and
-- approval per account while permitting work/personal to proceed independently.
CREATE FUNCTION "__SCHEMA__".create_proposal(
  p_account text, p_action uuid, p_owner text, p_client text, p_digest text,
  p_ciphertext text, p_expires timestamptz
) RETURNS boolean LANGUAGE plpgsql SET search_path = pg_catalog AS $$
DECLARE allowed boolean; recent_count integer; pending_count integer;
BEGIN
  SELECT enabled INTO allowed FROM "__SCHEMA__".accounts WHERE account = p_account FOR UPDATE;
  IF allowed IS DISTINCT FROM true THEN RETURN false; END IF;
  SELECT count(*) INTO recent_count FROM "__SCHEMA__".proposals
    WHERE account = p_account AND created_at > clock_timestamp() - interval '1 minute';
  SELECT count(*) INTO pending_count FROM "__SCHEMA__".proposals
    WHERE account = p_account AND state = 'pending' AND expires_at > clock_timestamp();
  IF recent_count >= 6 OR pending_count >= 12 OR p_ciphertext IS NULL THEN RETURN false; END IF;
  INSERT INTO "__SCHEMA__".proposals(account, action_id, owner_hash, client_hash, payload_digest, payload_ciphertext, expires_at)
    VALUES (p_account, p_action, p_owner, p_client, p_digest, p_ciphertext, p_expires);
  RETURN true;
END;
$$;
--> statement-breakpoint
-- A successful decision consumes the immutable proposal and inserts exactly one
-- outbox entry in the SAME transaction. Failure rolls back both changes. Never
-- use ON CONFLICT UPDATE here: an approval cannot replace a prior random_id.
CREATE FUNCTION "__SCHEMA__".approve_proposal(
  p_account text, p_action uuid, p_expected_digest text, p_approval uuid,
  p_approver text, p_receipt_digest text, p_receipt_ciphertext text,
  p_random_id text, p_expires timestamptz
) RETURNS boolean LANGUAGE plpgsql SET search_path = pg_catalog AS $$
DECLARE allowed boolean; proposal "__SCHEMA__".proposals%ROWTYPE;
BEGIN
  SELECT enabled INTO allowed FROM "__SCHEMA__".accounts WHERE account = p_account FOR UPDATE;
  IF allowed IS DISTINCT FROM true THEN RETURN false; END IF;
  SELECT * INTO proposal FROM "__SCHEMA__".proposals
    WHERE account = p_account AND action_id = p_action FOR UPDATE;
  IF NOT FOUND OR proposal.state <> 'pending' OR proposal.expires_at <= clock_timestamp()
    OR p_expected_digest IS NULL OR proposal.payload_digest <> p_expected_digest
    OR p_receipt_ciphertext IS NULL THEN RETURN false; END IF;
  INSERT INTO "__SCHEMA__".outbox(account, action_id, approval_id, approver_hash, receipt_digest, receipt_ciphertext, random_id, expires_at)
    VALUES (p_account, p_action, p_approval, p_approver, p_receipt_digest, p_receipt_ciphertext, p_random_id, p_expires);
  UPDATE "__SCHEMA__".proposals SET state = 'approved', decided_at = clock_timestamp()
    WHERE account = p_account AND action_id = p_action;
  RETURN true;
END;
$$;
--> statement-breakpoint
CREATE FUNCTION "__SCHEMA__".decline_proposal(p_account text, p_action uuid, p_expected_digest text)
RETURNS boolean LANGUAGE plpgsql SET search_path = pg_catalog AS $$
DECLARE allowed boolean;
BEGIN
  SELECT enabled INTO allowed FROM "__SCHEMA__".accounts WHERE account = p_account FOR UPDATE;
  IF allowed IS DISTINCT FROM true THEN RETURN false; END IF;
  UPDATE "__SCHEMA__".proposals SET state = 'declined', decided_at = clock_timestamp()
    WHERE account = p_account AND action_id = p_action AND payload_digest = p_expected_digest
      AND state = 'pending' AND expires_at > clock_timestamp();
  RETURN FOUND;
END;
$$;
--> statement-breakpoint
-- Metadata tombstones remain for seven days; ciphertext disappears five minutes
-- after expiry. This task must be scheduled before live activation. It never
-- retries an executing send: an uncertain outcome is explicitly preserved.
CREATE FUNCTION "__SCHEMA__".purge_expired() RETURNS void
LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
  PERFORM account FROM "__SCHEMA__".accounts ORDER BY account FOR UPDATE;
  UPDATE "__SCHEMA__".proposals SET state = 'expired'
    WHERE state = 'pending' AND expires_at <= clock_timestamp();
  UPDATE "__SCHEMA__".outbox SET state = CASE WHEN state = 'executing' THEN 'unknown' ELSE 'expired' END
    WHERE state IN ('queued', 'executing') AND expires_at <= clock_timestamp();
  UPDATE "__SCHEMA__".outbox SET receipt_ciphertext = NULL
    WHERE expires_at <= clock_timestamp() - interval '5 minutes' AND receipt_ciphertext IS NOT NULL;
  UPDATE "__SCHEMA__".proposals SET payload_ciphertext = NULL
    WHERE expires_at <= clock_timestamp() - interval '5 minutes' AND payload_ciphertext IS NOT NULL;
  DELETE FROM "__SCHEMA__".outbox WHERE expires_at <= clock_timestamp() - interval '7 days';
  -- Approval can extend beyond the original proposal expiry. Preserve its
  -- tombstone until the associated outbox row is independently eligible too.
  DELETE FROM "__SCHEMA__".proposals p WHERE expires_at <= clock_timestamp() - interval '7 days'
    AND NOT EXISTS (SELECT 1 FROM "__SCHEMA__".outbox o WHERE o.account=p.account AND o.action_id=p.action_id);
END;
$$;
--> statement-breakpoint
REVOKE ALL ON ALL TABLES IN SCHEMA "__SCHEMA__" FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA "__SCHEMA__" FROM PUBLIC;
