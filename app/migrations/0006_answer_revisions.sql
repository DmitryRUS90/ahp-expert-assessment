-- Optimistic concurrency for questionnaires: every accepted save increments the revision.
ALTER TABLE evaluation_sessions ADD COLUMN revision INTEGER NOT NULL DEFAULT 0;

-- This table never receives rows. Inserting into it is how a D1 batch (one transaction)
-- is aborted when a precondition no longer holds.
CREATE TABLE write_guards (
  ok INTEGER NOT NULL CONSTRAINT write_guard CHECK (ok = 1)
);
