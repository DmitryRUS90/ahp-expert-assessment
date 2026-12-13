-- Failed (and in-flight) password checks, kept only for the throttling window.
CREATE TABLE login_attempts (
  id TEXT PRIMARY KEY NOT NULL,
  login_key TEXT NOT NULL,
  ip TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE INDEX idx_login_attempts_login ON login_attempts(login_key, created_at);
CREATE INDEX idx_login_attempts_ip ON login_attempts(ip, created_at);
CREATE INDEX idx_login_attempts_created ON login_attempts(created_at);
