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
| `packages/email-parser/src/read-eml.ts`, `types.ts`, `index.ts` | `readHeaders`, `RawMail.recipients`, `RawMail.hasAttachment` |

Không làm: Gmail, IMAP, gắn nhãn, quét theo lịch (đợt 2.3).

## Hợp đồng riêng

```ts
// packages/email-parser
export function readHeaders(headerBlock: Uint8Array): Promise<{ headers: MailHeaders; recipients: string[] }>;
// RawMail thêm: recipients: string[] (To rồi Cc, chữ thường, bỏ trùng); hasAttachment: boolean

// file-mail-source.ts
export class FileMailSource implements MailSource { constructor(dir: string) }
export function splitHeaderBlock(raw: Buffer): Buffer;   // tới hết dòng trống đầu tiên, nhận cả \r\n lẫn \n; không có thì trả cả thư
```

`FileMailSource`: xếp theo tên tệp; `sourceId = 'file:' + tên tệp`; `receivedAt` lấy từ header `Date`, thiếu thì lấy giờ sửa tệp; `threadId = null`.

**`ingest(mail)`**, theo thứ tự:

1. Tìm dòng theo `gmail_message_id`. Đã có → `DA_CO`, kết thúc; trừ dòng `LOI` có `eml_path` trống thì làm tiếp.
2. `readHeaders`. Lấy người gửi đã chuẩn hóa (dùng `filterSource(...).sender`, không tự tách `From`), rồi `findBySender`.
3. `filterSource`: có mẫu thì dùng `parserConfigFrom(mẫu, { systemSenders: env.emailSystemSenders, reviewRules: [] })`. Không có mẫu thì dùng `TPBANK_TMS_CONFIG` với `systemSenders` như trên và `allowedSenders: []`, để vẫn ra đúng `RE_FW`, `VONG_LAP` hoặc `NGUOI_GUI_LA`.
4. `BO_QUA` → ghi dòng từ header, `processed_at = now`; có mẫu thì ghi cả `customer_id`, `template_id`, `template_version`. **Không gọi `fetchRaw`.**
5. Thư đạt DMARC, có `rfc_message_id`, và đã có thư khác cùng `customer_id`, `rfc_message_id`, trạng thái khác `BO_QUA`, `auth_result.dmarc = 'pass'` → `TRUNG_RFC`.
6. `fetchRaw`, rồi `emlStore.put(emlKeyOf(…))`. Lỗi → ghi dòng `LOI` (hoặc cập nhật dòng `LOI` cũ) với `last_error`, `retry_count + 1`, trả `LOI`, **không ném**.
7. Một giao dịch: khóa `[5001, customer_id]`; làm lại bước 1 và 5; đọc lại mẫu; ghi dòng `MOI` (hoặc cập nhật dòng `LOI` cũ thành `MOI`, `last_error = null`); mẫu không `OFF` thì `enqueueEmail(tx, id)`.

- Mỗi dòng ghi ở bước 4, 6, 7 dùng `ON CONFLICT (gmail_message_id)`: dòng khác đã chen vào thì trả `DA_CO`, không lỗi.
- Lỗi CSDL ở bước 7 thì ném; nguồn thư sẽ đưa lại thư này. Lần sau ghi đè tệp cùng khóa.
- `header_date`, `auth_result`, `recipients`, `subject`, `sender` ghi ở mọi nhánh. `has_attachment` chỉ ghi ở bước 7.

**Lệnh:** `pnpm --filter @vpm/api email-template:init -- --customer-id <id>` tạo mẫu mã `tpbank-tms`, tên `TPBank TMS`, từ `TPBANK_TMS_TEMPLATE`, chế độ `OFF`. Đã có thì báo đã tồn tại, thoát mã 0, không sửa. Viết theo mẫu `cli/create-admin.ts`.

## Tiêu chí đạt

| ID | Ca | Khẳng định | Bỏ gì để đỏ |
|---|---|---|---|
| T07-01 | `readHeaders` trên phần header của cả 70 thư | Bằng `headers` của `readEml(cả thư)`; `filterSource` cho cùng kết quả | – |
| T07-02 | Thư `Re:`; người gửi lạ; người gửi thuộc `EMAIL_SYSTEM_SENDERS`; người gửi lạ kèm `Re:` | `RE_FW`, `NGUOI_GUI_LA`, `VONG_LAP`, `RE_FW`; `fetchRaw` 0 lần; kho tệp trống; 0 việc | Tải trước khi lọc |
| T07-03 | Thư hợp lệ, mẫu `CHAY_THU` | Dòng `MOI`, có `eml_path`; giải mã ra đúng thư gốc; đúng một việc | – |
| T07-04 | `ingest` hai lần cùng thư | Lần hai `DA_CO`; một dòng, một việc | Bỏ bước 1 (cả ở bước 7) |
| T07-05 | Cùng `Message-ID`, khác `sourceId`, thư sau đạt DMARC. Thư đầu: (a) đạt DMARC; (b) không đạt; (c) `BO_QUA` | (a) `TRUNG_RFC`, không thêm dòng; (b), (c) `DA_LUU` | Bỏ điều kiện DMARC; bỏ điều kiện trạng thái |
| T07-06 | Mẫu `OFF`: thư đạt DMARC; không đạt DMARC; `Re:` | `MOI`, `MOI`, `BO_QUA`; 0 việc | Bỏ kiểm chế độ |
| T07-07 | `emlStore.put` lỗi lần đầu, lần sau được | Lần đầu `LOI`, `EML_STORE_FAILED`, `retry_count` 1, 0 việc; lần sau `DA_LUU`, cùng `id`, `last_error` null, một việc | Coi mọi dòng `LOI` là `DA_CO` |
| T07-08 | `fetchRaw` ném lỗi có email trong thông báo | `last_error = 'EML_FETCH_FAILED'`; log không có email đó | Ghi thông báo gốc |
| T07-09 | `enqueueEmail` ném lỗi, rồi gọi lại bình thường | Lần đầu ném, không có dòng thư; lần sau `DA_LUU`, một dòng, một việc | Tách giao dịch |
| T07-10 | PostgreSQL, chạy đồng thời: (a) cùng một thư; (b) hai `sourceId` cùng `Message-ID`, đều đạt DMARC | Mỗi ca một dòng, một việc | Bỏ kiểm lại ở bước 7 |
| T07-11 | `recipients`, `has_attachment` | To rồi Cc, chữ thường, không trùng; thư có tệp đính kèm → `true`, không có → `false` | – |
| T07-12 | Lệnh `email-template:init` hai lần; khách hàng không tồn tại | Một mẫu, `OFF`; báo lỗi rõ, mã thoát khác 0 | – |
| T07-13 | Mẫu chuyển `OFF` sau bước 2, trước bước 7 | Dòng `MOI`, 0 việc | Không đọc lại mẫu |

## Bẫy

- Ca đồng thời dùng `advisory-race.ts`, chỉ chạy trên PostgreSQL.
- Kho tệp và hàng đợi trong kiểm thử là bản giả trong bộ nhớ, trừ T07-03 dùng `EncryptedEmlStore`.
- Bước 1–5 chạy ngoài giao dịch chỉ để tiết kiệm công tải; bước 7 mới là chỗ quyết định.

## Bằng chứng trong PR

Dòng `FAIL` của T07-02, 04 đến 10, 13.

Kết quả nháp 25/12/2026: đọc riêng phần header bằng `readEml` hiện có cho cùng `headers` và cùng kết quả lọc trên 70/70 thư. Các ca khác chưa chạy.
