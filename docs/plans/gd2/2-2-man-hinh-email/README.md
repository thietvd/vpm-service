# GĐ2 đợt 2.2 – API và màn hình email: phần chung

> **Đã xong 8/8 task, 28/12/2026** (nhật ký ở #230). Tệp này giữ làm hồ sơ; hành vi hiện tại xem [đặc tả](../../../dac-ta-he-thong-vpm.md) và [thiết kế](../../../thiet-ke/bo-doc-email.md). Đổi sau khi duyệt kế hoạch: thư chưa rõ khách hàng bỏ qua được (#263); cây trạm không đổi trong lúc lệnh ghi đang chạy (#250); chạy lại theo khoảng ngày không tạo việc trùng (#242); ba lệnh ghi ở màn thư dùng chung một khóa cho cả hộp thư (#252).
>
> Mỗi task là một issue. Người làm đọc `AGENTS.md`, tệp này và tệp task của mình. Task 01, 02 đã đối chiếu với mã đợt 2.1 ở `dev` `bfb70e0` (27/12/2026). Task 03, 04 mới vá các chỗ lệch với mã đó; Task 05–08 chưa dò tên hàm. Trưởng nhóm kiểm lại từng cụm với mã mới nhất trước khi giao (quy ước "Ba tầng kế hoạch" ở [mục lục](../../README.md)).

**Mục tiêu:** điều phối viên xem được thư, xử lý được hàng đợi tay; quản trị viên sửa được mẫu, đổi chế độ và theo dõi. Chưa có ticket.

**Căn cứ:** đặc tả 3.3 (hai dòng về email), FR-M5-04, 08, 10, 12, 6.2 (phiên bản bản ghi), 6.6, 9.2 (Email), 10.2 `EM-01`, `02`, `04`, `05`; thiết kế [bo-doc-email.md](../../../thiet-ke/bo-doc-email.md) §10–§14; [khung-crud.md](../../../thiet-ke/giao-dien/khung-crud.md).

## Xong đợt khi

1. `COORD` chỉ thấy thư đúng quy tắc phạm vi (K2), ở cả danh sách, hàng đợi, chi tiết và thư gốc.
2. Hàng đợi: sửa gợi ý, chọn máy, bỏ qua có ghi chú, chạy lại phân tích; mọi thao tác có nhật ký, hai người cùng sửa thì chỉ một người thành công.
3. Bản máy đọc (`parsed`) không đổi khi điều phối viên sửa.
4. Màn xem thư gốc không hiện bảng hộc tiền, không đưa HTML của thư vào trang.
5. Kiểm thử của đợt 2.1 (bộ 70 thư, chuỗi INC) vẫn xanh.
6. `pnpm lint && pnpm typecheck && pnpm build && pnpm test`, e2e và CI xanh.

**Không làm trong đợt này:** tạo ticket, gắn ticket, nhóm `CHO_XAC_NHAN` (GĐ3); cảnh báo quá 15 phút làm việc, trạng thái kết nối hộp thư, xóa thư quá hạn (đợt 2.3); `EM-03` (câu hỏi Q1).

## Quyết định kỹ thuật

| # | Quyết định | Vì sao |
|---|---|---|
| K1 | Hai quyền: `email.handle` (xem thư, xử lý hàng đợi) cho `ADMIN`, `COORD`; `email_template.manage` (mẫu, chế độ, giám sát) cho `ADMIN` | Đúng hai dòng của ma trận 3.3 |
| K2 | **Máy hiệu lực** của thư là giá trị đầu tiên khác trống theo thứ tự: máy chọn tay của thư, máy của thư, máy chọn tay của thư giao đầu, máy của thư giao đầu. Máy chọn tay của một thư **chỉ tính khi thư đó chưa ở `DA_PHAN_TICH`**: chạy lại mà máy đã tự khớp thì theo máy tự khớp. Có máy hiệu lực thì `COORD` chỉ thấy khi trạm hiện tại của máy thuộc phạm vi; không có thì mọi người có `email.handle` thấy | Chủ dự án chốt 25/12/2026. Thư `Arrived`, `Close` không tự khớp máy nên lấy theo thư giao đầu, nếu không điều phối viên trạm khác vẫn đọc được. Thư có bước lạ (`BUOC_TMS_LA`) không vào chuỗi nên tính là chưa khớp máy, kể cả khi trùng mã INC |
| K3 | Bản sửa tay lưu ở cột riêng, không động tới `parsed`, `equipment_id`, chuỗi INC, cảnh báo lặp | Chủ dự án chốt 25/12/2026: 97% tính theo bản máy đọc |
| K4 | Thư đã có bản sửa tay **vẫn ở `HANG_DOI_TAY`**, nằm ở nhóm "Đã sửa", không tính vào số chờ | GĐ2 chưa tạo được ticket nên thư chưa có trạng thái cuối; không thêm mã trạng thái mới |
| K5 | **Chạy lại một thư là gọi thẳng `EmailProcessService.process` trong yêu cầu API**, không qua hàng đợi | Người dùng thấy kết quả ngay; hàm chạy lại bao nhiêu lần cũng được và đã có khóa |
| K6 | Chạy lại cả khoảng ngày thì gửi việc qua pg-boss; API chỉ gửi, không chạy việc | Nhiều thư, phải chạy nền. Cách nối ở Task 04 |
| K7 | Thư gốc trả về dạng **khối chữ và bảng** do máy chủ tách từ HTML; giao diện hiện bằng chữ thường. Bảng không nhận ra thì chỉ báo "đã ẩn" và không gửi nội dung | Không có HTML nên không cần thư viện lọc HTML, không lo mã độc; bảng tiền không rời máy chủ |
| K8 | Sửa mẫu **không cho sửa biểu thức chính quy** ở đợt này | Biểu thức viết sai có thể làm treo tiến trình nền và API. Người gửi, tên cột, chế độ chặn DMARC, cửa sổ lặp thì sửa được (câu hỏi Q3) |
| K9 | Màn bản mẫu (`VITE_MOCK_API=1`) giữ nguyên: `pages/emails`, `endpoints/emails.ts`, `tam/email.ts`, `queries/emails.ts`, `mock/**` không sửa. Màn thật ở `pages/mailbox` | Bản mẫu có ticket giả gắn với thư, đổi theo sẽ kéo cả luồng ticket. GĐ3 bỏ một lần |
| K10 | Không thêm thư viện | Tách bảng dùng `htmlparser2` có sẵn trong `packages/email-parser`; chọn máy dùng `GET /equipment` có sẵn |
| K11 | Ba API xử lý thư trả `{ email: EmailDetailDto \| null }`. `null` nghĩa là **đã ghi xong** nhưng thư vừa rời phạm vi người gọi (máy khớp sang trạm khác) | Trả chi tiết thì lộ thư của trạm khác; trả 404 thì màn tưởng là lỗi và không làm mới danh sách |
| K12 | Nhật ký `email_message` lọc theo phạm vi thư ngay ở điều kiện `WHERE` của `GET /audit` | Chỉ che giá trị thì vẫn lộ số dòng, mã thư, người làm. Cùng cách với nhật ký thiết bị của M3 |

**Ảnh hưởng đến hệ thống:** không thêm gói; API thêm tối đa 2 kết nối CSDL cho pg-boss (tổng tối đa 20 trên 100); mỗi lần xem thư gốc đọc một tệp S3 và tách HTML (đo nháp: 70 thư hết khoảng 200 ms cả đọc MIME, kết quả lớn nhất dưới 2 KB).

## Hợp đồng dùng chung

### Quyền và mã lỗi (`packages/shared`, Task 01)

`PERMISSIONS` thêm `'email.handle'`, `'email_template.manage'` vào cuối. `M5_EMAIL_ERROR_CODES` thêm:

| Mã | HTTP | Khi nào |
|---|---|---|
| `EMAIL_STATE_NOT_ALLOWED` | 422 | Thao tác không hợp với trạng thái hiện tại của thư |
| `EMAIL_EQUIPMENT_INVALID` | 422 | Máy chọn tay không có, ngoài phạm vi, hoặc khác khách hàng của thư. `details.field = 'equipment_id'`, không nói rõ là ca nào |
| `EMAIL_TEMPLATE_OFF` | 422 | Chạy lại khi mẫu đang `OFF` |
| `EMAIL_PROCESS_FAILED` | 503 | Chạy lại bị lỗi; `details.reason` là mã ở `last_error` |
| `EMAIL_SOURCE_UNAVAILABLE` | 503 | Không đọc được tệp thư gốc |
| `JOB_QUEUE_UNAVAILABLE` | 503 | API chưa gửi được việc cho tiến trình nền (Task 04) |

### Schema và DTO (`packages/shared/src/schemas/email.ts`, Task 01)

```ts
export interface ParsedEmailV1 { /* đúng thiết kế §12.2, giá trị viết thẳng; KHÔNG nhập @vpm/email-parser vì gói đó đã phụ thuộc @vpm/shared. apps/api nhập lại từ đây */ }

export interface EmailEquipmentDto {
  id: number; serial_no: string; terminal_no: string | null; equipment_type: string | null;
  station: { id: number; name: string };
}
export interface EmailListItemDto {
  id: number; received_at: string; sender: string; subject: string;
  state: EmailState; reason: SkipReason | ManualQueueReason | null; lifecycle: string | null;
  customer: { id: number; name: string } | null;
  reference_no: string | null; step: string | null; terminal_no: string | null;  // terminal_no lấy từ parsed
  equipment: EmailEquipmentDto | null;                                           // máy hiệu lực (K2)
  equipment_from: 'MANUAL' | 'MAIL' | 'INCIDENT' | null;                         // chọn tay của thư này, máy của thư này, theo thư giao đầu
  has_manual_edit: boolean;
}
export interface EmailManualEditDto {
  equipment: EmailEquipmentDto | null;
  equipment_hidden: boolean;                                       // có chọn máy nhưng máy ngoài phạm vi người xem; khi đó `equipment` là null
  reference_no: string | null; fault_start_time: string | null; fault_description: string | null;
  tower: 'LEFT' | 'RIGHT' | null; contact_name: string | null; contact_phone: string | null;
  edited_by: { id: number; full_name: string } | null; edited_at: string;
}
export const EMAIL_ACTIONS = ['EDIT', 'IGNORE', 'REPROCESS'] as const;
export type EmailAction = (typeof EMAIL_ACTIONS)[number];
export interface EmailDetailDto extends EmailListItemDto {
  header_date: string | null;
  auth_result: { spf: string | null; dkim: string | null; dmarc: string | null } | null;
  has_attachment: boolean | null; has_source: boolean;             // eml_path khác null
  template: { id: number; name: string; version: number | null } | null;
  parsed: ParsedEmailV1 | null;
  manual: EmailManualEditDto | null;
  ignored: { note: string; by: { id: number; full_name: string } | null; at: string } | null;
  retry_count: number; last_error: string | null; processed_at: string | null;
  version: number;
  allowed_actions: EmailAction[];
}

export interface EmailActionResultDto { email: EmailDetailDto | null }   // K11

export const listEmailMessagesQuerySchema;   // pageQuery + state, reason, lifecycle, customer_id, q (1–200), received_from, received_to (YYYY-MM-DD, giờ +07:00, tính cả ngày cuối; from > to → 400)
export const listEmailQueueQuerySchema;      // pageQuery + reason, q, handled: nhận 'true' | 'false', **đổi ra boolean**, thiếu thì false
export function vnDayRange(range: { from: string; to: string }): { from: Date; to: Date };   // đổi ngày +07:00 ra [from, to) UTC; schema giữ chuỗi ngày, service gọi hàm này. `lifecycle`: chuỗi tối đa 40 ký tự, mã lạ thì không có kết quả
export type ListEmailMessagesQuery; export type ListEmailQueueQuery;

export const updateEmailManualSchema;        // strictObject, đủ tám khóa, xem Task 03
export const ignoreEmailSchema;              // strictObject { base_version, note: 1–500 ký tự sau chuẩn hóa }
export type UpdateEmailManualInput; export type IgnoreEmailInput;

export type EmailSourceBlock =
  | { kind: 'text'; lines: string[] }
  | { kind: 'table'; rows: string[][] }
  | { kind: 'hidden_table'; row_count: number };
export interface EmailSourceDto { blocks: EmailSourceBlock[]; truncated: boolean }

export const EMAIL_TEMPLATE_COLUMN_KEYS = ['terminal_no', 'atm_name', 'reference_no', 'contacts', 'step', 'fault_start_time', 'fault_description', 'tower', 'address'] as const;
export type EmailTemplateColumnKey = (typeof EMAIL_TEMPLATE_COLUMN_KEYS)[number];
export interface EmailTemplateDto {
  id: number; customer: { id: number; name: string }; code: string; name: string;
  mode: EmailMode; version: number; definition: EmailTemplateDefinition; updated_at: string;
}
export const updateEmailTemplateSchema;      // strictObject, xem Task 04
export const setEmailTemplateModeSchema;     // strictObject { base_version, mode: EmailMode }
export const reprocessEmailsSchema;          // strictObject { from, to: YYYY-MM-DD, giờ +07:00, tính cả ngày cuối; tối đa 366 ngày }

export interface EmailHealthDto { /* Task 08 */ }
```

Mọi mốc thời gian trả về là ISO 8601 `+07:00` qua `toVnIso`. Kiểu `lifecycle` để `string` vì `Lifecycle` nằm ở `packages/email-parser`, web không nhập gói đó.

### API

| API | Quyền | Task |
|---|---|---|
| `GET /emails`, `GET /emails/queue`, `GET /emails/{id}`, `GET /emails/{id}/source` | `email.handle` | 02 |
| `PUT /emails/{id}/manual`, `POST /emails/{id}/ignore`, `POST /emails/{id}/reprocess` | `email.handle` | 03 |
| `GET /emails/templates`, `GET /emails/templates/{id}`, `PUT /emails/templates/{id}`, `PUT /emails/templates/{id}/mode`, `POST /emails/templates/{id}/reprocess` | `email_template.manage` | 04 |
| `GET /emails/health` | `email_template.manage` | 08 |

- Task 02, 03, 04 đã bổ sung `/source`, `/manual`, `/templates/{id}`, `/templates/{id}/reprocess` vào đặc tả 9.2.
- `GET /emails/queue` ở GĐ2 chỉ trả `HANG_DOI_TAY`. Tham số `state` của đặc tả thêm ở GĐ3 cùng nhóm `CHO_XAC_NHAN`.
- Đường tĩnh trong cùng controller (`queue`) khai trước `:id`. `EmailsController` luôn là phần tử **cuối** của `controllers` trong `EmailApiModule`: Nest đăng ký route theo thứ tự mảng, controller khác đứng sau sẽ bị `GET /emails/:id` bắt mất (mẫu: `m4.module.ts`).

### Cột mới (migration `0017`, Task 01)

Kèm `0018`: cấp `email.handle` cho vai trò `COORD` đã có trong CSDL.

| Bảng | Cột | Kiểu |
|---|---|---|
| `email_message` | `version` | integer, not null, mặc định 1, `>= 1`. **Chỉ thao tác của người mới tăng**; `ingest` và `process` không đổi |
| | `manual_equipment_id` | integer, null, FK `equipment` |
| | `manual_edit` | jsonb, null: `{ v: 1, reference_no, fault_start_time, fault_description, tower, contact_name, contact_phone }` |
| | `manual_edited_by`, `manual_edited_at` | integer FK `user`, timestamptz; null |
| | `ignored_note`, `ignored_by`, `ignored_at` | text, integer FK `user`, timestamptz; null |
| | `first_processed_at` | timestamptz, null. Lần đầu thư có kết quả, không đổi khi chạy lại |

- Check: `manual_edit`, `manual_edited_at` cùng null hoặc cùng khác null; `manual_equipment_id` khác null thì `manual_edit` khác null; `ignored_at`, `ignored_note` cùng null hoặc cùng khác null; `reason = 'TU_CHOI_THU_CONG'` khi và chỉ khi `ignored_at` khác null. Viết hai chiều: `(manual_edit IS NULL) = (manual_edited_at IS NULL)`, `(ignored_at IS NULL) = (ignored_note IS NULL)`, `(reason IS NOT DISTINCT FROM 'TU_CHOI_THU_CONG') = (ignored_at IS NOT NULL)`.
- Chỉ mục: `(received_at DESC, id DESC)`; `(manual_equipment_id)`; `(head_email_id)`.
- Cột mới ghi thêm vào thiết kế §12.1 trong cùng PR.

## Thứ tự khóa khi ghi

Theo đúng thứ tự, ở mọi API ghi của M5:

1. `verifyWriterInTx` (khóa dòng người dùng, phiên, vai trò; đặt `lock_timeout`).
2. Chỉ khi sửa mẫu: `ADVISORY_LOCKS.M5_EMAIL_TEMPLATE_SENDERS = [5002, 0]`.
3. `[5001, customer_id]`.
4. Đọc lại dòng cần sửa, rồi kiểm và ghi.

Tiến trình nền chỉ lấy khóa ở bước 3, không khóa người dùng, nên không khóa chết. Chờ khóa quá hạn trả 429 như các API khác. Ngoại lệ: bước 2 của `reprocess` một thư (Task 03) gọi `process`, và `reprocess` theo khoảng ngày (Task 04) gọi hàm cùng tên của `EmailProcessService`: hai hàm này tự mở giao dịch và không đặt hạn chờ khóa.

## Ràng buộc chung

- Giữ ràng buộc chung của [đợt 2.1](../2-1-duong-ong-xu-ly-thu/README.md#ràng-buộc-chung) và của [đợt 1.4](../../gd1/1-4-giao-dien-quan-tri.md).
- **Thứ tự kiểm ở API ghi** theo đặc tả 6.2: quyền và dữ liệu gửi lên → 404 (không có hoặc ngoài phạm vi, cùng một thông báo) → phiên bản → trạng thái → quy tắc khác → không đổi gì thì trả bản hiện tại.
- Nhật ký thư: `entity = 'email_message'`. Bốn trường `fault_description`, `contact_name`, `contact_phone`, `ignored_note` ghi `'***'` (dùng `secretFields` của `auditDiff`). `version` không ghi.
- Không log tiêu đề, người gửi, nội dung thư, ghi chú.
- Chữ hiển thị ở tệp ngôn ngữ mới `mailbox.json` (vi, en). Màn thật không dùng `email.json` của bản mẫu.
- Màn danh sách và hộp sửa dùng khung: `useScopedQuery`, `runScopedWrite`, `useReloadAck`, `useDeniedQuery`, `ListStates`, `ResponsiveRecords`, `FormModalShell`, `AdminAlert`. Mẫu làm theo: `pages/customers`.
- Khóa Query bắt đầu bằng `['mailbox', …]`, không dùng `['emails', …]` của bản mẫu.

## Mục lục task

| Task | Nội dung | Cần xong trước | Độ khó | Issue |
|---|---|---|---|---|
| [01](task-01-quyen-va-cot.md) | Quyền, schema dùng chung, migration `0017`, nhật ký | 2.1 Task 08 | Vừa (migration, phân quyền) | #228 |
| [02](task-02-api-doc-thu.md) | API đọc: danh sách, hàng đợi, chi tiết, thư gốc; `EmailApiModule` | 01 | Khó (phạm vi, dữ liệu nhạy cảm) | #229 |
| [03](task-03-api-xu-ly.md) | API xử lý: sửa gợi ý, bỏ qua, chạy lại | 02, 04 (`JOB_QUEUE` cho API) | Khó (chuỗi INC, đồng thời) | #246 |
| [04](task-04-api-mau.md) | API mẫu, chế độ, chạy lại theo khoảng ngày | 02 (`EmailApiModule`) | Khó (khóa, hàng đợi) | #235 |
| [05](task-05-man-hop-thu.md) | Màn `EM-01` và chi tiết thư | 02 | Vừa | #236 |
| [06](task-06-man-hang-doi.md) | Màn `EM-02` và ba thao tác | 03, 05 | Khó (hai người cùng sửa) | #252 |
| [07](task-07-man-mau.md) | Màn `EM-04` | 04, 05 | Vừa | #247 |
| [08](task-08-giam-sat.md) | API và màn `EM-05` | 04, 05 | Vừa | #253 |

**Chạy song song được:** 04 và 05 sau 02; 03 sau 04; 07, 08 sau 04 và 05; 06 sau 03 và 05.

**Cụm để rà và giao:** 01, 02 → 04, 05, 03 → 06, 07, 08. Issue theo dõi: #230.

Vì sao 03 chờ 04: `EmailProcessService` của đợt 2.1 cần `JOB_QUEUE` (dùng trong `reprocess`). `AppModule` không được nhập `JobsModule`, nên phải có `JobSenderModule` của Task 04 thì API mới khởi động được.

**Tệp nhiều task cùng sửa:**

| Tệp | Task, theo thứ tự gộp |
|---|---|
| `packages/shared/src/schemas/email.ts` | 01 viết đủ mọi schema và DTO trừ `EmailHealthDto` (08) |
| `apps/api/src/modules/m5-tickets/email/email-api.module.ts` | 02 tạo; 04, 03, 08 thêm service; controller mới đặt trước `EmailsController` |
| `apps/api/src/modules/m5-tickets/email/email.module.ts` (của tiến trình nền) | 03 thêm `EmailChainService` |
| `apps/api/src/modules/m3-equipment/equipment-scope.service.ts` | 01 tạo `inStations`; 02 thêm `findSummariesByIds` |
| `apps/api/test/helpers/test-app.ts` | 02 thêm kho thư trong bộ nhớ; 04 thêm `bossSenderOptions` |
| `apps/api/test/helpers/web-server.ts`, `apps/web/e2e/real/fixture.ts` | 02 thêm lệnh dựng thư; 05 dùng |
| `apps/web/src/queries/preferences.ts` | 05, đủ khóa lọc cho cả `EM-01` và `EM-02` |
| `apps/web/src/routes/management.test.tsx` (danh sách màn, thứ tự menu) | 05, 06, 07, 08, mỗi task đúng dòng của mình |
| `apps/web/e2e/real/phan-quyen-gd1.spec.ts` (menu của `ADMIN`, `COORD`), `quan-tri-gd1.spec.ts` (menu của `COORD`) | 05, 06, 07, 08 (tệp sau chỉ 05, 06), mỗi task thêm đúng nhãn menu của mình |
| `packages/api-client/src/endpoints/mailbox.ts`, `apps/web/src/queries/mailbox.ts` | 05 tạo phần đọc; 06, 07, 08 thêm phần của mình |
| `apps/web/src/i18n/{vi,en}/mailbox.json`, `nav.json` | 05, 06, 07, 08 |
| `apps/web/src/routes/management/mailbox.tsx` | 05 tạo; 06, 07, 08 thêm route |
| `docs/dac-ta-he-thong-vpm.md` mục 9.2 | 02, 03, 04, mỗi task đúng dòng của mình |

Tệp cùng bị sửa bởi các task chạy song song (`mailbox.json`, `queries/mailbox.ts`…): PR gộp sau tự gộp `dev` vào nhánh và chạy lại kiểm thử.

## Giao việc

| Task | Người viết | Người soát | Vì sao effort này |
|---|---|---|---|
| 02, 03, 04, 06 | Theo mốc 04/01/2027 của đợt 2.1, `high` | Codex `gpt-6.3-astra`, `high` | Phạm vi dữ liệu, đồng thời |
| 01 | như trên, `high` | Codex `gpt-6.3-astra`, `high` | Migration và phân quyền |
| 05, 07, 08 | như trên, `high` | Codex `gpt-6.2-sol`, `medium` | Giao diện và e2e, dễ lọt kiểm tra tự động |

Chủ dự án duyệt PR 01 (migration, phân quyền) và 02, 03, 04 (sửa đặc tả hoặc thiết kế).

## Câu hỏi đã chốt

Q1, Q3, Q4, Q5: chủ dự án chốt 27/12/2026 theo đúng cột "Đang viết theo" (#230).

| # | Câu hỏi | Đang viết theo | Ảnh hưởng nếu khác |
|---|---|---|---|
| Q1 | `EM-03`: phần nhập tệp iService cần **một tệp xuất thật đã ẩn danh** (tên cột, kiểu ngày) mới viết được. Phần kiểm tay CRS đã xếp ở đợt 2.3. Có dời cả `EM-03` sang đợt 2.3 không? | Dời | Thêm một task, sau khi có tệp mẫu |
| Q2 | Thư đã sửa tay ở hàng đợi: để ở nhóm "Đã sửa", không tính vào số chờ (K4)? | **Đã chốt 27/12/2026: có** | – |
| Q3 | Tạm không cho sửa biểu thức chính quy và danh sách bước TMS hợp lệ trên màn mẫu (K8)? Đặc tả FR-M5-04 muốn đổi mẫu không cần sửa mã, nên đây là thu hẹp tạm thời | Có | Thêm lớp chạy có giới hạn thời gian |
| Q4 | Chỉ được chọn máy cùng khách hàng với mẫu thư? | Có | Bỏ một điều kiện ở Task 03 |
| Q5 | Chưa có bản vẽ `EM-02`, `04`, `05`. Làm theo mô tả bố cục trong Task 05–08 rồi anh xem trên bản chạy thử? | Có | Vẽ trước, lùi Task 05–08 |

Task 01 không phải chờ câu nào: `updateEmailTemplateSchema` viết theo K8, nếu Q3 đổi thì đợt sau thêm trường. Task 02 chỉ phụ thuộc Q2, đã chốt.

## Phần chưa chạy thử khi viết kế hoạch

- Đã chạy, có ca đỏ khi cố ý bỏ từng điều kiện: hàm tách thư gốc (70 thư mẫu và thư tự dựng, 13 điều kiện), câu lọc phạm vi K2 (bảng rút gọn, PGlite, 8 cách viết sai). Đo thư lớn: 31 MB có tệp đính kèm, cắt còn 5 MB thì đọc trong khoảng 30 ms; HTML 1 triệu ký tự toàn dòng bảng tách trong khoảng 105 ms. Mã nháp trưởng nhóm gửi kèm lời giao Task 02; quy tắc đầy đủ đã ghi ở tệp task, thiếu mã nháp vẫn làm được.
- Đã chạy trên PGlite: gửi việc pg-boss từ một bản chỉ gửi (Task 04).
- Chưa chạy: gửi việc trên PostgreSQL (T04-01 kiểm đầu tiên); tách phần chạy lại chuỗi ở Task 03 (lúc viết kế hoạch chưa có mã Task 08 đợt 2.1, nay đã có); phần web.
