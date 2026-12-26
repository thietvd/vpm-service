# Task 04 – API kiểm tay kết quả đọc thư

**Đọc trước:** [phần chung](README.md) K8, câu hỏi Q1–Q3, Q5; đặc tả FR-M5-09, D28, D39; thiết kế bộ đọc email §10, §12.2; [phần chung](../2-2-man-hinh-email/README.md) (K2, thứ tự khóa) và [Task 02](../2-2-man-hinh-email/task-02-api-doc-thu.md) đợt 2.2.

## Phạm vi

| Tệp | Việc |
|---|---|
| `packages/shared/src/schemas/email-review.ts` (mới), `index.ts`, `api.ts` | Hằng số, schema, DTO, mã `EMAIL_READING_CHANGED` (409), `EMAIL_REVIEW_RANGE_TOO_LARGE` (422) |
| `apps/web/src/i18n/{vi,en}/errors.json` | Câu cho hai mã trên. Phải cùng PR này, vì có kiểm thử đòi mọi mã đều có câu |
| `apps/api/src/modules/m5-tickets/email/schema.ts`, `migrations/` | Bảng `email_review` |
| `email/email-review.service.ts`, `email-reviews.controller.ts` (mới), `email-api.module.ts` | Ba API. Controller mới đặt trước `EmailsController` |
| `m1-platform/core/audit-diff.ts`, `audit.controller.ts`, `audit.json`, `audit-entities.ts`, `AuditLogPage.test.tsx` | `email_review`: không ghi `version`; `EmailVisibilityService.buildAuditScopeCondition` lọc `email_review` cùng cách với `email_message` (`entity_id` là id thư) |
| `email-visibility.service.ts` | Điều kiện lọc nhật ký ở dòng trên |
| `docs/dac-ta-he-thong-vpm.md` 9.2; `docs/thiet-ke/bo-doc-email.md` §10, §12.1 | API, bảng, cách tính |

Không làm: nhập tệp iService; tự động so với nguồn khác; kiểm thư `Arrived`, `Pending Arrival`, `Close`.

## Hợp đồng riêng

```ts
export const REVIEW_FIELDS = ['reference_no', 'equipment', 'fault_start_time', 'fault_description', 'tower', 'contact', 'lifecycle'] as const;
export type ReviewField = (typeof REVIEW_FIELDS)[number];
export const REQUIRED_REVIEW_FIELDS = ['reference_no', 'equipment', 'fault_start_time', 'fault_description', 'tower'] as const;
export const REVIEW_TARGET = 0.97;
export const REVIEW_LINES = ['CRS', 'VTM', 'CDM'] as const;

export const saveEmailReviewSchema;       // strictObject { base_version: số nguyên >= 0 (0 = chưa kiểm), reading_hash: 64 ký tự hex thường, correct: strictObject đủ 7 khóa boolean, note: 1–500 ký tự hoặc null }
export const listEmailReviewsQuerySchema; // pageQuery + line (mặc định 'CRS'), status ('TODO' | 'DONE' | 'STALE', mặc định 'TODO'), from, to (YYYY-MM-DD, +07:00, tính cả ngày cuối, from <= to, tối đa 366 ngày; bỏ trống cả hai: 7 ngày gần nhất kể cả hôm nay; chỉ có một: 400)
export const emailReviewSummaryQuerySchema;   // line, from, to như trên

export interface EmailReviewItemDto {
  email: EmailListItemDto;
  reading: { reference_no: string | null; equipment: EmailEquipmentDto | null; fault_start_time: string | null; fault_description: string; tower: 'LEFT' | 'RIGHT'; tower_inferred: boolean; contact: { name: string; phone: string; source: 'EMAIL' | 'DANH_BA' } | null; lifecycle: string | null };
  reading_hash: string;
  review: { version: number; stale: boolean; correct: Record<ReviewField, boolean>; note: string | null; reviewed_by: { id: number; full_name: string } | null; reviewed_at: string } | null;
}
export interface EmailReviewSummaryDto {
  line: (typeof REVIEW_LINES)[number]; from: string; to: string;
  total: number; reviewed: number; stale: number; unreviewed: number;      // total = reviewed + stale + unreviewed
  unmatched: number;                                                        // thư giao chưa khớp máy trong kỳ
  unknown_line: number;                                                     // thư giao đã khớp máy nhưng máy chưa gán dòng CRS/VTM/CDM
  fields: { field: ReviewField; required: boolean; correct: number; wrong: number; rate: number | null }[];   // đủ 7, đúng thứ tự
  meets_target: boolean | null;                                             // null khi reviewed = 0
}
export function readingHashInput(r: EmailReviewItemDto['reading']): string;  // xem "Dấu vân tay"

class EmailReviewService {
  list(q: ListEmailReviewsQuery, caller: WriteCaller): Promise<Page<EmailReviewItemDto>>;
  summary(q: EmailReviewSummaryQuery, caller: WriteCaller): Promise<EmailReviewSummaryDto>;
  save(emailId: number, input: SaveEmailReviewInput, caller: WriteCaller): Promise<EmailReviewItemDto>;
}
```

**Bảng `email_review`:** `email_id` (khóa chính, FK `email_message`), `reading_hash` text not null, `correct` jsonb not null, `note` text null, `version` integer not null `>= 1`, `reviewed_by` FK `user`, `reviewed_at`, `created_at`, `updated_at` not null.

**Thư cần kiểm:** `state = 'DA_PHAN_TICH'`; `step` là `Assigned` hoặc `In Progress`; `parsed.enrich.equipment_line` bằng `line`; `received_at` trong khoảng; trong phạm vi người xem. Viết thành một hàm `isReviewable` cho cả ba API; `save` nhận mọi `line` thuộc `REVIEW_LINES`. Dùng **máy do máy đọc khớp** (`equipment_id`), không dùng máy chọn tay, vì đang chấm bản máy đọc.

**`unmatched`:** thư giao trong khoảng và trong phạm vi, `HANG_DOI_TAY` với lý do `KHONG_TIM_THAY_THIET_BI`, `NHIEU_THIET_BI`, `KHAC_KHACH_HANG`. Không biết dòng máy nên đếm chung, không cộng vào tỷ lệ; màn phải hiện số này cạnh tỷ lệ, vì chúng là thư đọc chưa thành công.

**`unknown_line`:** như thư cần kiểm nhưng `parsed.enrich.equipment_line` null. Danh mục khởi tạo còn nhiều loại máy chưa gán dòng; không đếm thì các thư này vắng mặt mà màn vẫn báo đạt. Màn nhắc gán dòng máy ở Danh mục rồi chạy lại thư.

**Dấu vân tay:** SHA-256 hex của `JSON.stringify([1, reference_no, equipment?.id ?? null, fault_start_time, fault_description, tower, tower_inferred, contact && [name, phone, source], lifecycle])`. Số 1 đầu mảng là phiên bản cách tính. `equipment` chỉ góp `id`, không góp tên hay trạm. `fault_start_time` theo ISO UTC. Chuỗi qua `normalize('NFC')`. `STALE` khi `reading_hash` lưu khác dấu vân tay hiện tại. Thư đã kiểm mà không còn thuộc nhóm cần kiểm thì không hiện ở thẻ nào và không đếm vào số nào. Tính ở máy chủ khi đọc; lọc `status` cần dấu vân tay nên đọc tối đa 5 000 thư trong khoảng rồi lọc trong bộ nhớ. `list` và `summary` vượt trần này thì 422 `EMAIL_REVIEW_RANGE_TOO_LARGE`, câu trên màn yêu cầu thu hẹp khoảng ngày.

**`save`**, trong `runAdminTx`: `verifyWriterInTx(…, 'email.handle')` → `requireVisible` → `customer_id` null: `base_version` khác 0 thì 409 `STALE_VERSION`, bằng 0 thì 422 `EMAIL_STATE_NOT_ALLOWED`, **không lấy khóa** → khóa `[5001, customer_id]` → tính lại phạm vi, `requireVisible` lần nữa → `base_version` khác `version` hiện có (chưa có là 0): 409 `STALE_VERSION` → thư không thuộc nhóm cần kiểm: 422 `EMAIL_STATE_NOT_ALLOWED` → `reading_hash` khác dấu vân tay hiện tại: 409 `EMAIL_READING_CHANGED` → giống hệt bản đang lưu và không cũ thì trả bản hiện tại → ghi, `version + 1`, nhật ký `entity = 'email_review'`, `note` ghi `'***'`. `correct` là `jsonb` nên PostgreSQL đổi thứ tự khóa: dựng lại theo `REVIEW_FIELDS` ở cả bản cũ và bản mới trước khi so và ghi nhật ký. Tên người kiểm lấy bằng `UsersService.findNamesByIds` (đợt 2.2 Task 02), gọi với `tx`.

**Tỷ lệ:** chỉ trên thư `reviewed` (có kết quả, không cũ). `rate = correct / (correct + wrong)`, không làm tròn. `meets_target`: **mọi** trường bắt buộc có `rate >= 0.97`. Hiện `rate` làm tròn **xuống** một chữ số thập phân để 96,96% không thành 97%.

## Tiêu chí đạt

| ID | Ca | Khẳng định | Bỏ gì để đỏ |
|---|---|---|---|
| T04-01 | Thư giao CRS, VTM, `Arrived` của CRS, CRS không khớp máy, CRS `BO_QUA`, thư đã khớp máy có `equipment_line` null, hai thư ở biên ngày `+07:00` | Đúng tập id theo `line`; `unmatched` 1, `unknown_line` 1 | Bỏ từng điều kiện |
| T04-02 | `COORD` trạm A, "Tất cả trạm"; thư máy trạm B | Không thấy ở cả ba API; 404 khi lưu; `total`, `unmatched`, `unknown_line` không đếm | Bỏ phạm vi ở từng API |
| T04-03 | Thư `DA_PHAN_TICH` máy đọc ở trạm A, còn bản chọn tay máy ở trạm B | `COORD` của A thấy, của B không (K2 đợt 2.2); `reading.equipment` là máy đọc | Dùng máy chọn tay |
| T04-04 | Lưu lần đầu với `base_version` 0; lưu lại cùng nội dung; sửa một trường | `version` 1; vẫn 1, không thêm nhật ký; 2 | Bỏ so nội dung |
| T04-05 | Hai người cùng lưu lần đầu (PostgreSQL, `advisory-race.ts`) | Một 200, một 409 | Không đọc lại sau khóa |
| T04-06 | Chạy lại thư ra `tower` khác; ra kết quả y hệt; máy đổi trạm | `STALE`, không vào tỷ lệ; vẫn `DONE`; vẫn `DONE` | Bỏ so dấu vân tay; góp trạm vào dấu vân tay |
| T04-07 | Lưu với `reading_hash` cũ; `base_version` cũng cũ; thư đã sang `HANG_DOI_TAY`, `base_version` sai rồi đúng | 409 `EMAIL_READING_CHANGED`, không ghi; 409 `STALE_VERSION`; 409 `STALE_VERSION`, 422 | Bỏ kiểm; đổi thứ tự |
| T04-16 | Lưu thư `Arrived`; thư dòng `EKYC`; thư `equipment_line` null; thư `BO_QUA` không có khách hàng với `base_version` 1 rồi 0 | 422; 422; 422; 409, 422. 0 dòng `email_review`, 0 nhật ký | Bỏ từng điều kiện của `isReviewable`; lấy khóa trước khi xét khách hàng |
| T04-17 | Chỉ sửa ghi chú | Nhật ký không có dòng `correct` | So thẳng `jsonb` |
| T04-14 | Kiểm lại thư đang `STALE` với cùng bảy đáp án | `version` 2, về `DONE` | So nội dung mà quên so dấu vân tay |
| T04-15 | Hiện 96,96% | 96,9%, không phải 97% | Làm tròn thường |
| T04-08 | 100 thư, trường bắt buộc đúng 97, rồi 96; trường `contact` đúng 50 | Đạt; không đạt; không ảnh hưởng | Dùng `>`; tính cả trường không bắt buộc; tính gộp |
| T04-09 | 0 thư đã kiểm | `rate` null, `meets_target` null | Chia cho 0 |
| T04-10 | Thiếu một khóa trong `correct`; khóa lạ; ghi chú 501 ký tự; khoảng 367 ngày; `from` sau `to`; chỉ có `from`; 5 001 thư (hạ giới hạn trong ca thử) ở `list` và `summary` | 400; riêng ca cuối 422 `EMAIL_REVIEW_RANGE_TOO_LARGE` | Bỏ từng quy tắc |
| T04-11 | `ENG`; thiếu CSRF; `GET /emails/reviews` không tham số | 403; 403; 200 | Đặt controller sau `EmailsController` |
| T04-12 | Nhật ký | Không có SĐT, ghi chú; `COORD` trạm A chỉ thấy dòng của thư trong phạm vi, `total` đúng; không có `email.handle` thì 0 dòng | Bỏ `email_review` khỏi điều kiện lọc |
| T04-13 | `parsed`, `manual_edit`, `version` của thư sau khi lưu | Không đổi | – |

## Phần đã chạy thử

26/12/2026, PGlite với bảng rút gọn: 15 ca của nhóm cần kiểm, phạm vi, dấu vân tay, thứ tự lỗi, tỷ lệ đều xanh; 23 cách làm sai đều làm đỏ ca tương ứng. Chưa chạy: hai kết nối thật (T04-05), nhật ký, API, 2 000 thư.

## Bẫy

- `reading.contact` có SĐT: không log, kiểm thử dùng `expectSafe`.
- Dấu vân tay không được tính từ `jsonb` nguyên khối: PostgreSQL đổi thứ tự khóa.
- `reviews` khai trước `:id`.

## Bằng chứng trong PR

Dòng `FAIL` của T04-01 đến 10, 12, 14 đến 17; job `api-postgres`; thời gian `list` với 2 000 thư.
