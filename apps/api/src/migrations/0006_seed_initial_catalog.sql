INSERT INTO "catalog" ("group", "code", "parent_code", "label_vi", "label_en", "sort", "active", "created_at", "created_by", "updated_at", "updated_by")
VALUES
  ('EQUIPMENT_STATUS', 'IN_USE', NULL, 'Đang sử dụng', 'In Use', 1, true, now(), NULL, now(), NULL),
  ('EQUIPMENT_STATUS', 'TO_BE_INSTALLED', NULL, 'Chờ lắp đặt', 'To be installed', 2, true, now(), NULL, now(), NULL),
  ('EQUIPMENT_STATUS', 'SUSPENDED_SERVICE', NULL, 'Tạm ngừng dịch vụ', 'Suspended Service', 3, true, now(), NULL, now(), NULL),
  ('EQUIPMENT_STATUS', 'SCRAPPED', NULL, 'Đã thanh lý', 'Scrapped', 4, true, now(), NULL, now(), NULL),
  ('EQUIPMENT_STATUS', 'RETURNED_BACK', NULL, 'Đã trả lại', 'Returned Back', 5, true, now(), NULL, now(), NULL),
  ('EQUIPMENT_STATUS', 'DEMO', NULL, 'DEMO', 'DEMO', 6, true, now(), NULL, now(), NULL),
  ('EQUIPMENT_STATUS', 'PILOT', NULL, 'PILOT', 'PILOT', 7, true, now(), NULL, now(), NULL),
  ('EQUIPMENT_STATUS', 'TEST', NULL, 'TEST', 'TEST', 8, true, now(), NULL, now(), NULL),
  ('SERVICE_STATUS', 'IN_SERVICE', NULL, 'Đang phục vụ', 'In Service', 1, true, now(), NULL, now(), NULL),
  ('SERVICE_STATUS', 'OUT_OF_SERVICE', NULL, 'Ngừng phục vụ', 'Out of Service', 2, true, now(), NULL, now(), NULL),
  ('BRANCH_TYPE', 'ONSITE', NULL, 'Tại chi nhánh', 'Onsite', 1, true, now(), NULL, now(), NULL),
  ('BRANCH_TYPE', 'OFFSITE', NULL, 'Ngoài chi nhánh', 'Offsite', 2, true, now(), NULL, now(), NULL),
  ('BRANCH_TYPE', 'TEST', NULL, 'Thử nghiệm', 'TEST', 3, true, now(), NULL, now(), NULL),
  ('GENDER', 'MALE', NULL, 'Nam', 'Male', 1, true, now(), NULL, now(), NULL),
  ('GENDER', 'FEMALE', NULL, 'Nữ', 'Female', 2, true, now(), NULL, now(), NULL),
  ('OS', 'WIN_XP', NULL, 'Windows XP', 'Windows XP', 1, true, now(), NULL, now(), NULL),
  ('OS', 'WIN_2000', NULL, 'Windows 2000', 'Windows 2000', 2, true, now(), NULL, now(), NULL),
  ('OS', 'WIN_NT', NULL, 'Windows NT', 'Windows NT', 3, true, now(), NULL, now(), NULL),
  ('OS', 'WIN_XPE', NULL, 'Windows XPE', 'Windows XPE', 4, true, now(), NULL, now(), NULL),
  ('OS', 'WIN_7', NULL, 'Windows 7', 'Windows 7', 5, true, now(), NULL, now(), NULL),
  ('OS', 'WIN_10', NULL, 'Windows 10', 'Windows 10', 6, true, now(), NULL, now(), NULL)
ON CONFLICT ("group", lower("code")) DO NOTHING;
