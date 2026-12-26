WITH granted AS (
  INSERT INTO "role_permission" ("role_id", "permission", "created_at", "created_by", "updated_at", "updated_by")
  SELECT r."id", 'email.handle', now(), NULL, now(), NULL
  FROM "role" r
  WHERE r."code" = 'COORD'
  ON CONFLICT ("role_id", "permission") DO NOTHING
  RETURNING "role_id"
)
UPDATE "role"
SET "version" = "version" + 1, "updated_at" = now(), "updated_by" = NULL
WHERE "id" IN (SELECT "role_id" FROM granted);
