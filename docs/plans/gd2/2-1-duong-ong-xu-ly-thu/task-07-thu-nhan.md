# Task 07 – Thu nhận thư

**Đọc trước:** [phần chung](README.md) K3, K4, K6, K7; thiết kế bộ đọc email §3, §5, **§12.3 phần Thu nhận**; đặc tả D62; `packages/email-parser/src/{read-eml,source-filter}.ts`.

## Phạm vi

Tệp nằm trong `apps/api/src/modules/m5-tickets/email/` trừ khi ghi khác.

| Tệp | Việc |
|---|---|
| `mail-source.ts` | Kiểu `SourceMail`, `MailSource` |
| `file-mail-source.ts` | Đọc `.eml` từ một thư mục, dùng cho kiểm thử |
| `email-ingest.service.ts` | Thu nhận |
| `email.module.ts`, `apps/api/src/worker.module.ts` | Đăng ký |
| `apps/api/src/cli/init-email-template.ts`, `apps/api/package.json` | Lệnh `email-template:init` |
| `packages/email-parser/src/read-eml.ts`, `types.ts`, `index.ts` | `readHeaders`, `RawMail.recipients`, `RawMail.hasAttachment`, `MailHeaders.fromAddress` |
| `packages/email-parser/src/source-filter.ts` | Chống giả mạo người gửi và kết quả DMARC |

Không làm: Gmail, IMAP, gắn nhãn, quét theo lịch (đợt 2.3).

## Hợp đồng riêng

```ts
// packages/email-parser
export function readHeaders(headerBlock: Uint8Array): Promise<{ headers: MailHeaders; recipients: string[] }>;
// MailHeaders thêm: fromAddress: string | null   địa chỉ thật trong From; null khi không có đúng một header From chứa đúng một địa chỉ
// RawMail thêm: recipients: string[] (To rồi Cc, chữ thường, bỏ trùng); hasAttachment: boolean

// file-mail-source.ts
export class FileMailSource implements MailSource { constructor(dir: string) }
export function splitHeaderBlock(raw: Buffer): Buffer;   // tới hết dòng trống đầu tiên, nhận cả \r\n lẫn \n; không có thì trả cả thư
```

`FileMailSource`: xếp theo tên tệp; `sourceId = 'file:' + tên tệp`; `receivedAt` lấy từ header `Date`, thiếu thì lấy giờ sửa tệp; `threadId = null`.

**Chống giả mạo** (mã hiện tại để lọt cả hai, đã chạy thử ngày 25/12/2026):

- `filterSource` lấy người gửi từ `fromAddress`, bỏ `extractSender`. Hiện `From: "<support.vhml@tpb.com.vn>" <x@example.com>` được coi là thư TMS và DMARC của `example.com` vẫn đạt.
- `parseAuthResults`: bỏ chú thích `(…)` (kể cả lồng nhau) và chuỗi `"…"`, tách theo `;`, chỉ nhận `spf|dkim|dmarc = …` ở **đầu** mỗi mệnh đề, lấy kết quả đầu tiên. Chú thích hoặc chuỗi không đóng thì bỏ phần còn lại, nên thành thiếu kết quả chứ không thành đạt. Hiện `smtp.mailfrom=dmarc=pass@example.com` làm thư không đạt thành đạt.
- `messageId` rỗng sau khi cắt khoảng trắng thì là `null`.

**`ingest(mail)`**, theo thứ tự:

1. Tìm dòng theo `gmail_message_id`. Đã có → `DA_CO`, kết thúc; trừ dòng `LOI` có `eml_path` trống thì làm tiếp.
2. `readHeaders`. Lấy người gửi đã chuẩn hóa (dùng `filterSource(...).sender`, không tự tách `From`), rồi `findBySender`.
3. `filterSource`: có mẫu thì dùng `parserConfigFrom(mẫu, { systemSenders: env.emailSystemSenders, reviewRules: [] })`. Không có mẫu thì dùng `TPBANK_TMS_CONFIG` với `systemSenders` như trên và `allowedSenders: []`, để vẫn ra đúng `RE_FW`, `VONG_LAP` hoặc `NGUOI_GUI_LA`.
4. `BO_QUA` → ghi dòng từ header, `processed_at = now`; có mẫu thì ghi cả `customer_id`, `template_id`, `template_version`. **Không gọi `fetchRaw`.**
5. Có `rfc_message_id`, và đã có thư khác (`gmail_message_id` khác) cùng `customer_id`, `rfc_message_id`, có `eml_path`, trạng thái khác `BO_QUA`, `auth_result.dmarc = 'pass'` → `TRUNG_RFC`, log chỉ ghi `email_message.id` của thư đã có. Không xét thư đang tới đạt DMARC hay không. Thư đang có dòng `LOI` chưa có tệp của chính nó thì xóa dòng đó, để không kẹt ở `LOI`: mở giao dịch, khóa `[5001, customer_id]`, kiểm lại bước 1 và điều kiện của bước này, rồi `DELETE … WHERE gmail_message_id = <sourceId> AND state = 'LOI' AND eml_path IS NULL`. Không gọi `fetchRaw`.
6. `fetchRaw`, rồi `emlStore.put(emlKeyOf(…))`. Lỗi → ghi dòng `LOI` với `last_error`, `retry_count + 1`, trả `LOI`, **không ném**.
7. Một giao dịch: khóa `[5001, customer_id]`; làm lại bước 1 và 5; đọc lại mẫu bằng `findBySender(sender, tx)` rồi lọc lại như bước 3. Mẫu thuộc khách hàng khác khách đang khóa → ném lỗi, lần quét sau làm lại. Lọc ra `BO_QUA` → ghi `BO_QUA` cùng lý do, **vẫn ghi `eml_path`** để đợt 2.3 xóa được tệp. Còn lại ghi dòng `MOI`, `last_error = null`; mẫu không `OFF` thì `enqueueEmail(tx, id)`.

- Bước 4, 6, 7 cùng dùng một câu ghi: `INSERT … ON CONFLICT (gmail_message_id) DO UPDATE SET … WHERE email_message.state = 'LOI' AND email_message.eml_path IS NULL RETURNING id`. Phần `SET` ghi mọi cột trừ `id`, `gmail_message_id`, `created_at`; `retry_count` ở bước 6 là giá trị đang có cộng 1, bước 4 và 7 giữ nguyên. Không trả về dòng nào nghĩa là luồng khác đã xong thư này: trả `DA_CO` kèm `id` đang có, không tạo việc. Nhờ `WHERE`, luồng bị lỗi mạng không ghi đè dòng `MOI` hay `DA_PHAN_TICH`.
- Lỗi CSDL ở bước 7 thì ném; nguồn thư sẽ đưa lại thư này. Lần sau ghi đè tệp cùng khóa.
- `header_date`, `auth_result`, `recipients`, `subject`, `sender` ghi ở mọi nhánh. `has_attachment` chỉ ghi ở bước 7.

**Lệnh:** `pnpm --filter @vpm/api email-template:init -- --customer-id <id>` tạo mẫu mã `tpbank-tms`, tên `TPBank TMS`, từ `TPBANK_TMS_TEMPLATE`, chế độ `OFF`. Viết theo mẫu `cli/create-admin.ts`, khác ở hai chỗ: **không** gọi `migrate()` (K1), `pendingMigrations()` khác 0 thì báo lỗi, thoát mã 1; và gọi `findByCode('tpbank-tms')` trước, đã có và đúng khách hàng thì báo đã tồn tại, thoát mã 0, không sửa. Đã có nhưng thuộc khách hàng khác, hoặc `create` ném lỗi (404, 409, 422) thì thoát mã 1.

## Tiêu chí đạt

| ID | Ca | Khẳng định | Bỏ gì để đỏ |
|---|---|---|---|
| T07-01 | `readHeaders` trên phần header của cả 70 thư | Bằng `headers` của `readEml(cả thư)`; `filterSource` cho cùng kết quả | – |
| T07-02 | Thư `Re:`; người gửi lạ; người gửi thuộc `EMAIL_SYSTEM_SENDERS`; người gửi lạ kèm `Re:` | `RE_FW`, `NGUOI_GUI_LA`, `VONG_LAP`, `RE_FW`; `fetchRaw` 0 lần; kho tệp trống; 0 việc | Tải trước khi lọc |
| T07-03 | Thư hợp lệ, mẫu `CHAY_THU` | Dòng `MOI`, có `eml_path`; giải mã ra đúng thư gốc; đúng một việc | – |
| T07-04 | `ingest` hai lần cùng thư | Lần hai `DA_CO`; một dòng, một việc | Bỏ bước 1 (cả ở bước 7) |
| T07-05 | Cùng `Message-ID`, khác `sourceId`. Thư đầu → thư sau: (a) đạt → đạt; (b) không đạt → đạt; (c) `BO_QUA` → đạt; (d) đạt → không đạt; (e) `LOI` chưa có tệp → đạt; (f) hai thư đều không có `Message-ID` | (a), (d) `TRUNG_RFC`, không thêm dòng; còn lại `DA_LUU` | Bỏ từng điều kiện: DMARC của thư đã có; trạng thái; `eml_path` |
| T07-06 | Mẫu `OFF`: thư đạt DMARC; không đạt DMARC; `Re:` | `MOI`, `MOI`, `BO_QUA`; 0 việc | Bỏ kiểm chế độ |
| T07-07 | `emlStore.put` lỗi lần đầu, lần sau được; làm lại ca này khi giữa hai lần có bản khác cùng `Message-ID` đã `DA_LUU` | Lần đầu `LOI`, `EML_STORE_FAILED`, `retry_count` 1, 0 việc. Lần sau: `DA_LUU`, cùng `id`, `last_error` null, một việc. Có bản khác đã lưu: `TRUNG_RFC`, `fetchRaw` 0 lần, dòng `LOI` không còn, CSDL chỉ có dòng và việc của bản đã lưu | Coi mọi dòng `LOI` là `DA_CO`; không xóa dòng `LOI` |
| T07-08 | `fetchRaw` ném lỗi có email trong thông báo | `last_error = 'EML_FETCH_FAILED'`; log không có email đó | Ghi thông báo gốc |
| T07-09 | `enqueueEmail` ném lỗi, rồi gọi lại bình thường | Lần đầu ném, không có dòng thư; lần sau `DA_LUU`, một dòng, một việc | Tách giao dịch |
| T07-10 | PostgreSQL, chạy đồng thời: (a) cùng một thư; (b) hai `sourceId` cùng `Message-ID`, đều đạt DMARC | Mỗi ca một dòng, một việc | Bỏ kiểm lại ở bước 7 |
| T07-11 | `recipients`, `has_attachment` | To rồi Cc, chữ thường, không trùng; thư có tệp đính kèm → `true`, không có → `false` | – |
| T07-12 | Lệnh `email-template:init`: chạy hai lần; khách hàng không tồn tại; mẫu khác đã giữ người gửi; CSDL còn thiếu migration | Lần hai mã 0, vẫn một mẫu `OFF`; ba ca sau mã 1, không thêm mẫu, không chạy migration | Coi 422 là đã tồn tại; gọi `migrate()` |
| T07-13 | Mẫu chuyển `OFF` sau bước 2, trước bước 7 | Dòng `MOI`, 0 việc | Không đọc lại mẫu |
| T07-14 | Thư giả mạo: `dmarc=pass` nằm trong chú thích, chú thích lồng, thuộc tính `smtp.mailfrom`, chuỗi có `"`, chuỗi có `\"`, chú thích không đóng; địa chỉ TMS nằm ở tên hiển thị; `From` có hai địa chỉ; hai header `From`; `From` chỉ có tên | Sáu ca đầu `HANG_DOI_TAY`, `XAC_THUC_THAT_BAI`; bốn ca sau `NGUOI_GUI_LA`, `fromAddress` là `null` | Mã hiện tại |
| T07-15 | Hai luồng cùng một thư: luồng A tới bước 7 xong, rồi luồng B lỗi ở bước 6 | Dòng giữ `MOI`, có `eml_path`, một việc; B trả `DA_CO` | Bỏ `WHERE` ở câu ghi |
| T07-16 | Người gửi bị bỏ khỏi mẫu sau bước 2, trước bước 7 | `BO_QUA`, `NGUOI_GUI_LA`, có `eml_path`, 0 việc | Không lọc lại |

## Bẫy

- Ca đồng thời dùng `advisory-race.ts`, chỉ chạy trên PostgreSQL.
- Kho tệp và hàng đợi trong kiểm thử là bản giả trong bộ nhớ, trừ T07-03 dùng `EncryptedEmlStore`.
- Bước 1–5 chạy ngoài giao dịch chỉ để tiết kiệm công tải; bước 7 mới là chỗ quyết định.

## Bằng chứng trong PR

Dòng `FAIL` của T07-02, 04 đến 10, 12 đến 16.

Kết quả nháp 25/12/2026: đọc riêng phần header bằng `readEml` hiện có cho cùng `headers` và cùng kết quả lọc trên 70/70 thư. T07-14 đã chạy: các ca giả mạo đỏ trên mã cũ, xanh trên mã nháp, bộ 70 thư vẫn khớp. Các ca khác chưa chạy.
