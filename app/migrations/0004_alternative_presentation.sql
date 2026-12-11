ALTER TABLE research_versions ADD COLUMN alternative_presentation TEXT NOT NULL DEFAULT 'text'
  CHECK (alternative_presentation IN ('text', 'image'));

