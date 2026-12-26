# Task 03 – Cảnh báo ở `EM-02` và `EM-05`

**Đọc trước:** [phần chung](README.md) K3, K6, K7, câu hỏi Q4; đặc tả 5.7, 11.4; thiết kế bộ đọc email §11, §13; [Task 06](../2-2-man-hinh-email/task-06-man-hang-doi.md), [Task 08](../2-2-man-hinh-email/task-08-giam-sat.md) đợt 2.2; `CalendarsService.resolve`; `packages/sla-engine`.

## Phạm vi

| Tệp | Việc |
|---|---|
| `packages/shared/src/settings.ts` | Hai khóa cấu hình |
| `packages/shared/test/auth-settings.test.ts`, `packages/api-client/test/settings.test.ts`, `apps/api/test/m1/settings.e2e.test.ts`, `pages/settings/{settings-form,SettingsPage,CatalogPage}.test.*` | Kiểm thử khóa cứng danh sách cấu hình: cập nhật theo hai khóa mới |
| Kiểm thử `EmailHealthDto` của đợt 2.2 Task 08; `e2e/real/phan-quyen-gd1.spec.ts` | Theo DTO mới; thêm `GET /emails/queue/alert` vào danh sách đường được gọi nếu màn `EM-02` đã có trong tệp này |
| `packages/shared/src/schemas/email.ts` | DTO dưới đây |
| `apps/api/package.json` | Thêm `@vpm/sla-engine` (`workspace:*`) |
| `apps/api/src/modules/m5-tickets/email/email-alert.service.ts` (mới), `email-health.service.ts`, `emails.controller.ts`, `email-api.module.ts` | Tính cảnh báo |
| `packages/api-client/src/endpoints/mailbox.ts`, `apps/web/src/queries/mailbox.ts` | `getEmailQueueAlert`, `useEmailQueueAlert` |
| `pages/mailbox/EmailQueuePage.tsx`, `EmailHealthPage.tsx`, `mailbox.json` | Hiện cảnh báo |
| `pages/settings/settings-form.ts`, `settings.json`, `e2e/real/settings.spec.ts` | Hai ô cấu hình |
| `docs/dac-ta-he-thong-vpm.md` 9.2 | `GET /emails/queue/alert` |

Không làm: đẩy thông báo; cảnh báo p99 và tỷ lệ hàng đợi (đã có ở đợt 2.2).

## Hợp đồng riêng

```ts
// settings.ts, thêm vào cuối SYSTEM_SETTINGS và systemSettingsPatchSchema
'email.queue_wait_minutes': { schema: z.number().int().min(1).max(1440), default: 15 },
'email.queue_max_waiting':  { schema: z.number().int().min(1).max(1000), default: 10 },

export interface EmailQueueAlertDto {
  waiting: number; over_count: boolean;                 // waiting > email.queue_max_waiting
  longest_wait_ms: number | null; over_wait: boolean;   // giờ làm việc; > email.queue_wait_minutes phút
  max_waiting: number; wait_minutes: number;            // ngưỡng đang dùng, để hiện trong câu báo
}
export type MailConnectionStatus = 'NOT_CONFIGURED' | 'OK' | 'ERROR' | 'STALE';
export interface MailConnectionDto {
  status: MailConnectionStatus;
  last_success_at: string | null; last_error: string | null; last_error_at: string | null; failure_count: number;
}
// EmailHealthDto (đợt 2.2): `connection` đổi từ null thành MailConnectionDto; bỏ `queue.over_limit`; thêm:
//   queue_alert: EmailQueueAlertDto;
//   silence: { last_mail_at: string | null; quiet_ms: number | null; level: 'NONE' | 'WARNING' | 'CRITICAL' };

class EmailAlertService {
  /** scope undefined: mọi thư. Đọc trong tx. */
  queueAlert(tx: Db, scope: UserScope | undefined, now: Date): Promise<EmailQueueAlertDto>;
  connection(tx: Db, now: Date): Promise<MailConnectionDto>;
  silence(tx: Db, now: Date): Promise<EmailHealthDto['silence']>;
}
```

**Hàng đợi.** Thư được tính: `HANG_DOI_TAY`, `manual_edit` null, trong phạm vi. Gom theo (`customer_id`, trạm của máy hiệu lực hoặc null), lấy `received_at` nhỏ nhất của mỗi nhóm; mỗi nhóm gọi `calendars.resolve(customer_id, station_id, now, tx)` một lần rồi `workingMillisBetween(lịch, received_at, now)`. Lấy số lớn nhất. Trong cùng một lịch, thư nhận sớm hơn không bao giờ chờ ít hơn, nên chỉ cần thư sớm nhất của nhóm.

`EmailQueuePage` bỏ cách đếm `total > 10` của đợt 2.2 (và lời gọi `page_size: 1` đi kèm), dùng API này. Tự tải lại mỗi 60 giây khi tab đang mở.

**Kết nối**, xét từ trên xuống:

| Điều kiện | `status` |
|---|---|
| Không có dòng trong `mail_source_state` | `NOT_CONFIGURED` |
| `now − last_started_at` > 10 phút | `STALE`: tiến trình nền đã dừng |
| `last_error` khác null | `ERROR` |
| Còn lại | `OK` |

10 phút là gấp đôi khoảng nghỉ dài nhất của vòng quét (5 phút).

**Lâu không có thư.** Chỉ xét khi đã nối nguồn (`status` khác `NOT_CONFIGURED`), không thì `level = 'NONE'`, `quiet_ms = null`. `last_mail_at` là `received_at` lớn nhất của thư có `template_id` khác null, `state` khác `BO_QUA`. Mốc bắt đầu đếm: giờ **muộn hơn** trong `last_mail_at` và `first_started_at`; thư cũ nạp trước khi nối hộp không được làm báo động ngay lúc vừa nối. `quiet_ms` = `workingMillisBetween` với lịch 08:00–21:00 cả bảy ngày, không ngày lễ. Trên 120 phút: `WARNING`; trên 240 phút: `CRITICAL`.

**Màn `EM-05`:** khối kết nối thay câu "Chưa nối hộp thư"; câu riêng cho từng `status` và từng mã lỗi; mã lạ hiện "Lỗi không rõ". `STALE`, `CRITICAL` màu đỏ; `ERROR`, `WARNING`, `over_wait`, `over_count` màu vàng. **`EM-02`:** `AdminAlert` nêu đúng ngưỡng đang dùng.

## Tiêu chí đạt

Lịch thử: thứ 2–6 `08:30–18:00`, thứ 7 `08:30–12:00`. Giờ `+07:00`.

| ID | Ca | Khẳng định | Bỏ gì để đỏ |
|---|---|---|---|
| T03-01 | Thư nhận 17:50 thứ hai; xét lúc 08:34:59, 08:35:00, 08:35:01 thứ ba | Chưa quá; chưa quá (đúng 15 phút); quá | Dùng giờ đồng hồ; dùng `>=` |
| T03-02 | Hai thư ở hai trạm có lịch khác nhau: thư nhận **sớm hơn** ở trạm đang nghỉ, thư nhận muộn hơn ở trạm đang làm việc | `longest_wait_ms` lấy theo thư thứ hai | Chỉ xét thư cũ nhất toàn hàng đợi |
| T03-03 | Thư chờ xử lý, chưa sửa tay: tự khớp máy; không có máy nhưng thư giao đầu có máy; chưa có máy nào. Hai trạm và khách hàng có lịch khác nhau | Lịch trạm của thư; lịch trạm của thư giao đầu; lịch khách hàng | Chỉ dùng `equipment_id` của thư |
| T03-04 | 10 và 11 thư chờ; thư đã sửa tay; đổi `email.queue_max_waiting` thành 5 | Không, có; không tính; có từ 6 | Viết cứng 10 |
| T03-05 | `COORD` trạm A; trạm B có 11 thư chờ quá giờ | `waiting` 0, không cảnh báo | Bỏ phạm vi |
| T03-06 | 50 thư cùng khách hàng và trạm | `resolve` gọi một lần | Gọi theo từng thư |
| T03-07 | Từng dòng bảng kết nối; `last_started_at` cách đúng 10 phút và 10 phút 1 ms; vừa lỗi vừa quá 10 phút | Đúng bảng; `STALE` thắng `ERROR` | Đảo thứ tự |
| T03-08 | Thư cuối 20:00; xét lúc 21:30, 08:30 hôm sau, 09:00:01, 11:00:01 | `NONE`; `NONE`; `WARNING`; `CRITICAL` | Đếm cả đêm |
| T03-09 | Thư mới nhất là `BO_QUA`; chưa nhận thư nào, nguồn chạy từ 08:00, xét 10:00:01 | Không tính thư đó; `WARNING` | Tính mọi thư |
| T03-14 | Thư mới nhất nhận từ ba ngày trước, nguồn bắt đầu 08:00 hôm nay, xét 09:00 | `NONE` | Chỉ đếm từ `last_mail_at` |
| T03-10 | `GET /emails/queue/alert`: `ENG`; `COORD`; id thư tên `queue` | 403; 200; không rơi vào `:id` | – |
| T03-11 | Màn: từng `status`, từng mức; mã lỗi lạ; 403 khi tự tải lại | Đúng câu, vi và en; không lộ mã; xóa số cũ | – |
| T03-15 | Màn `EM-02`: chỉ `over_wait`; chỉ `over_count`; không cái nào; ngưỡng đã đổi thành 20 phút, 5 thư; tab ẩn quá 60 giây; 403 khi tự tải lại | Đúng câu cho từng ca, đúng ngưỡng mới; không cảnh báo; không gọi thêm; xóa cảnh báo cũ. Không còn lời gọi `page_size: 1` | Chỉ hiện khi quá số thư; viết cứng ngưỡng |
| T03-12 | `[Hồi quy]` Màn Cấu hình | Hai ô mới lưu được; số ô trong ca cũ cập nhật | – |
| T03-13 | 390×844, 360×740 | Không tràn; vùng bấm đủ | – |

## Bẫy

- `resolve` không truyền `tx` sẽ mở giao dịch mới và treo trên PGlite.
- Lịch của máy lấy theo trạm **hiện tại**, đọc ở `now`; lịch đổi giữa lúc chờ thì chấp nhận sai lệch.
- `workingMillisBetween` ném `RangeError` khi lịch sai: lịch của M4 luôn hợp lệ, không bắt lỗi này để che đi.

## Bằng chứng trong PR

Dòng `FAIL` của T03-01 đến 09, 14, 15; ảnh `EM-02`, `EM-05` lúc có cảnh báo.
