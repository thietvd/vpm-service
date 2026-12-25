# Task 02 – API đọc: danh sách, hàng đợi, chi tiết, thư gốc

**Đọc trước:** [phần chung](README.md) K2, K7, "API"; thiết kế bộ đọc email §12.1 (ai thấy thư nào), §14; `m3-equipment/equipment.service.ts` (`list`, `requireScopedEquipment`), `m3-equipment/equipment-audit-scope.service.ts`.

## Phạm vi

Tệp nằm trong `apps/api/src/modules/m5-tickets/email/` trừ khi ghi khác.

| Tệp | Việc |
|---|---|
| `email-query.service.ts`, `emails.controller.ts` (mới) | Bốn API đọc |
| `email-api.module.ts` (mới), `apps/api/src/app.module.ts` | `EmailApiModule`: nhập `M1`–`M4`, `StorageModule`; `AppModule` nhập nó |
| `apps/api/src/modules/m3-equipment/equipment-scope.service.ts` (mới), `m3.module.ts` | Điều kiện SQL theo trạm và tra tóm tắt máy |
| `packages/email-parser/src/mail-blocks.ts` (mới), `index.ts` | Tách thư gốc |
| `apps/api/test/helpers/web-server.ts`, `apps/web/e2e/real/fixture.ts` | Lệnh IPC `seedEmails` |
| `docs/dac-ta-he-thong-vpm.md` 9.2 | Thêm `GET /emails/{id}/source`; thêm tham số lọc của `GET /emails` |

## Hợp đồng riêng

```ts
// m3-equipment/equipment-scope.service.ts
class EquipmentScopeService {
  /** Điều kiện: máy ở biểu thức `equipmentId` thuộc một trong các trạm. Mảng rỗng → luôn sai. */
  inStations(equipmentId: SQL, stationIds: readonly number[]): SQL;
  /** Đọc theo trạm hiện tại của máy; không kiểm phạm vi. */
  findSummariesByIds(ids: readonly number[], tx: Db): Promise<EmailEquipmentDto[]>;
}

// email-query.service.ts
class EmailQueryService {
  list(query: ListEmailMessagesQuery, caller: WriteCaller): Promise<Page<EmailListItemDto>>;
  listQueue(query: ListEmailQueueQuery, caller: WriteCaller): Promise<Page<EmailListItemDto>>;
  getById(id: number, caller: WriteCaller): Promise<EmailDetailDto>;
  getSource(id: number, caller: WriteCaller): Promise<EmailSourceDto>;
  /** Dòng thư khi trong phạm vi, không thì ApiError 404 'Email not found'. Task 03 dùng lại. */
  requireVisible(id: number, scope: UserScope, tx: Db): Promise<EmailMessageRow>;
  /** DTO chi tiết đọc trong `tx`. Task 03 dùng để trả kết quả. */
  detailInTx(id: number, tx: Db): Promise<EmailDetailDto>;
}

// packages/email-parser/src/mail-blocks.ts
export type MailBlock =
  | { kind: 'text'; lines: string[] }
  | { kind: 'table'; rows: string[][] }
  | { kind: 'hidden_table'; row_count: number };
export function mailBlocks(
  html: string, fieldColumns: readonly string[],
  limits?: { blocks: number; rows: number; chars: number; depth: number },   // 200, 200, 200_000, 200
): { blocks: MailBlock[]; truncated: boolean };
```

**Phạm vi (K2).** Nối trái `email_message h` theo `head_email_id`. Máy hiệu lực là `COALESCE(m.manual_equipment_id, m.equipment_id, h.manual_equipment_id, h.equipment_id)`. "Tất cả trạm": không thêm điều kiện. Còn lại: máy hiệu lực null, **hoặc** `inStations(máy hiệu lực, scope.stationIds)`. Một hàm dựng điều kiện này, dùng cho cả bốn API; không viết lại ở từng chỗ. Người có `email.handle` mà không gán trạm nào chỉ thấy thư chưa khớp máy.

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
- `manual.equipment` tra theo `manual_equipment_id`. Người xem thấy được thư thì luôn trong phạm vi của máy này, do K2.
- Không trả `recipients`, `eml_path`, `gmail_message_id`, `rfc_message_id`.

**Thư gốc**
- Trong giao dịch chỉ đọc: `requireVisible`, lấy `eml_path` và mẫu. Đóng giao dịch rồi mới đọc kho tệp.
- `eml_path` null → 404 `NOT_FOUND`. `emlStore.get` hoặc `readEml` lỗi → 503 `EMAIL_SOURCE_UNAVAILABLE`, log chỉ có `email_message.id` và mã.
- `fieldColumns` là 9 tên cột trong `fields` của mẫu; không có mẫu thì dùng `TPBANK_TMS_TEMPLATE`.

**`mailBlocks`**, có mã nháp gửi kèm (`mail-blocks.mjs`), chuyển sang TypeScript:

| Bảng | Kết quả |
|---|---|
| Dòng đầu có từ 3 ô khác rỗng, mọi ô khác rỗng là một trong 9 tên cột hoặc `Status` (không phân biệt hoa thường) | `table` |
| Dòng đầu có đúng một ô khác rỗng là `List Events` | `table` |
| Còn lại, gồm bảng hộc tiền, bảng thẻ, bảng lạ | `hidden_table`, chỉ có số dòng |

Bảng lồng trong bảng khác tách thành khối riêng và phân loại riêng; chữ của nó **không** được nằm trong ô của bảng ngoài. Bỏ nội dung `style`, `script`, `head`, `title`, `noscript`, `template`, `iframe`, `object`, `svg`, `math`. Không trả thuộc tính nào của HTML (liên kết, ảnh). Vượt giới hạn thì dừng và đặt `truncated`. Cắt phần lồng sâu quá `depth` bằng ngăn xếp riêng **trước** khi duyệt đệ quy: thư lồng 50 000 thẻ `div` làm tràn ngăn xếp (đã gặp khi chạy nháp).

**`seedEmails`** (IPC, chỉ trong `apps/api/test`): dựng khách hàng, mẫu `CHAY_THU`, các máy cần thiết, rồi chạy `ingest` và `process` cho danh sách tên tệp mẫu được gửi tới; trả `[{ file, id }]`. Kho tệp và hàng đợi là bản trong bộ nhớ.

## Tiêu chí đạt

| ID | Ca | Khẳng định | Bỏ gì để đỏ |
|---|---|---|---|
| T02-01 | Trạm cha A có trạm con A1, trạm B. Thư: máy ở A1; máy ở B; chưa khớp; `Arrived` có thư giao đầu ở B; thư ở B được chọn tay máy A1; thư ở A1 được chọn tay máy B; `Arrived` có thư giao đầu được chọn tay máy A1; thư giao gửi lại đã khớp máy ở A1 mà thư giao đầu ở B. Người xem: `COORD` của A, của B, "Tất cả trạm", không gán trạm | Đúng **tập id** từng người, giống nhau ở `GET /emails`, `/emails/{id}`, `/source` | Bỏ từng vế của `COALESCE`; đổi thứ tự hai vế đầu; bỏ mở rộng trạm con |
| T02-02 | Máy chuyển từ A1 sang B | Thư theo trạm mới | Lưu trạm trên thư |
| T02-03 | Không đăng nhập; `ENG`; `COORD`; thu quyền của vai trò giữa hai lần gọi | 401; 403; 200; 403 | Bỏ `RequirePermission` |
| T02-04 | Ngoài phạm vi và id không có | Cùng thân 404 | – |
| T02-05 | Lọc `state`, `reason`, `lifecycle`, `customer_id`, `q` có `%`, `received_from/to` ở biên 00:00 `+07:00` | Đúng tập id; `total` đúng khi có phân trang | Bỏ thoát ký tự; dùng giờ UTC |
| T02-06 | Hàng đợi có thư đã sửa tay và chưa | `handled` chia đúng hai tập; thư chờ lâu lên trước | Bỏ điều kiện `handled`; đảo thứ tự |
| T02-07 | `allowed_actions` cho từng `state`, mẫu `OFF`, `eml_path` null, `TU_CHOI_THU_CONG` | Đúng bảng | Bỏ từng điều kiện |
| T02-08 | `mailBlocks` trên 70 thư | Tổng 106 `table`, 114 `hidden_table`; không khối nào có `TOTAL CASH`, `DENOM`, `COUNTER`, `Card Name` | Trả mọi bảng |
| T02-09 | HTML tự dựng: bảng tiền lồng trong ô của bảng 9 cột; bảng tiền có thêm một cột tên `Step`; `<script>`, `onclick`, `<img onerror>`, liên kết | Không có số tiền; bảng thứ hai bị ẩn; không có mã, thuộc tính hay địa chỉ liên kết | Lấy chữ của bảng lồng; cho qua khi chỉ **một** ô khớp |
| T02-10 | Thư 201 khối, bảng 201 dòng, chữ quá 200 000 ký tự; 50 000 thẻ `div` lồng nhau; 5 000 bảng lồng nhau | `truncated`, không vượt giới hạn, không ném lỗi | Bỏ từng giới hạn |
| T02-11 | `GET /emails/{id}/source` khi kho tệp ném lỗi có đường dẫn và nội dung thư | 503 đúng mã; thân trả về và log không có nội dung đó | Ném lỗi gốc |
| T02-12 | `GET /emails/queue`, `/emails/templates` không rơi vào `:id` | Không phải 400 vì id | Đổi thứ tự khai báo |
| T02-13 | Danh sách 50 thư | Số câu lệnh CSDL không tăng theo số dòng (so trang 1 dòng với 50 dòng) | Tra tên từng dòng |

## Bẫy

- `parsed` chứa SĐT, email của cán bộ ngân hàng: kiểm thử đỏ không được in, dùng `expectSafe`, `expectExactIdSet`.
- PGlite chỉ có một kết nối: đọc kho tệp trong lúc mở giao dịch sẽ giữ kết nối; gọi service không truyền `tx` sẽ treo.
- `EmailApiModule` không được kéo theo `JobsModule` (Task 04 thêm phần gửi việc).
- Tập id của T02-01 viết thẳng trong kiểm thử, không tính lại bằng chính công thức `COALESCE`.

## Bằng chứng trong PR

Dòng `FAIL` của T02-01, 02, 05 đến 13.

**Kết quả nháp 26/12/2026** (tệp gửi kèm: `mail-blocks.mjs`, `doi-chung.mjs`, `pham-vi.mjs`): T02-08, 09, 10 và câu lọc của T02-01 đã xanh; bỏ lần lượt từng điều kiện thì ca tương ứng đỏ. Câu lọc chạy trên bảng rút gọn trong PGlite, chưa chạy với schema thật. Các ca còn lại chưa chạy.
