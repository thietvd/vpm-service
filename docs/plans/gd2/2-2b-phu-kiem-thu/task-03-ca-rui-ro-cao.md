# Task 03 – Ca kiểm cho các chỗ hở rủi ro cao

**Đọc trước:** [phần chung](README.md); đặc tả FR-M1-05, FR-M3-03, FR-M5-12, mục 6.2 (phiên bản bản ghi); thiết kế bộ đọc email §13.

## Phạm vi
Chỉ thêm ca kiểm vào `apps/api/test/`. Mã thật sai thì mở issue (P7).

| Tệp | Mẫu có sẵn |
|---|---|
| `jobs/worker.test.ts` | Cách bật worker trong tệp; `boss.test.ts` ca "T02-03 & A" đặt `retry_limit = 0` và chờ bằng `vi.waitFor` |
| `m1/audit.e2e.test.ts` | Bọc `PermissionGuard.prototype.canActivate` như `contracts/route-policy.test.ts`: gọi guard thật, xong thu quyền rồi mới trả kết quả |
| `m3/record-version.e2e.test.ts` | Ca 13V-6 (`importXlsx`, `versionOf`), `staleVersion` |
| `excel/excel-import.test.ts` | Ca vượt 20.000 dòng |

## Tiêu chí đạt

| ID | Ca | Khẳng định | Bỏ gì để đỏ |
|---|---|---|---|
| T03-01 | Worker thật, pg-boss thật, kho tệp luôn lỗi, hết lượt thử | Thư sang `HANG_DOI_TAY`, `LOI_HE_THONG` `processed_at` có giá trị; hàng đợi chết không còn việc chờ; thư khác vẫn được xử lý | Bỏ dòng `boss.work(QUEUES.EMAIL_PROCESS_DEAD, …)` ở `worker.ts` |
| T03-02 | Việc chết đến trễ cho thư đã `DA_PHAN_TICH`; việc chết đến lần hai cho thư đã `HANG_DOI_TAY` | Trạng thái, lý do và `processed_at` không đổi. Lùi `processed_at` một giờ trong CSDL trước lần hai, so thẳng giá trị CSDL | Bỏ điều kiện `state !== 'MOI'` ở `markExhausted` |
| T03-03 | Mất `audit.view` sau guard, trước giao dịch của `GET /audit` | 403 `FORBIDDEN`, thân không có `items`, `total` | Bỏ kiểm `callerPerms` trong giao dịch |
| T03-04 | Mở máy (phiên bản 1), Excel đổi máy đó, rồi lưu biểu mẫu với `base_version` 1 | 409 `STALE_VERSION`, `current_version` 2; dữ liệu là của Excel; không thêm nhật ký cho lần bị từ chối | Bỏ tăng phiên bản khi nhập |
| T03-05 | Trên PostgreSQL: giao dịch nhập đang giữ khóa máy, biểu mẫu gửi vào lúc đó | Biểu mẫu chờ, rồi 409; không 500 | Bỏ `FOR UPDATE` khi `PUT /equipment/:id` đọc máy |
| T03-06 | Đúng 20.000 dòng dữ liệu xen dòng trống; 20.001 dòng dữ liệu | Nhận đủ 20.000; dòng thứ 20.001 bị từ chối | Đếm cả dòng trống |

**Bẫy:**
- T03-01, T03-02: `boss.start()` ghi lại `retry_limit = 5`, nên đặt `retry_limit = 0` **sau khi** `bootstrapWorker()` xong. `markExhausted` không ghi nhật ký, đừng tìm.
- T03-03: không móc vào `AuditController` sau `app.init()` (không có tác dụng) và không thu quyền trong giao dịch đang mở (PGlite một kết nối sẽ treo).
- T03-05: tệp nhập có hai máy `id1 < id2`. Giao dịch ngoài giữ khóa `id2`; lệnh nhập khóa được `id1` rồi chờ `id2` (thấy bằng `waitForBlockedByPid`); lúc đó gửi `PUT /equipment/:id1`, thấy nó chờ, rồi nhả `id2`. Lệnh nhập và biểu mẫu dùng hai phiên đăng nhập khác nhau. Không dùng `setTimeout`.
- T03-06 kiểm ở hàm đọc tệp, không nhập 20.000 máy vào CSDL.
- PGlite chỉ có một kết nối: ca hai giao dịch đặt trong `describe.runIf(HAS_POSTGRES)`.

**Bằng chứng:** sáu dòng `FAIL`; tên ca T03-05 trong log job `api-postgres`.
