-- 021: The buyer's receipt link goes straight to the buyer's email.
--
-- Before this, the exporter asked the API for a receipt link and got the
-- token back — so the exporter could open the link and "confirm" its own
-- shipment as the foreign buyer. Now the server emails the link to the
-- address the exporter names and only stores the token's SHA-256 digest
-- (same reasoning as invitations, migration 010). Each invitation:
--   • works for one confirmation, then is spent;
--   • can be revoked, and re-sent (re-sending revokes the old one and mails
--     a new token to the same address);
--   • at most one is open per lot.
--
-- The exporter can still type an address it controls itself. That is made
-- harder to hide, not impossible: the buyer's email domain becomes a claim of
-- the receipt event, and a domain shared with a member of the workspace
-- raises RECEIPT_EMAIL_MATCHES_TENANT. Ruling it out needs the buyer's own
-- signing key or a verified GS1 GLN — out of scope until signatures.

CREATE TABLE receipt_invitations (
  id                 UUID PRIMARY KEY,
  tenant_id          UUID NOT NULL,
  batch_id           UUID NOT NULL,
  importer_actor_id  UUID NOT NULL,
  email              TEXT NOT NULL CHECK (length(email) BETWEEN 3 AND 254 AND email ~ '^[^@\s<>(),;"]+@[^@\s<>(),;"]+$'),
  token_hash         CHAR(64) NOT NULL UNIQUE CHECK (token_hash ~ '^[0-9a-f]{64}$'),
  created_by         UUID NOT NULL,
  created_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at         TIMESTAMPTZ NOT NULL,
  used_at            TIMESTAMPTZ,
  receipt_event_id   UUID,
  revoked_at         TIMESTAMPTZ,
  FOREIGN KEY (batch_id, tenant_id)          REFERENCES batches (id, tenant_id),
  FOREIGN KEY (importer_actor_id, tenant_id) REFERENCES actors (id, tenant_id),
  FOREIGN KEY (created_by, tenant_id)        REFERENCES actors (id, tenant_id),
  FOREIGN KEY (receipt_event_id, tenant_id)  REFERENCES trace_events (id, tenant_id),
  CONSTRAINT receipt_invitations_expiry CHECK (expires_at > created_at),
  CONSTRAINT receipt_invitations_used_complete CHECK ((used_at IS NULL) = (receipt_event_id IS NULL)),
  CONSTRAINT receipt_invitations_used_or_revoked CHECK (used_at IS NULL OR revoked_at IS NULL)
);

CREATE UNIQUE INDEX uq_receipt_invitations_open ON receipt_invitations (batch_id) WHERE used_at IS NULL AND revoked_at IS NULL;
CREATE INDEX idx_receipt_invitations_batch ON receipt_invitations (batch_id, created_at DESC);

-- Written once; then spent once or revoked once.
CREATE FUNCTION receipt_invitations_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.used_at IS NOT NULL OR OLD.revoked_at IS NOT NULL THEN
    RAISE EXCEPTION 'receipt invitation %: already closed', OLD.id USING ERRCODE = 'check_violation';
  END IF;
  IF (NEW.tenant_id, NEW.batch_id, NEW.importer_actor_id, NEW.email, NEW.token_hash, NEW.created_by, NEW.created_at, NEW.expires_at)
     IS DISTINCT FROM
     (OLD.tenant_id, OLD.batch_id, OLD.importer_actor_id, OLD.email, OLD.token_hash, OLD.created_by, OLD.created_at, OLD.expires_at) THEN
    RAISE EXCEPTION 'receipt invitation %: only its use or revocation may be recorded', OLD.id USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER receipt_invitations_guard BEFORE UPDATE ON receipt_invitations
  FOR EACH ROW EXECUTE FUNCTION receipt_invitations_guard();
CREATE TRIGGER receipt_invitations_no_delete BEFORE DELETE ON receipt_invitations
  FOR EACH ROW EXECUTE FUNCTION forbid_mutation();

-- ── Alert: the buyer's email looks like the workspace's own ─────────────────
ALTER TABLE anomalies DROP CONSTRAINT anomalies_type_check;
ALTER TABLE anomalies ADD CONSTRAINT anomalies_type_check CHECK (type IN (
  'STAGE_SKIPPED', 'DUPLICATE_STAGE', 'OUT_OF_ORDER', 'CHAIN_TAMPERED', 'MASS_BALANCE_VIOLATION',
  'QUANTITY_DISCREPANCY',   -- received less than was sent, beyond the product's tolerance
  'LATE_ENTRY',             -- recorded long after it happened
  'RECALL_INVESTIGATION',   -- a related lot (upstream or sibling) was recalled
  'QC_CONDITION',           -- passed inspection on conditions that must still be met
  'CONFLICT_OF_INTEREST',   -- inspected by the same organization that processed the lot
  'RECEIPT_EMAIL_MATCHES_TENANT' -- the buyer confirmed from an email address/domain of the workspace itself
));

-- ── Privileges + row-level security ─────────────────────────────────────────
GRANT SELECT, INSERT ON receipt_invitations TO tracechain_app;
GRANT UPDATE (used_at, receipt_event_id, revoked_at) ON receipt_invitations TO tracechain_app;

ALTER TABLE receipt_invitations ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON receipt_invitations
  USING (tenant_id = app_current_tenant()) WITH CHECK (tenant_id = app_current_tenant());
