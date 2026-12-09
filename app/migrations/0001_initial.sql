CREATE TABLE user_accounts (
  id TEXT PRIMARY KEY NOT NULL,
  login TEXT NOT NULL COLLATE NOCASE UNIQUE,
  display_name TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
  must_change_password INTEGER NOT NULL DEFAULT 0 CHECK (must_change_password IN (0, 1)),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  last_login_at TEXT
);

CREATE TABLE auth_sessions (
  id TEXT PRIMARY KEY NOT NULL,
  user_id TEXT NOT NULL REFERENCES user_accounts(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  revoked_at TEXT
);

CREATE INDEX idx_auth_sessions_user_expiry ON auth_sessions(user_id, expires_at);

CREATE TABLE workspaces (
  id TEXT PRIMARY KEY NOT NULL,
  name TEXT NOT NULL,
  created_by TEXT NOT NULL REFERENCES user_accounts(id),
  created_at TEXT NOT NULL
);

CREATE TABLE workspace_memberships (
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES user_accounts(id) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK (role IN ('admin', 'expert')),
  created_at TEXT NOT NULL,
  PRIMARY KEY (workspace_id, user_id)
);

CREATE INDEX idx_workspace_memberships_user ON workspace_memberships(user_id, workspace_id);

CREATE TABLE researches (
  id TEXT PRIMARY KEY NOT NULL,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id),
  created_by TEXT NOT NULL REFERENCES user_accounts(id),
  title TEXT NOT NULL,
  objective TEXT NOT NULL,
  timezone TEXT NOT NULL,
  opens_at TEXT,
  closes_at TEXT,
  status TEXT NOT NULL CHECK (status IN ('draft', 'scheduled', 'active', 'closed', 'archived')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX idx_researches_workspace_status ON researches(workspace_id, status, updated_at);

CREATE TABLE research_versions (
  id TEXT PRIMARY KEY NOT NULL,
  research_id TEXT NOT NULL REFERENCES researches(id) ON DELETE CASCADE,
  version_number INTEGER NOT NULL CHECK (version_number > 0),
  alternative_method TEXT NOT NULL CHECK (alternative_method IN ('pairwise', 'rating_1_7')),
  algorithm_version TEXT NOT NULL,
  ri_table_version TEXT NOT NULL,
  definition_json TEXT NOT NULL,
  created_by TEXT NOT NULL REFERENCES user_accounts(id),
  created_at TEXT NOT NULL,
  UNIQUE (research_id, version_number),
  UNIQUE (research_id, id)
);

CREATE TABLE hierarchy_nodes (
  id TEXT PRIMARY KEY NOT NULL,
  research_version_id TEXT NOT NULL REFERENCES research_versions(id) ON DELETE CASCADE,
  parent_id TEXT,
  node_type TEXT NOT NULL CHECK (node_type IN ('goal', 'criterion', 'subcriterion', 'alternative')),
  position INTEGER NOT NULL CHECK (position >= 0),
  title TEXT NOT NULL,
  description TEXT,
  rating_anchors_json TEXT,
  created_at TEXT NOT NULL,
  UNIQUE (research_version_id, parent_id, position),
  UNIQUE (research_version_id, id),
  FOREIGN KEY (research_version_id, parent_id) REFERENCES hierarchy_nodes(research_version_id, id)
);

CREATE INDEX idx_hierarchy_nodes_version_parent ON hierarchy_nodes(research_version_id, parent_id, position);
CREATE UNIQUE INDEX idx_hierarchy_nodes_root_position ON hierarchy_nodes(research_version_id, position) WHERE parent_id IS NULL;

CREATE TABLE expert_assignments (
  id TEXT PRIMARY KEY NOT NULL,
  research_id TEXT NOT NULL REFERENCES researches(id) ON DELETE CASCADE,
  research_version_id TEXT NOT NULL,
  expert_id TEXT NOT NULL REFERENCES user_accounts(id),
  status TEXT NOT NULL CHECK (status IN ('invited', 'active', 'submitted', 'expired_incomplete', 'closed_incomplete')),
  invitation_token_hash TEXT UNIQUE,
  assigned_at TEXT NOT NULL,
  deadline_at TEXT,
  submitted_at TEXT,
  closed_at TEXT,
  UNIQUE (research_version_id, expert_id),
  FOREIGN KEY (research_id, research_version_id) REFERENCES research_versions(research_id, id)
);

CREATE INDEX idx_assignments_research_status ON expert_assignments(research_id, status, deadline_at);
CREATE INDEX idx_assignments_expert_status ON expert_assignments(expert_id, status);

CREATE TABLE evaluation_sessions (
  id TEXT PRIMARY KEY NOT NULL,
  assignment_id TEXT NOT NULL REFERENCES expert_assignments(id) ON DELETE CASCADE,
  attempt_number INTEGER NOT NULL CHECK (attempt_number > 0),
  status TEXT NOT NULL CHECK (status IN ('not_started', 'draft', 'submitted', 'reopened', 'closed')),
  started_at TEXT,
  last_saved_at TEXT,
  submitted_at TEXT,
  created_at TEXT NOT NULL,
  UNIQUE (assignment_id, attempt_number)
);

CREATE TABLE judgments (
  id TEXT PRIMARY KEY NOT NULL,
  evaluation_session_id TEXT NOT NULL REFERENCES evaluation_sessions(id) ON DELETE CASCADE,
  response_key TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  revision_number INTEGER NOT NULL CHECK (revision_number > 0),
  updated_at TEXT NOT NULL,
  UNIQUE (evaluation_session_id, response_key)
);

CREATE TABLE judgment_revisions (
  id TEXT PRIMARY KEY NOT NULL,
  judgment_id TEXT NOT NULL REFERENCES judgments(id) ON DELETE CASCADE,
  revision_number INTEGER NOT NULL CHECK (revision_number > 0),
  payload_json TEXT NOT NULL,
  changed_by TEXT NOT NULL REFERENCES user_accounts(id),
  change_reason TEXT,
  created_at TEXT NOT NULL,
  UNIQUE (judgment_id, revision_number)
);

CREATE TABLE calculation_runs (
  id TEXT PRIMARY KEY NOT NULL,
  research_version_id TEXT NOT NULL REFERENCES research_versions(id),
  status TEXT NOT NULL CHECK (status IN ('queued', 'running', 'completed', 'failed')),
  algorithm_version TEXT NOT NULL,
  ri_table_version TEXT NOT NULL,
  input_hash TEXT NOT NULL,
  input_snapshot_json TEXT NOT NULL,
  warnings_json TEXT NOT NULL DEFAULT '[]',
  created_at TEXT NOT NULL,
  completed_at TEXT
);

CREATE TABLE calculation_inclusions (
  calculation_run_id TEXT NOT NULL REFERENCES calculation_runs(id) ON DELETE CASCADE,
  evaluation_session_id TEXT NOT NULL REFERENCES evaluation_sessions(id),
  PRIMARY KEY (calculation_run_id, evaluation_session_id)
);

CREATE TABLE individual_results (
  calculation_run_id TEXT NOT NULL REFERENCES calculation_runs(id) ON DELETE CASCADE,
  assignment_id TEXT NOT NULL REFERENCES expert_assignments(id),
  result_json TEXT NOT NULL,
  PRIMARY KEY (calculation_run_id, assignment_id)
);

CREATE TABLE group_results (
  calculation_run_id TEXT PRIMARY KEY NOT NULL REFERENCES calculation_runs(id) ON DELETE CASCADE,
  result_json TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE publication_states (
  research_id TEXT PRIMARY KEY NOT NULL REFERENCES researches(id) ON DELETE CASCADE,
  calculation_run_id TEXT REFERENCES calculation_runs(id),
  published_at TEXT,
  state TEXT NOT NULL CHECK (state IN ('waiting', 'calculating', 'published', 'recalculating'))
);

CREATE TABLE export_jobs (
  id TEXT PRIMARY KEY NOT NULL,
  calculation_run_id TEXT NOT NULL REFERENCES calculation_runs(id),
  requested_by TEXT NOT NULL REFERENCES user_accounts(id),
  export_type TEXT NOT NULL CHECK (export_type IN ('group_pdf', 'admin_xlsx', 'individual_pdf')),
  status TEXT NOT NULL CHECK (status IN ('queued', 'running', 'ready', 'failed', 'expired')),
  object_key TEXT,
  expires_at TEXT,
  created_at TEXT NOT NULL,
  completed_at TEXT
);

CREATE TABLE audit_events (
  id TEXT PRIMARY KEY NOT NULL,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id),
  research_id TEXT REFERENCES researches(id),
  actor_id TEXT REFERENCES user_accounts(id),
  action TEXT NOT NULL,
  object_type TEXT NOT NULL,
  object_id TEXT,
  details_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL
);

CREATE INDEX idx_audit_events_research_time ON audit_events(research_id, created_at);

CREATE TABLE outbox_events (
  id TEXT PRIMARY KEY NOT NULL,
  event_type TEXT NOT NULL,
  aggregate_id TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'processing', 'processed', 'failed')),
  attempts INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  processed_at TEXT
);

CREATE INDEX idx_outbox_events_status_created ON outbox_events(status, created_at);

