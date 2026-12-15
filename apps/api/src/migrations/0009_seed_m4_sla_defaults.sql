INSERT INTO "sla_level" ("name", "active", "created_at", "created_by", "updated_at", "updated_by")
VALUES
  ('Service Level A', true, now(), NULL, now(), NULL),
  ('Service Level B', true, now(), NULL, now(), NULL),
  ('Service Level C', true, now(), NULL, now(), NULL),
  ('Service Level D', true, now(), NULL, now(), NULL)
ON CONFLICT (lower("name")) DO NOTHING;
--> statement-breakpoint
INSERT INTO "work_calendar" (
  "customer_id",
  "station_id",
  "weekday_start",
  "weekday_end",
  "saturday_start",
  "saturday_end",
  "sunday_start",
  "sunday_end",
  "timezone",
  "version",
  "effective_from",
  "created_at",
  "created_by",
  "updated_at",
  "updated_by"
)
VALUES (
  NULL,
  NULL,
  '08:30',
  '18:00',
  '08:30',
  '12:00',
  NULL,
  NULL,
  '+07:00',
  1,
  '2000-01-01T00:00:00+07:00'::timestamptz,
  now(),
  NULL,
  now(),
  NULL
)
ON CONFLICT ("customer_id", "station_id", "version") DO NOTHING;
