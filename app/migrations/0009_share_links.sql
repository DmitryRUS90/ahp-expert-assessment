-- A public read-only link to the published group result of a research; deleting the row revokes it.
CREATE TABLE share_links (
  research_id TEXT PRIMARY KEY REFERENCES researches(id),
  token TEXT NOT NULL UNIQUE,
  created_by TEXT NOT NULL REFERENCES user_accounts(id),
  created_at TEXT NOT NULL
);
