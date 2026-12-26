# Task 08 – `EM-05`: giám sát hộp thư

**Đọc trước:** [phần chung](README.md); đặc tả FR-M5-12, 11.4; thiết kế bộ đọc email §13.

## Phạm vi

| Tệp | Việc |
|---|---|
| `packages/shared/src/schemas/email.ts` | `EmailHealthDto` |
| `apps/api/src/modules/m5-tickets/email/email-health.service.ts`, `email-health.controller.ts` (mới), `email-api.module.ts` | `GET /emails/health`. Controller mới đặt trước `EmailsController` |
| `packages/api-client/src/endpoints/mailbox.ts`, `apps/web/src/queries/mailbox.ts` | `getEmailHealth`, `useEmailHealth` |
| `apps/web/src/pages/mailbox/EmailHealthPage.tsx`, `routes/management/mailbox.tsx`, `routes/management.test.tsx`, `e2e/real/phan-quyen-gd1.spec.ts`, `mailbox.json`, `nav.json`, `e2e/real/email-health.spec.ts` | Màn `/giam-sat-thu`, menu "Giám sát thư", `order: 104`, quyền `email_template.manage` |

Không làm (đợt 2.3): trạng thái kết nối hộp thư, cảnh báo "không nhận được thư quá 2 giờ", cảnh báo 15 phút làm việc. Màn có chỗ sẵn, ghi "Chưa nối hộp thư".

## Hợp đồng riêng

```ts
export interface EmailHealthDto {
  generated_at: string;
  connection: null;                                   // đợt 2.3
  last_received_at: string | null;
  queue: { waiting: number; oldest_received_at: string | null; edited: number; over_limit: boolean };
  pending: { new_count: number; error_count: number; system_error_count: number };
  last_24h: {
    received: number; skipped: number;
    delay_ms: { sample: number; p50: number | null; p99: number | null; max: number | null };
  };
  templates: { id: number; name: string; mode: EmailMode; processed_24h: number; queued_24h: number; queue_rate: number | null; over_rate: boolean }[];
}
class EmailHealthService { get(caller: WriteCaller, now?: Date): Promise<EmailHealthDto> }
```

| Số | Cách tính |
|---|---|
| `last_received_at` | `MAX(received_at)` của **mọi** dòng `email_message`, kể cả `BO_QUA`: đo việc hộp thư còn nhận được thư |
| `queue.oldest_received_at` | `MIN(received_at)` của riêng nhóm `waiting`; null khi `waiting = 0`. Không tính thư đã sửa tay |
| `queue.waiting`, `edited` | `HANG_DOI_TAY`, chia theo `manual_edit` null hay không |
| `queue.over_limit` | `waiting > 10` |
| `pending.new_count` | `MOI` của mẫu khác `OFF` |
| `pending.error_count` | `LOI` |
| `pending.system_error_count` | `HANG_DOI_TAY`, `LOI_HE_THONG` |
| `last_24h.received`, `skipped` | `received_at` trong `[now − 24 giờ, now]`; `skipped` là `BO_QUA` |
| `delay_ms` | `first_processed_at − received_at` của thư nhận trong 24 giờ, khác `BO_QUA`, đã có `first_processed_at`. `percentile_cont`; làm tròn mili giây; số âm tính là 0 |
| `templates.processed_24h` | Thư của mẫu nhận trong 24 giờ, `state` khác `MOI`, `LOI`, và khác `BO_QUA` trừ `TU_CHOI_THU_CONG` |
| `templates.queued_24h` | Trong số đó: `HANG_DOI_TAY` hoặc `TU_CHOI_THU_CONG` |
| `queue_rate`, `over_rate` | `queued / processed`, null khi `processed = 0`; `over_rate` khi `> 0.05` |

- Đọc trong một giao dịch chỉ đọc; kiểm lại quyền trong giao dịch. Không theo phạm vi trạm: quyền này mặc định chỉ `ADMIN` có, và phản hồi chỉ có số đếm.
- Độ trễ đo từ lúc nhận thư tới kết quả đầu tiên, vì GĐ2 chưa tạo ticket. Vượt 60 giây ở p99, hoặc `max` trên 5 phút thì màn tô cảnh báo.

**Màn:** một hàng ô số (chờ xử lý, thư lỗi, độ trễ p99, thư nhận 24 giờ), khối kết nối, bảng theo mẫu. Bấm "chờ xử lý" mở `/hang-doi-thu`, "thư lỗi" mở `/hop-thu?state=LOI`; chỉ là liên kết khi có `email.handle`. Tự tải lại mỗi 60 giây khi tab đang mở, có nút tải lại và giờ cập nhật.

## Tiêu chí đạt

| ID | Ca | Khẳng định | Bỏ gì để đỏ |
|---|---|---|---|
| T08-01 | CSDL trống | Các số 0, tỷ lệ và độ trễ null, không lỗi chia 0 | Bỏ xử lý 0 |
| T08-02 | Bộ dữ liệu dựng sẵn đủ mọi `state`, thư ở đúng mốc 24 giờ và sớm hơn 1 ms | Đúng từng số viết sẵn trong ca | Đổi từng điều kiện |
| T08-10 | 0 thư chờ, 3 thư đã sửa tay; 2 thư chờ mới hơn 1 thư đã sửa tay; thư mới nhất là `BO_QUA` | `oldest_received_at` null; mốc của thư chờ cũ hơn; `last_received_at` là thư `BO_QUA` | Tính trên cả `HANG_DOI_TAY`; bỏ `BO_QUA` |
| T08-03 | Thư đã xử lý được chạy lại sau 1 giờ | Độ trễ không đổi | Dùng `processed_at` |
| T08-04 | 10 và 11 thư chờ; tỷ lệ 5% và 6% | Sai, đúng; sai, đúng | Dùng `>=` |
| T08-05 | `COORD`; vai trò có `email_template.manage` mà không có `email.handle` | 403; 200 | Đặt controller sau `EmailsController` |
| T08-06 | Màn: tải lần đầu, lỗi khi tự tải lại, 403 khi tự tải lại | Giữ số cũ kèm cảnh báo; xóa số cũ | Giữ số khi 403 |
| T08-07 | Bấm "thư lỗi"; không có `email.handle` | Mở `/hop-thu?state=LOI` (phần lọc đã có T05-12 giữ); chỉ là chữ, không phải liên kết | Bỏ kiểm quyền |
| T08-08 | Tab ẩn | Không gọi thêm | Bỏ điều kiện tab |
| T08-09 | e2e API thật với `seedEmails`; 390×844, 360×740 | Số trên màn khớp API; không tràn | – |

## Bẫy

- `percentile_cont` trả `double precision`, PGlite và `pg` có thể trả chuỗi: đổi sang số, có ca trên cả hai.
- Thư mẫu có `received_at` cũ nên không vào cửa sổ 24 giờ; e2e chỉ so với API, không viết số cứng.

## Bằng chứng trong PR

Dòng `FAIL` của T08-01 đến 04, 06, 07, 08, 10; ảnh màn.
