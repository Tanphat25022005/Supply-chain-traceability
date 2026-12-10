-- 020: Closing an alert takes a reason and is written into the lot's hash chain
-- (docs/SPEC_PHASE1_5.md, follow-up "làm ngay").
--
-- Before this an ADMIN closed an alert with one click: no reason, and the
-- only trace was a row in audit_logs, which is outside the hash chain and
-- never anchored. Now:
--   • a resolution has a kind (EXPLAINED / CORRECTED / FALSE_POSITIVE) and a
--     written reason of at least 20 characters;
--   • the resolution is first appended to the lot's ledger as an
--     ANOMALY_RESOLVED event (hash-chained, anchored like any other), and the
--     alert row points at that event;
--   • a resolved alert can never be reopened or rewritten.
--
-- Alerts resolved before this migration keep resolution = NULL (they were
-- closed without a reason); every new resolution must carry all three fields.

-- ── Ledger: new event kind ──────────────────────────────────────────────────
ALTER TABLE trace_events DROP CONSTRAINT trace_events_kind_check;
ALTER TABLE trace_events ADD CONSTRAINT trace_events_kind_check CHECK (kind IN (
  'OBSERVE',
  -- lineage: the first event of a lot made from other lots
  'MERGE', 'SPLIT', 'TRANSFORM', 'REWORK', 'DOWNGRADE',
  -- custody and status
  'TRANSFER_OUT', 'TRANSFER_ACCEPT', 'TRANSFER_REJECT', 'TRANSFER_CANCEL',
  'HOLD', 'RELEASE', 'RECALL', 'DISPOSE',
  -- an alert on the lot was closed, with its reason
  'ANOMALY_RESOLVED'
));

-- ── Ledger trigger: ANOMALY_RESOLVED may follow a lot's end of life ─────────
CREATE OR REPLACE FUNCTION ledger_append_event() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE
  b RECORD;
  prev_occurred TIMESTAMPTZ;
BEGIN
  SELECT tenant_id, head_hash, event_count, status, workflow_id
    INTO b
    FROM batches
   WHERE id = NEW.batch_id
     FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'ledger: batch % does not exist', NEW.batch_id USING ERRCODE = 'foreign_key_violation';
  END IF;
  IF b.tenant_id <> NEW.tenant_id THEN
    RAISE EXCEPTION 'ledger: event tenant does not match batch tenant' USING ERRCODE = 'check_violation';
  END IF;
  -- Closing an alert says something about the record, not about the goods:
  -- it may be written whatever became of the lot.
  IF b.status = 'DESTROYED' AND NEW.kind <> 'ANOMALY_RESOLVED' THEN
    RAISE EXCEPTION 'ledger: batch % was destroyed, no further events allowed', NEW.batch_id USING ERRCODE = 'check_violation';
  END IF;
  IF b.status = 'RECALLED' AND NEW.kind NOT IN ('DISPOSE', 'ANOMALY_RESOLVED') THEN
    RAISE EXCEPTION 'ledger: batch % is recalled, no further events allowed', NEW.batch_id USING ERRCODE = 'check_violation';
  END IF;
  IF b.status = 'CONSUMED' AND NEW.kind NOT IN ('RECALL', 'ANOMALY_RESOLVED') THEN
    RAISE EXCEPTION 'ledger: batch % has been fully consumed, no further events allowed', NEW.batch_id
      USING ERRCODE = 'check_violation';
  END IF;
  IF workflow_position(b.workflow_id, NEW.stage) IS NULL THEN
    RAISE EXCEPTION 'ledger: stage % is not part of batch %''s workflow', NEW.stage, NEW.batch_id
      USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.sequence_number <> b.event_count THEN
    RAISE EXCEPTION 'ledger: expected sequence_number %, got %', b.event_count, NEW.sequence_number
      USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.prev_hash <> b.head_hash THEN
    RAISE EXCEPTION 'ledger: prev_hash does not match the current head of batch %', NEW.batch_id
      USING ERRCODE = 'check_violation';
  END IF;
  -- What happened later in a lot's life can't have happened before what came earlier.
  IF b.event_count > 0 THEN
    SELECT occurred_at INTO prev_occurred
      FROM trace_events
     WHERE batch_id = NEW.batch_id AND sequence_number = b.event_count - 1;
    IF NEW.occurred_at < prev_occurred THEN
      RAISE EXCEPTION 'ledger: occurred_at % is earlier than the previous event of batch % (%)', NEW.occurred_at, NEW.batch_id, prev_occurred
        USING ERRCODE = 'check_violation';
    END IF;
  END IF;

  UPDATE batches
     SET head_hash = NEW.hash,
         event_count = event_count + 1
   WHERE id = NEW.batch_id;

  RETURN NEW;
END;
$$;

-- ── Alerts: how and why they were closed ────────────────────────────────────
ALTER TABLE anomalies
  ADD COLUMN resolution        TEXT CHECK (resolution IN ('EXPLAINED', 'CORRECTED', 'FALSE_POSITIVE')),
  ADD COLUMN resolution_reason TEXT CHECK (resolution_reason IS NULL OR length(trim(resolution_reason)) BETWEEN 20 AND 1000),
  ADD COLUMN resolve_event_id  UUID;

ALTER TABLE anomalies
  ADD CONSTRAINT anomalies_resolve_event_fkey
    FOREIGN KEY (resolve_event_id, tenant_id) REFERENCES trace_events (id, tenant_id),
  -- All three together, and only on a resolved alert.
  ADD CONSTRAINT anomalies_resolution_complete CHECK (
    (resolution IS NULL AND resolution_reason IS NULL AND resolve_event_id IS NULL)
    OR (resolved AND resolution IS NOT NULL AND resolution_reason IS NOT NULL AND resolve_event_id IS NOT NULL)
  );

CREATE UNIQUE INDEX uq_anomalies_resolve_event ON anomalies (resolve_event_id) WHERE resolve_event_id IS NOT NULL;

-- An alert is raised once and closed once, with its ledger event.
CREATE FUNCTION anomalies_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  e RECORD;
BEGIN
  IF OLD.resolved THEN
    RAISE EXCEPTION 'anomaly %: already resolved', OLD.id USING ERRCODE = 'check_violation';
  END IF;
  IF (NEW.batch_id, NEW.event_id, NEW.type, NEW.severity, NEW.message, NEW.detected_at, NEW.tenant_id)
     IS DISTINCT FROM (OLD.batch_id, OLD.event_id, OLD.type, OLD.severity, OLD.message, OLD.detected_at, OLD.tenant_id) THEN
    RAISE EXCEPTION 'anomaly %: only the resolution may be recorded', OLD.id USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.resolved THEN
    IF NEW.resolve_event_id IS NULL THEN
      RAISE EXCEPTION 'anomaly %: a resolution needs a reason and its ledger event', OLD.id USING ERRCODE = 'check_violation';
    END IF;
    SELECT kind, batch_id, data ->> 'anomalyId' AS anomaly_id INTO e FROM trace_events WHERE id = NEW.resolve_event_id;
    IF NOT FOUND OR e.kind <> 'ANOMALY_RESOLVED' OR e.batch_id <> OLD.batch_id OR e.anomaly_id IS DISTINCT FROM OLD.id::text THEN
      RAISE EXCEPTION 'anomaly %: resolve_event_id must be the ANOMALY_RESOLVED event of this alert', OLD.id
        USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER anomalies_guard BEFORE UPDATE ON anomalies FOR EACH ROW EXECUTE FUNCTION anomalies_guard();
CREATE TRIGGER anomalies_no_delete BEFORE DELETE ON anomalies FOR EACH ROW EXECUTE FUNCTION forbid_mutation();

GRANT UPDATE (resolution, resolution_reason, resolve_event_id) ON anomalies TO tracechain_app;
