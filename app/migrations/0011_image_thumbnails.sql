-- A small copy of each picture (made in the browser) for the results pages, so 20+ pictures do not weigh tens of megabytes.
ALTER TABLE alternative_images ADD COLUMN thumb BLOB;
