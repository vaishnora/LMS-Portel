ALTER TABLE "learning_materials"
ADD COLUMN "ai_content_text" TEXT;

CREATE INDEX "learning_materials_ai_content_text_search_idx"
ON "learning_materials"
USING GIN (to_tsvector('simple', coalesce("ai_content_text", '')));
