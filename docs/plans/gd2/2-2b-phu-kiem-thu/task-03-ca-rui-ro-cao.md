# Task 03 – Ca kiểm cho các chỗ hở rủi ro cao

**Đọc trước:** [phần chung](README.md); đặc tả FR-M1-05, FR-M3-03, FR-M5-12, mục 6.2 (phiên bản bản ghi); thiết kế bộ đọc email §13.

## Phạm vi
Chỉ thêm ca kiểm vào `apps/api/test/`. Mã thật sai thì mở issue (P7).

| Tệp | Mẫu có sẵn |
|---|---|
| `jobs/worker.test.ts` | Cách bật worker trong tệp; `boss.test.ts` ca "T02-03 & A" đặt `retry_limit = 0` và chờ bằng `vi.waitFor` |
| `m1/audit.e2e.test.ts` | `m5/email-health.e2e.test.ts` ca T08-12: `vi.spyOn(...).mockImplementationOnce` để thu quyền giữa guard và giao dịch |
| `m3/record-version.e2e.test.ts` | Ca 13V-6 (`importXlsx`, `versionOf`), `staleVersion` |
| `excel/excel-import.test.ts` | Ca vượt 20.000 dòng |

## Tiêu chí đạt

| ID | Ca | Khẳng định | Bỏ gì để đỏ |
|---|---|---|---|
| T03-01 | Worker thật, pg-boss thật, kho tệp luôn lỗi, hết lượt thử | Thư sang `HANG_DOI_TAY`, `LOI_HE_THONG` đúng một lần: một dòng nhật ký hệ thống nếu có, `processed_at` có giá trị; hàng đợi chết không còn việc chờ; thư khác vẫn được xử lý | Bỏ dòng `boss.work(QUEUES.EMAIL_PROCESS_DEAD, …)` ở `worker.ts` |
| T03-02 | Như T03-01 nhưng việc chết được giao hai lần | Kết quả lần đầu giữ nguyên, `processed_at` không đổi | Bỏ điều kiện `state !== 'MOI'` ở `markExhausted` |
| T03-03 | Mất `audit.view` sau guard, trước giao dịch của `GET /audit` | 403 `FORBIDDEN`, thân không có `items`, `total` | Bỏ kiểm `callerPerms` trong giao dịch |
| T03-04 | Mở máy (phiên bản 1), Excel đổi máy đó, rồi lưu biểu mẫu với `base_version` 1 | 409 `STALE_VERSION`, `current_version` 2; dữ liệu là của Excel; không thêm nhật ký cho lần bị từ chối | Bỏ tăng phiên bản khi nhập |
| T03-05 | Trên PostgreSQL: giao dịch nhập đang giữ khóa máy, biểu mẫu gửi vào lúc đó | Biểu mẫu chờ, rồi 409; không 500 | Đọc phiên bản trước khi khóa |
| T03-06 | Đúng 20.000 dòng dữ liệu xen dòng trống; 20.001 dòng dữ liệu | Nhận đủ 20.000; dòng thứ 20.001 bị từ chối | Đếm cả dòng trống |

**Bẫy:** T03-05 dùng rào khóa của `helpers/writer-verification.ts`, không dùng `setTimeout`. T03-06 kiểm ở hàm đọc tệp, không nhập 20.000 máy vào CSDL. PGlite chỉ có một kết nối: ca hai giao dịch đặt trong `describe.runIf(HAS_POSTGRES)`.

**Bằng chứng:** sáu dòng `FAIL`; tên ca T03-05 trong log job `api-postgres`.
