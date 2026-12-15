-- One row per expert keeps the calculation snapshot under the D1 limit of 2 000 000 bytes per row.
CREATE TABLE calculation_inputs (
  calculation_run_id TEXT NOT NULL REFERENCES calculation_runs(id) ON DELETE CASCADE,
  assignment_id TEXT NOT NULL REFERENCES expert_assignments(id),
  evaluation_session_id TEXT NOT NULL REFERENCES evaluation_sessions(id),
  responses_json TEXT NOT NULL,
  PRIMARY KEY (calculation_run_id, assignment_id)
);
