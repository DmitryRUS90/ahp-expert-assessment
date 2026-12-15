-- Pictures live in D1 (marker 'd1' in image_object_key), so no R2 bucket is needed.
CREATE TABLE alternative_images (
  alternative_id TEXT PRIMARY KEY REFERENCES research_alternatives(id),
  bytes BLOB NOT NULL
);
