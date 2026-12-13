INSERT INTO "role" ("code", "name_vi", "name_en", "created_at", "created_by", "updated_at", "updated_by")
VALUES
  ('ADMIN', 'Quản trị hệ thống', 'Administrator', TIMESTAMPTZ '2026-01-01T00:00:00Z', NULL, TIMESTAMPTZ '2026-01-01T00:00:00Z', NULL),
  ('COORD', 'Điều phối', 'Coordinator', TIMESTAMPTZ '2026-01-01T00:00:00Z', NULL, TIMESTAMPTZ '2026-01-01T00:00:00Z', NULL),
  ('TEAM_LEAD', 'Trưởng nhóm KTV', 'Team Leader', TIMESTAMPTZ '2026-01-01T00:00:00Z', NULL, TIMESTAMPTZ '2026-01-01T00:00:00Z', NULL),
  ('ENG', 'Kỹ thuật viên', 'Service Engineer', TIMESTAMPTZ '2026-01-01T00:00:00Z', NULL, TIMESTAMPTZ '2026-01-01T00:00:00Z', NULL),
  ('CUSTOMER_SIGNER', 'Khách hàng ký xác nhận', 'Customer Signer', TIMESTAMPTZ '2026-01-01T00:00:00Z', NULL, TIMESTAMPTZ '2026-01-01T00:00:00Z', NULL)
ON CONFLICT ("code") DO NOTHING;
--> statement-breakpoint
INSERT INTO "role_permission" ("role_id", "permission", "created_at", "created_by", "updated_at", "updated_by")
SELECT r."id", p."permission", TIMESTAMPTZ '2026-01-01T00:00:00Z', NULL, TIMESTAMPTZ '2026-01-01T00:00:00Z', NULL
FROM "role" r
INNER JOIN (
  VALUES
    ('COORD', 'customer.view'),
    ('COORD', 'contact.manage'),
    ('COORD', 'equipment.view'),
    ('COORD', 'team.view'),
    ('COORD', 'team.manage'),
    ('COORD', 'audit.view'),
    ('TEAM_LEAD', 'team.view')
) AS p("role_code", "permission")
  ON r."code" = p."role_code"
ON CONFLICT ("role_id", "permission") DO NOTHING;
