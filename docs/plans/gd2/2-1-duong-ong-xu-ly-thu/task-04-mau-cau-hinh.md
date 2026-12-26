# Task 04 – Lõi đọc mẫu từ cấu hình

**Đọc trước:** [phần chung](README.md); thiết kế bộ đọc email §6.1, §6.3; `packages/email-parser/src/{config,types,table-fields,process-batch}.ts`.

## Phạm vi

`packages/email-parser/src/config.ts`, `types.ts`, `table-fields.ts`, `process-batch.ts`, `index.ts` và kiểm thử. Chỉ chuyển giá trị viết cứng sang cấu hình, không đổi hành vi với mẫu TPBank.

Không làm: vòng đời INC, liên hệ (Task 05). Luật `tower_v1` và câu mở đầu vẫn nằm trong mã.

## Hợp đồng riêng

Chữ ký ở phần chung. Thêm:

- `TPBANK_TMS_TEMPLATE`: đúng JSON ở thiết kế §6.1, trừ `id`, `version`, `mode` và bốn trường nằm trong mã; cộng `atm_name: { source: 'html_table', column: 'ATM NAME' }` và `options: { require_dmarc_pass: true, repeat_window_hours: 24 }`.
- `TPBANK_TMS_CONFIG = parserConfigFrom(TPBANK_TMS_TEMPLATE, { systemSenders: [], reviewRules: DEFAULT_REVIEW_RULES })`.
- `parserConfigFrom` chép mảng, không giữ tham chiếu tới đầu vào. `subjectRegex` dựng với cờ `u`.
- Nhận bảng trường khi dòng tiêu đề có đúng tập tên cột của `fields`, không phân biệt hoa thường và thứ tự (đang so với `EXPECTED_COLUMN_KEYS`).
- `terminal_no`: chạy regex trên **dòng đầu** của ô. `reference_no`: chạy trên cả ô, các dòng nối bằng `\n`. Cả hai lấy nhóm `group`, dựng với cờ `u`, cắt khoảng trắng; ra chuỗi rỗng thì là `null`.
- `stepValid` xét theo `fields.step.allowed`, không theo `TMS_STEPS`.
- Bỏ export `FIELD_COLUMNS`; kiểm thử lấy tên cột từ `TPBANK_TMS_TEMPLATE.fields`.

## Tiêu chí đạt

| ID | Ca | Khẳng định | Bỏ gì để đỏ |
|---|---|---|---|
| T04-01 | `[Hồi quy]` Bộ 70 thư | 34/34 trường khớp | – |
| T04-02 | `TPBANK_TMS_TEMPLATE` qua `emailTemplateDefinitionSchema` | Không lỗi, không đổi dữ liệu | – |
| T04-03 | Đổi tên cột `ATM ID` thành `Terminal` ở cả mẫu và HTML | Đọc được `terminalNo` | Còn viết cứng `'ATM ID'` |
| T04-04 | Mẫu tên cột mới, HTML tên cột cũ | `hasFieldTable = false` | Còn so với danh sách viết cứng |
| T04-05 | Mẫu có regex mã máy `^(\d{6})$`; mẫu có regex mã sự cố `^(X?)` với ô `N/A` | Ô 6 số đọc được, ô 8 số → `null`; mã sự cố → `null`, không phải `""` | Còn regex viết cứng; bỏ đổi rỗng thành `null` |
| T04-06 | `allowed` bỏ `Arrived`, thư `Arrived` | `stepValid = false` | Còn dùng `TMS_STEPS` |
| T04-07 | Sửa mảng đầu vào sau khi gọi `parserConfigFrom` | Cấu hình không đổi | Giữ tham chiếu |
| T04-08 | `[Hồi quy]` `reference_no` nằm ở dòng 2 của ô | Vẫn đọc được | – |

## Bẫy

- Các ca cũ trong `table-fields.test.ts` chỉ đổi lời gọi, không đổi giá trị mong đợi.
- Không thêm trường cấu hình ngoài thiết kế.

## Bằng chứng trong PR

Dòng `FAIL` của T04-03 đến 07; kết quả bộ 70 thư.

Kết quả nháp 25/12/2026: 132/132 kiểm thử hiện có của gói xanh (gồm bộ 70 thư) sau khi chỉ đổi lời gọi. T04-02 đến 08 chưa viết ca.
