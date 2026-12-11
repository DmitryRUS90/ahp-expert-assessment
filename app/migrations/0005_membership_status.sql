ALTER TABLE workspace_memberships ADD COLUMN is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1));
CREATE INDEX idx_workspace_memberships_active ON workspace_memberships(workspace_id, role, is_active, user_id);

