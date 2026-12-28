# Task 10 – Kiểm phiên bản khi sửa nhóm KTV và trạm (khung)

**Đọc trước:** [phần chung](README.md); đặc tả 6.2 (phiên bản bản ghi, dòng "`PUT /me` và `PUT /teams/{id}` không nhận `base_version`"), #134; cách làm của #153.

**Chốt 28/12/2026:** hai người cùng sửa một nhóm hoặc một trạm thì người lưu sau nhận `409 STALE_VERSION`, giữ phần đang nhập, như màn Khách hàng.

- Migration mới: `team.version`, `station.version` (int, mặc định 1, ≥ 1). Thêm dòng vào `apps/api/test/contracts/migrations.lock.json`. Viết sát lúc làm để không đụng số với migration của đợt 2.3.
- `PUT /teams/{id}`, `PUT /stations/{id}` bắt buộc `base_version`; `GET`, `POST`, `PUT` trả `version`. Thứ tự kiểm và cách tăng theo mục 6.2.
- Đổi thành viên, trưởng nhóm, tên, trạng thái của nhóm đều tăng phiên bản nhóm. Việc tăng phiên bản của người dùng khi vào, ra nhóm giữ nguyên.
- `PUT /me` vẫn không nhận `base_version`.
- Sửa đặc tả 6.2, 9.1; màn `AD-02`, `AD-06`; dùng `checkVersionLifecycle`, `checkConcurrentPuts` trong `helpers/record-version.ts`.
- Ca chính: A thêm KTV 1, B (mở trước đó) thêm KTV 2 rồi lưu → B nhận 409, KTV 1 còn trong nhóm.
