-- The edition check held this download: automatic searches for its book skip this exact release.
ALTER TABLE "download_history" ADD COLUMN "edition_held" BOOLEAN NOT NULL DEFAULT false;
-- An admin imported this download although its running time differs from the one
-- Audible lists: later import attempts of the same download are not checked again.
ALTER TABLE "download_history" ADD COLUMN "edition_accepted" BOOLEAN NOT NULL DEFAULT false;
