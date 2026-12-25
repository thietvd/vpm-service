# Task 01 – Xóa thư gốc quá hạn lưu

**Đọc trước:** [phần chung](README.md) K4, K5; đặc tả D29, 11.9; thiết kế bộ đọc email §12.1, §14; [Task 02](../2-1-duong-ong-xu-ly-thu/task-02-tien-trinh-nen.md) và [Task 03](../2-1-duong-ong-xu-ly-thu/task-03-luu-eml.md) đợt 2.1; `SettingsService.get`.

## Phạm vi

| Tệp | Việc |
|---|---|
| `apps/api/src/storage/eml-store.ts`, `s3-blob.ts`, `file-blob.ts`, `apps/api/test/helpers/memory-eml-store.ts` | `delete` |
| `apps/api/src/jobs/job-queue.ts`, `boss.service.ts` | Hàng đợi `email.retention`, `workTick`, `scheduleDaily` |
| `apps/api/src/modules/m5-tickets/email/email-retention.service.ts` (mới), `email.module.ts`, `apps/api/src/worker.ts` | Việc xóa |
| `email/email-ingest.service.ts` | Xóa tệp vừa lưu khi bước 7 ra `TRUNG_RFC`; thư đã xóa tệp vẫn được tính khi chống trùng |
| `apps/web/src/pages/settings/SettingsPage.tsx`, `settings.json`, `SettingsPage.test.tsx`, `e2e/real/settings.spec.ts` | Câu cảnh báo ở ô thời hạn lưu |
| `email/schema.ts`, `migrations/` | `eml_deleted_at` và check |
| `packages/shared/src/schemas/email.ts`, `email-query.service.ts` | `EmailDetailDto.source_deleted_at: string \| null` |
| `apps/web/src/pages/mailbox/EmailDetailPage.tsx`, `mailbox.json`, `audit.json`, `pages/audit/audit-entities.ts`, `AuditLogPage.test.tsx` | Câu "Thư gốc đã hết hạn lưu"; nhãn `email_retention` |
| `docs/thiet-ke/bo-doc-email.md` §12.1, §12.3, §14 | Cột mới, điều kiện chống trùng, cách xóa |

Không làm: xóa tay một thư; xóa `parsed` hay dòng thư; ẩn danh hóa.

## Hợp đồng riêng

```ts
interface BlobStore { /* put, get như cũ */ delete(key: string): Promise<void> }   // không có tệp → coi là xong
interface EmlStore  { /* put, get như cũ */ delete(key: string): Promise<void> }   // lỗi khác → EmlStoreError('delete')

// QUEUES thêm EMAIL_RETENTION: 'email.retention'
class BossService {
  workTick(queue: typeof QUEUES.EMAIL_RETENTION, handler: () => Promise<void>): Promise<void>;   // không đòi email_id
  scheduleDaily(queue: typeof QUEUES.EMAIL_RETENTION, cron: string): Promise<void>;             // tz 'Asia/Ho_Chi_Minh'
}
export const EMAIL_RETENTION_CRON = '0 2 * * *';
export const RETENTION_BATCH = 200;

class EmailRetentionService {
  /** Trả số thư đã xóa tệp và số thư xóa không được. */
  purge(now?: Date): Promise<{ deleted: number; failed: number }>;
}
```

- Hàng đợi: `retryLimit: 2, retryDelay: 300, expireInSeconds: 3600`, không có hàng đợi chết. Tạo trước khi gọi `schedule`. `updateQueue` như hàng đợi cũ. Mỗi lần khởi động gọi lại `scheduleDaily`.
- `workTick` bọc lỗi như `work` của đợt 2.1: chỉ ném mã.

**`purge`**

1. `months = settings.get('eml_retention_months')`; mốc cắt `cutoff` là `now` lùi `months` tháng theo giờ `+07:00`; ngày không có ở tháng đích thì lấy ngày cuối tháng đó. Tính một lần cho cả lượt.
2. Lặp: đọc tối đa `RETENTION_BATCH` thư có `eml_path` khác null, `received_at < cutoff`, `id > id cuối của lô trước`, xếp theo `id`. Hết thì dừng.
3. Từng thư, **ngoài giao dịch**: `emlStore.delete(eml_path)`. Lỗi → đếm `failed`, sang thư kế tiếp, không ghi gì.
4. Xóa được thì `UPDATE … SET eml_path = null, eml_deleted_at = now, updated_at = now WHERE id = … AND eml_path = <giá trị vừa xóa>`. Đúng một dòng bị đổi mới đếm `deleted`.
5. Cuối lượt, khi `deleted + failed > 0`, ghi một dòng nhật ký hệ thống: `entity = 'email_retention'`, `entity_id` là ngày chạy `YYYY-MM-DD` (`+07:00`), `new_value = { cutoff, deleted, failed }`. Có `failed` thì ném `EMAIL_RETENTION_INCOMPLETE` sau khi ghi, để pg-boss thử lại.

- `ingest` lưu tệp ở bước 6 rồi mới thấy trùng ở bước 7 (hai thư cùng `Message-ID` tới cùng lúc) thì tệp đó không có dòng thư nào trỏ tới, `purge` sẽ không bao giờ thấy. Vì vậy bước 7 trả `TRUNG_RFC` thì sau giao dịch gọi `emlStore.delete(khóa vừa lưu)`; lỗi chỉ ghi log mã, kết quả vẫn là `TRUNG_RFC`. **Không** xóa khi kết quả là `DA_CO`: cùng `sourceId` là cùng khóa, tệp đang được dùng.
- Chống trùng ở bước 5 của `ingest` (và khi bước 7 kiểm lại) hiện đòi thư cũ **có `eml_path`**. Đổi thành `eml_path IS NOT NULL OR eml_deleted_at IS NOT NULL`. Nếu không, hộp thư đổi mã thư (đổi `UIDVALIDITY`, đổi nguồn) thì thư đã hết hạn lưu bị tải về lại và xử lý lại.
- Không giữ khóa khách hàng: thư đang được xử lý đúng lúc đó sẽ báo `EML_READ_FAILED` rồi lần sau dừng vì `eml_path` trống. Thư đã 24 tháng tuổi nên chấp nhận.
- Áp dụng cho **mọi** trạng thái, gồm `MOI` của mẫu để `OFF` suốt thời hạn, và `BO_QUA` có tệp.
- Giảm `eml_retention_months` sẽ xóa ngay ở lượt sau, không lấy lại được: màn Cấu hình thêm câu cảnh báo ở ô này. Đặt thành một dòng chú thích riêng dưới ô, như `timezone-readonly-note`; **không** nối vào `description`, vì hai tệp kiểm thử khóa cứng câu "Mặc định: …".

## Tiêu chí đạt

| ID | Ca | Khẳng định | Bỏ gì để đỏ |
|---|---|---|---|
| T01-01 | `now` = 26/12/2028 10:00 `+07:00`, 24 tháng; thư nhận 26/12/2026 09:59:59, 10:00:00, 10:00:01 | Chỉ thư đầu bị xóa tệp | Dùng `<=` |
| T01-02 | `now` = 31/03/2027 00:30 `+07:00`, 1 tháng | `cutoff` = 28/02/2027 00:30 `+07:00` | Tính theo UTC |
| T01-03 | Sau khi xóa | `eml_path` null, `eml_deleted_at` có; `parsed`, `state`, `lifecycle`, `version` giống hệt trước; `EML_STORE.get` khóa cũ lỗi | Quên xóa tệp |
| T01-04 | Kho tệp lỗi ở thư thứ hai trong ba thư | Hai thư kia xong; thư lỗi giữ `eml_path`; nhật ký `deleted: 2, failed: 1`; ném `EMAIL_RETENTION_INCOMPLETE` | Dừng ở lỗi đầu; ghi CSDL trước khi xóa tệp |
| T01-05 | Xóa tệp xong thì câu `UPDATE` lỗi; chạy lại | Lần hai xong, một dòng thư | Coi "không có tệp" là lỗi |
| T01-06 | 401 thư quá hạn, trong đó 200 thư đầu đều lỗi xóa | Vẫn xóa hết 201 thư còn lại, vòng lặp dừng | Đọc lại từ đầu mỗi lô |
| T01-07 | Không có thư quá hạn | 0 dòng nhật ký | – |
| T01-08 | `delete` khóa không có: `S3BlobStore` (máy chủ `node:http`), `FileBlobStore`; khóa `../x` | Không lỗi; không lỗi; lỗi, không xóa gì ngoài thư mục | Bỏ từng xử lý |
| T01-09 | PGlite và PostgreSQL: khởi động hai lần | Một lịch, đúng biểu thức, múi giờ `Asia/Ho_Chi_Minh`; việc gửi tay thì `purge` chạy | – |
| T01-10 | Sau khi xóa: `GET /emails/{id}`, `/source`, `reprocess` | `has_source` sai, `source_deleted_at` có, không có hành động `REPROCESS`; 404; 422 | – |
| T01-11 | Quét lại thư đã xóa tệp | `ingest` trả `DA_CO`, không tải lại | – |
| T01-13 | Thư cùng `Message-ID` với thư đã xóa tệp, khác `sourceId`; làm lại khi thư cũ là `LOI` chưa có tệp | `TRUNG_RFC`, `fetchRaw` 0 lần, không thêm dòng; `DA_LUU` | Giữ điều kiện cũ; bỏ hẳn điều kiện tệp |
| T01-14 | Màn Cấu hình | Có câu cảnh báo dưới ô thời hạn lưu, vi và en; `description` của mọi ô giữ nguyên | – |
| T01-12 | Bước 7 ra `TRUNG_RFC`; bước 7 ra `DA_CO`; `TRUNG_RFC` mà `delete` lỗi | Tệp vừa lưu không còn, tệp của thư đã có còn; tệp còn; vẫn trả `TRUNG_RFC`, không ném | Bỏ lệnh xóa; xóa cả khi `DA_CO` |

## Bẫy

- Máy chủ lùi tháng bằng `Date` theo giờ máy sẽ lệch ngày: đổi sang giờ `+07:00` trước khi lùi.
- `eml_deleted_at` không được làm hỏng câu ghi `ON CONFLICT … WHERE state = 'LOI' AND eml_path IS NULL` của `ingest`: dòng `LOI` không bao giờ có tệp nên hai nhóm không giao nhau; thêm ca nếu mã thực tế khác.

## Bằng chứng trong PR

Dòng `FAIL` của T01-01 đến 06, 08, 12, 13; nội dung migration; job `api-postgres`.
