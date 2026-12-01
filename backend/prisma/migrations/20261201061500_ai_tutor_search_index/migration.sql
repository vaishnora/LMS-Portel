CREATE INDEX IF NOT EXISTS "lessons_content_search_idx"
ON "lessons"
USING GIN (to_tsvector('simple', coalesce("content_text", '')));
