CREATE TABLE research_alternatives (
  id TEXT PRIMARY KEY NOT NULL,
  research_version_id TEXT NOT NULL REFERENCES research_versions(id) ON DELETE CASCADE,
  position INTEGER NOT NULL CHECK (position >= 0),
  title TEXT NOT NULL,
  image_object_key TEXT,
  image_content_type TEXT,
  image_size INTEGER CHECK (image_size IS NULL OR image_size BETWEEN 1 AND 5242880),
  image_sha256 TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (research_version_id, title),
  UNIQUE (research_version_id, id)
);

CREATE INDEX idx_research_alternatives_version_position ON research_alternatives(research_version_id, position);

INSERT INTO research_alternatives (id, research_version_id, position, title, created_at, updated_at)
SELECT lower(hex(randomblob(16))), research_version_id, MIN(position), title, MIN(created_at), MIN(created_at)
FROM hierarchy_nodes
WHERE node_type = 'alternative'
GROUP BY research_version_id, title;

ALTER TABLE hierarchy_nodes ADD COLUMN alternative_id TEXT REFERENCES research_alternatives(id) ON DELETE SET NULL;

UPDATE hierarchy_nodes
SET alternative_id = (
  SELECT a.id FROM research_alternatives a
  WHERE a.research_version_id = hierarchy_nodes.research_version_id
    AND a.title = hierarchy_nodes.title
)
WHERE node_type = 'alternative';

CREATE INDEX idx_hierarchy_nodes_alternative ON hierarchy_nodes(alternative_id);

