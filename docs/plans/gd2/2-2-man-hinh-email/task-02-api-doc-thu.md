# Task 02 – API đọc: danh sách, hàng đợi, chi tiết, thư gốc

**Đọc trước:** [phần chung](README.md) K2, K7, "API"; thiết kế bộ đọc email §12.1 (ai thấy thư nào), §14; `m3-equipment/equipment.service.ts` (`list`, `requireScopedEquipment`), `m3-equipment/equipment-audit-scope.service.ts`.

## Phạm vi

Tệp nằm trong `apps/api/src/modules/m5-tickets/email/` trừ khi ghi khác.

| Tệp | Việc |
|---|---|
| `email-query.service.ts`, `emails.controller.ts` (mới) | Bốn API đọc |
| `email-api.module.ts` (mới), `apps/api/src/app.module.ts` | `EmailApiModule`: nhập `M1`–`M4`, `StorageModule`, `M5AuditScopeModule`; tự khai các service nó cần (`EmailTemplateService`, `EmailQueryService`), **không nhập `EmailModule`** của tiến trình nền vì module đó cần `JOB_QUEUE`; `AppModule` nhập nó |
| `apps/api/src/modules/m3-equipment/equipment-scope.service.ts` | Thêm `findSummariesByIds` |
| `apps/api/src/modules/m1-platform/users.service.ts` | Thêm `findNamesByIds`, dùng cho `edited_by`, `ignored.by` |
| `packages/email-parser/src/mail-blocks.ts`, `read-eml-body.ts` (mới), `index.ts` | Tách thư gốc |
| `apps/api/test/helpers/test-app.ts` | `createTestApp` thay `EML_STORE` bằng `MemoryEmlStore`. Lớp này đã có trong `test/helpers/email-pipeline.ts`: chuyển sang `test/helpers/memory-eml-store.ts`, `email-pipeline.ts` xuất lại, không viết bản thứ hai. Nhận `options.emlStore` để thay bằng bản khác. Kiểm thử không ghi thư ra đĩa |
| `apps/api/test/helpers/web-server.ts`, `apps/web/e2e/real/fixture.ts` | Lệnh IPC `seedEmails` |
| `docs/dac-ta-he-thong-vpm.md` 9.2 | Thêm `GET /emails/{id}/source`; thêm tham số lọc của `GET /emails` |

## Hợp đồng riêng

```ts
// m3-equipment/equipment-scope.service.ts
class EquipmentScopeService {
  // inStations: Task 01 đã có
  /** Đọc theo trạm hiện tại của máy; không kiểm phạm vi. */
  findSummariesByIds(ids: readonly number[], tx: Db): Promise<EmailEquipmentDto[]>;
}

// m1-platform/users.service.ts
class UsersService {
  /** Đọc trong `tx`, không lọc theo người xem: điều phối viên vẫn thấy tên quản trị đã xử lý thư. Id không có thì bỏ qua. */
  findNamesByIds(ids: readonly number[], tx: Db): Promise<{ id: number; full_name: string }[]>;
}

// email-query.service.ts
class EmailQueryService {
  list(query: ListEmailMessagesQuery, caller: WriteCaller): Promise<Page<EmailListItemDto>>;
  listQueue(query: ListEmailQueueQuery, caller: WriteCaller): Promise<Page<EmailListItemDto>>;
  getById(id: number, caller: WriteCaller): Promise<EmailDetailDto>;
  getSource(id: number, caller: WriteCaller): Promise<EmailSourceDto>;
  /** Dòng thư khi trong phạm vi, không thì ApiError 404 'Email not found'. Task 03 dùng lại. */
  requireVisible(id: number, scope: UserScope, tx: Db): Promise<EmailMessageRow>;
  /** DTO chi tiết đọc trong `tx`, cho người xem có phạm vi `scope`; tự gọi `requireVisible`. Task 03 dùng để trả kết quả. */
  detailInTx(id: number, scope: UserScope, tx: Db): Promise<EmailDetailDto>;
}

// packages/email-parser/src/mail-blocks.ts
export type MailBlock =
  | { kind: 'text'; lines: string[] }
  | { kind: 'table'; rows: string[][] }
  | { kind: 'hidden_table'; row_count: number };
export function mailBlocks(
  html: string, fieldColumns: readonly string[],
  limits?: { blocks: number; rows: number; chars: number; depth: number; input: number },   // 200, 200, 200_000, 200, 1_000_000
): { blocks: MailBlock[]; truncated: boolean };
/** Thư chỉ có phần chữ: một khối `text`, cắt ở 200 000 ký tự. */
export function textBlocks(text: string): { blocks: MailBlock[]; truncated: boolean };

// packages/email-parser/src/read-eml-body.ts – chỉ để xem, không dùng cho phân tích; `readEml` giữ nguyên
export const EML_VIEW_MAX_BYTES = 5_000_000;
/** Chỉ đọc `EML_VIEW_MAX_BYTES` byte đầu. Không có phần nào thì chuỗi rỗng. Cả hai chuẩn hóa NFC. */
export function readEmlBody(raw: Uint8Array): Promise<{ html: string; text: string; truncated: boolean }>;
```

**Phạm vi (K2).** Nối trái `email_message h` theo `head_email_id`, dùng `EmailVisibilityService.visibleCondition` của Task 01 cho cả bốn API, kể cả hàng đợi; không viết lại ở từng chỗ. Người có `email.handle` mà không gán trạm nào chỉ thấy thư chưa khớp máy. `equipment_from`: vế đầu tiên khác null của `COALESCE`, lần lượt `MANUAL`, `MAIL`, `INCIDENT`, `INCIDENT`.

**Danh sách**
- Đọc trong một giao dịch `repeatable read`, `read only`; đọc quyền và phạm vi trong giao dịch, thiếu quyền → 403.
- Xếp `received_at` giảm dần, rồi `id` giảm dần.
- `q`: `ILIKE` có thoát ký tự trên `subject`, `sender`, `reference_no`, `parsed->>'terminal_no'`. Chuẩn hóa NFC.
- Hàng đợi: `state = 'HANG_DOI_TAY'`; `handled=false` → `manual_edit IS NULL`; xếp `received_at` **tăng dần** (chờ lâu lên trước), rồi `id`.
- Tên khách hàng, máy, trạm tra một lần cho cả trang.

**Chi tiết**
- `allowed_actions`, theo thứ tự `EMAIL_ACTIONS`:

  | Hành động | Điều kiện |
  |---|---|
  | `EDIT` | `state = 'HANG_DOI_TAY'` và `customer_id` khác null |
  | `IGNORE` | như trên |
  | `REPROCESS` | Có `eml_path`; mẫu khác `OFF`; `state` thuộc `MOI`, `DA_PHAN_TICH`, `HANG_DOI_TAY` |
- `manual.equipment` tra theo `manual_equipment_id`. Thư đã `DA_PHAN_TICH` thì máy này có thể ở trạm khác (K2): người xem không có trạm đó → `equipment` null, `equipment_hidden` đúng.
- Không trả `recipients`, `eml_path`, `gmail_message_id`, `rfc_message_id`.

**Thư gốc**
- Trong giao dịch chỉ đọc: `requireVisible`, lấy `eml_path` và mẫu. Đóng giao dịch rồi mới đọc kho tệp.
- `eml_path` null → 404 `NOT_FOUND`. `emlStore.get` hoặc `readEmlBody` lỗi → 503 `EMAIL_SOURCE_UNAVAILABLE`, log chỉ có `email_message.id` và mã.
- `html` có chữ → `mailBlocks`; `html` rỗng → `textBlocks(text)`. `truncated` là phép "hoặc" của hai bước.
- `readEmlBody` gọi `simpleParser` với `{ skipHtmlToText: true, skipTextToHtml: true, skipImageLinks: true }`, đưa vào `raw.subarray(0, EML_VIEW_MAX_BYTES)`. Thư do người ngoài gửi, kể cả thư giả mạo, nên không được để một thư lớn chiếm bộ nhớ và khóa tiến trình API.
- `fieldColumns` là 9 tên cột trong `fields` của mẫu; không có mẫu thì dùng `TPBANK_TMS_TEMPLATE`.

**`mailBlocks`**, có mã nháp gửi kèm (`mail-blocks.mjs`), chuyển sang TypeScript:

| Bảng | Kết quả |
|---|---|
| Dòng đầu có từ 3 ô khác rỗng, không ô nào trùng nhau, mọi ô khác rỗng là một trong 9 tên cột hoặc `Status` (không phân biệt hoa thường) | `table` |
| Dòng đầu có đúng một ô khác rỗng là `List Events` | `table` |
| Còn lại, gồm bảng hộc tiền, bảng thẻ, bảng lạ | `hidden_table`, chỉ có số dòng |

Bảng lồng trong bảng khác tách thành khối riêng và phân loại riêng; chữ của nó **không** được nằm trong ô của bảng ngoài. Bỏ nội dung `style`, `script`, `head`, `title`, `noscript`, `template`, `iframe`, `object`, `svg`, `math`, **ở mọi vòng duyệt, kể cả khi thẻ đó nằm giữa `table` và `tr`, giữa `tr` và `td`**. Không trả thuộc tính nào của HTML (liên kết, ảnh). Chạm giới hạn chữ thì cắt khối đang xét cho vừa, đặt `truncated` và **dừng hẳn**: không nhận khối ngắn hơn ở phía sau, vì người đọc sẽ không biết khúc giữa đã mất. HTML dài quá `input` ký tự thì cắt trước khi dựng cây. Cắt phần lồng sâu quá `depth` bằng ngăn xếp riêng **trước** khi duyệt đệ quy: thư lồng 50 000 thẻ `div` làm tràn ngăn xếp (đã gặp khi chạy nháp).

Quy tắc nhỏ còn lại: chữ gộp khoảng trắng liền nhau thành một dấu cách, cắt hai đầu, bỏ dòng rỗng; `br` và đầu, cuối thẻ khối (`p`, `div`, `li`, `ul`, `ol`, `h1`–`h6`, `blockquote`, `pre`, `hr`, `section`, `article`, `center`) là ngắt dòng, trong ô bảng cũng vậy; so tên cột sau khi gộp khoảng trắng và đổi chữ thường. Chữ trước bảng thành khối riêng đứng trước bảng. Bảng không có dòng nào thì bỏ. Bảng lồng đứng ngay sau bảng ngoài, theo thứ tự gặp.

**`seedEmails`** (IPC, chỉ trong `apps/api/test`): nhận `{ files: string[]; equipment: { terminal_no: string; station_id: number }[] }`, trả `{ customer_id: number; emails: { file: string; id: number }[] }`. Dựng khách hàng, mẫu `CHAY_THU` ở lần gọi đầu, dùng lại ở các lần sau; thêm máy nào `terminal_no` chưa có; rồi chạy `ingest` và `process` cho từng tệp mẫu theo thứ tự gửi. Gửi lại tệp đã có thì trả đúng `id` cũ, không tạo thư thứ hai. Hai service này không có trong `AppModule`: dùng `createEmailModule(db, env, { store, queue })` có sẵn ở `email-pipeline.ts` với CSDL và `ENV` của máy chủ thử, `store: () => currentApp.app.get(EML_STORE)` (**đúng đối tượng** API đang dùng), `queue: () => <bản trong bộ nhớ>`; hai tham số này là hàm, không phải đối tượng. Hàm này chạy `CREATE TABLE test_job` nên chỉ gọi **một lần** cho mỗi `currentApp`: giữ module cho các lần `seedEmails` sau, đóng ở `closeCurrentApp`. Khác kho thì `GET /emails/{id}/source` trả 503.

## Tiêu chí đạt

| ID | Ca | Khẳng định | Bỏ gì để đỏ |
|---|---|---|---|
| T02-01 | Trạm cha A có trạm con A1, trạm B. Thư: máy ở A1; máy ở B; chưa khớp; `Arrived` có thư giao đầu ở B; thư ở B được chọn tay máy A1; thư ở A1 được chọn tay máy B; `Arrived` có thư giao đầu được chọn tay máy A1; thư giao gửi lại đã khớp máy ở A1 mà thư giao đầu ở B; `Arrived` có thư giao đầu tự khớp máy A1 **và** được chọn tay máy B; thư `DA_PHAN_TICH` máy ở B còn bản chọn tay máy A1, và `Arrived` của nó; thư đã bỏ qua có máy chọn tay ở B (đủ 13 thư ở bảng của Task 01). Người xem: `COORD` của A, của B, "Tất cả trạm", không gán trạm | Đúng **tập id** từng người, giống nhau ở `GET /emails`, `/emails/{id}`, `/source`; `GET /emails/queue` đúng phần `HANG_DOI_TAY` của tập đó | Bỏ điều kiện phạm vi ở từng API; bỏ mở rộng trạm con. Công thức máy hiệu lực đã có T01-11 giữ |
| T02-02 | Máy chuyển từ A1 sang B | Thư theo trạm mới | Lưu trạm trên thư |
| T02-03 | Không đăng nhập; `ENG`; `COORD`; thu quyền của vai trò giữa hai lần gọi | 401; 403; 200; 403 | Bỏ `RequirePermission` |
| T02-04 | Ngoài phạm vi và id không có | Cùng thân 404 | – |
| T02-05 | Lọc `state`, `reason`, `lifecycle`, `customer_id`, `q` có `%`, `received_from/to` ở biên 00:00 `+07:00` | Đúng tập id; `total` đúng khi có phân trang | Bỏ thoát ký tự; dùng giờ UTC |
| T02-06 | Hàng đợi có thư đã sửa tay và chưa | `handled` chia đúng hai tập; thư chờ lâu lên trước | Bỏ điều kiện `handled`; đảo thứ tự |
| T02-07 | `allowed_actions` cho từng `state`, mẫu `OFF`, `eml_path` null, `TU_CHOI_THU_CONG` | Đúng bảng | Bỏ từng điều kiện |
| T02-08 | `mailBlocks` trên 70 thư | Tổng 106 `table`, 114 `hidden_table`; không khối nào có `TOTAL CASH`, `DENOM`, `COUNTER`, `Card Name` | Trả mọi bảng |
| T02-09 | HTML tự dựng: bảng tiền lồng trong ô của bảng 9 cột; bảng tiền có thêm một cột tên `Step`; `<script>`, `onclick`, `<img onerror>`, liên kết; bảng tiền có `<template>` hoặc `<noscript>` chứa dòng tiêu đề giả, đặt giữa `table` và `tr`, và giữa `tr` và `td`; bảng tiền có tiêu đề `Status` lặp ba lần | Không có số tiền; bảng thứ hai bị ẩn; không có mã, thuộc tính hay địa chỉ liên kết | Lấy chữ của bảng lồng; cho qua khi chỉ **một** ô khớp; bỏ kiểm thẻ bỏ qua ở từng vòng duyệt; cho tiêu đề lặp |
| T02-10 | Thư 201 khối, bảng 201 dòng, chữ quá 200 000 ký tự; 50 000 thẻ `div` lồng nhau; 5 000 bảng lồng nhau; đoạn đầu ngắn, đoạn giữa 200 000 ký tự, đoạn cuối ngắn và một bảng; HTML 1,4 triệu ký tự; tệp `.eml` 31 MB có tệp đính kèm | `truncated`, không vượt giới hạn, không ném lỗi; đoạn dài còn đủ 200 000 ký tự đầu; có đoạn đầu, đoạn giữa bị cắt, **không có** đoạn cuối và bảng; thư 31 MB vẫn ra phần thân | Bỏ từng giới hạn; không dừng khi đã đầy |
| T02-11 | `GET /emails/{id}/source` khi kho tệp ném lỗi có đường dẫn và nội dung thư | 503 đúng mã; thân trả về và log không có nội dung đó | Ném lỗi gốc |
| T02-14 | Thư chỉ có `text/plain`; thư không có phần nào | Một khối `text` đủ các dòng; `blocks` rỗng, `truncated` sai | Chỉ đọc `html` |
| T02-15 | Chi tiết thư `DA_PHAN_TICH` máy ở B, bản chọn tay máy A1: `COORD` của B, "Tất cả trạm" | `equipment` null, `equipment_hidden` đúng, thân trả về không có S/N máy A1; hiện đủ | Trả thẳng máy chọn tay |
| T02-12 | `GET /emails/queue` không rơi vào `:id` | 200 | Đổi thứ tự khai báo |
| T02-13 | Danh sách 50 thư | Số câu lệnh CSDL không tăng theo số dòng (so trang 1 dòng với 50 dòng) | Tra tên từng dòng |

## Bẫy

- `parsed` chứa SĐT, email của cán bộ ngân hàng: kiểm thử đỏ không được in, dùng `expectSafe`, `expectExactIdSet`.
- PGlite chỉ có một kết nối: đọc kho tệp trong lúc mở giao dịch sẽ giữ kết nối; gọi service không truyền `tx` sẽ treo.
- `EmailApiModule` không được kéo theo `JobsModule` hay `EmailModule` (Task 04 thêm phần gửi việc).
- Tập id của T02-01 viết thẳng trong kiểm thử, không tính lại bằng chính công thức `COALESCE`.

## Bằng chứng trong PR

Dòng `FAIL` của T02-01, 02, 05 đến 11, 13, 14, 15.

**Kết quả nháp 26/12/2026** (tệp gửi kèm: `mail-blocks.mjs`, `doi-chung.mjs`, `pham-vi.mjs`): T02-08, 09, 10 (trừ ca `.eml` 31 MB, mới đo thời gian) và câu lọc máy hiệu lực (T01-11) đã xanh; bỏ lần lượt từng điều kiện thì ca tương ứng đỏ. Đã thử `simpleParser` với thư chỉ có chữ: `html` là `false`, `text` có đủ. Câu lọc chạy trên bảng rút gọn trong PGlite, chưa chạy với schema thật. Các ca còn lại chưa chạy.
