# Task 13 – Cảnh báo mã máy (Terminal No.) trống, trùng, sai định dạng (#375)

> **Chờ chủ dự án duyệt**, chưa giao làm mã. Đối chiếu mã ở `dev` `36165b5`. Làm **trước khi chạy thử** (đợt 2.4): mã máy sai thì thư của ngân hàng không khớp được máy. Không thêm thư viện.

**Đọc trước:** đặc tả FR-M2-08, FR-M3-02, FR-M3-08, 5.3.1, 5.5.2 (dòng Terminal No.), 6.4 (`customer_config`), 9.2; thiết kế [m3-thiet-bi.md](../../../thiet-ke/m3-thiet-bi.md), [m2-khach-hang.md](../../../thiet-ke/m2-khach-hang.md).

## Chủ dự án đã chốt (31/12/2026)

| Loại | Khi nào cảnh báo |
|---|---|
| Trống | Máy đang sử dụng mà chưa có mã máy. Máy trong kho, đã thanh lý thì bỏ qua |
| Trùng | Từ hai máy đang sử dụng trở lên có cùng mã |
| Sai định dạng | Không đúng 8 chữ số. Chỉ áp cho máy của TPBank |

Chỉ cảnh báo, không chặn lưu hay nhập Excel. Màn thiết bị có bộ lọc "Mã máy cần kiểm tra", theo phạm vi trạm của người xem.

## Câu hỏi chờ chủ dự án

| # | Câu hỏi | Đề xuất |
|---|---|---|
| Q1 | Hệ thống nhận ra "máy của TPBank" bằng gì? Bảng khách hàng chỉ có tên, không có mã cố định; tên sửa được | Thêm một ô ở tab Cấu hình của khách hàng: **"Mã máy phải đủ 8 chữ số"**, mặc định tắt. Quản trị bật cho TPBank một lần. **Chưa bật thì lọc "Sai định dạng" luôn ra 0 máy**, nên việc bật ô và xem lại bộ lọc nằm trong danh sách chuẩn bị của đợt 2.4 |
| Q2 | Hai máy trùng mã nhưng khác trạm, người xem chỉ phụ trách một trạm: có báo không? | **Có báo** trên máy thuộc trạm của họ, vì thư vẫn bị khớp nhiều máy. Chỉ ghi "trùng với máy ngoài phạm vi của bạn", không nói máy nào, trạm nào, khách nào. Hệ quả: người có quyền sửa máy, bị giới hạn trạm, thử nhập một mã thì biết mã đó có đang dùng ở trạm khác không |
| Q3 | Máy đang sử dụng trùng mã với máy **trong kho, đang sửa hoặc đã thanh lý**: có báo không? Khi tìm máy cho thư, hệ thống đếm cả các máy này, nên thư vẫn bị coi là khớp nhiều máy. Quy tắc đã chốt chỉ tính hai máy đang sử dụng | **Có báo** trên máy đang sử dụng; máy kia không báo. Như vậy bộ lọc bắt được mọi trường hợp làm thư không khớp. Giữ quy tắc cũ thì đổi T13-02b thành cả hai máy đều không báo |
| Q4 | Sai định dạng có áp cho máy TPBank trong kho, đã thanh lý không? | **Không**, chỉ máy đang sử dụng, giống loại Trống |

## Quyền và dữ liệu thay đổi

- **Quyền:** không thêm, không bớt. Ai xem được danh sách thiết bị thì thấy cảnh báo, đúng phạm vi trạm đang có. Ô cấu hình mới theo quyền sửa cấu hình khách hàng hiện có (`customer.manage`).
- **Dữ liệu:** bảng `customer_config` thêm cột `terminal_no_8_digits` (boolean, bắt buộc, mặc định `false`). Không sửa dòng cũ nào khác. Hoàn tác: bỏ cột, chỉ mất lựa chọn của ô này.
- **API:** `GET /equipment` và tệp xuất Excel nhận thêm bộ lọc `terminal_issue`; dữ liệu máy trả thêm trường `terminal_no_issues`; `GET/PUT /customers/{id}/config` thêm `terminal_no_8_digits`. Không có API mới.

## Cách làm

**Quy tắc chung**
- "Đang sử dụng" lấy từ `IN_USE_STATUSES`, không viết lại chuỗi `'IN_USE'`. Máy có trạng thái trống hoặc trạng thái khác không bao giờ mang cảnh báo (Q4). Nhưng máy đó vẫn làm máy đang sử dụng cùng mã thành trùng (Q3).
- Cảnh báo tính lúc đọc, không lưu. So mã đúng từng ký tự như tra cứu ở 5.3.1. Trùng xét trên toàn hệ thống, mọi khách hàng, mọi trạng thái của máy kia, vì tra cứu (`equipment-lookup.service.ts`) cũng vậy.
- Một máy có thể vừa trùng vừa sai định dạng. Trống thì không có hai loại kia.
- Bộ lọc, nhãn trên dòng và tệp xuất dùng **cùng một** biểu thức điều kiện, để không lệch nhau.

**Hợp đồng**

```ts
// packages/shared/src/equipment.ts
export const TERMINAL_NO_ISSUES = ['EMPTY', 'DUPLICATE', 'FORMAT'] as const;   // cũng là thứ tự trả về
export type TerminalNoIssue = (typeof TERMINAL_NO_ISSUES)[number];
// listEquipmentQuerySchema: ANY = có ít nhất một loại. Giá trị khác, chuỗi rỗng: 400 như các bộ lọc enum khác
terminal_issue: z.enum(['ANY', ...TERMINAL_NO_ISSUES]).optional()
// EquipmentListItemDto (kéo theo EquipmentDetailDto)
terminal_no_issues: TerminalNoIssue[];
terminal_no_duplicate_out_of_scope: boolean;   // true: có trùng, và mọi máy trùng đều ngoài phạm vi người xem
// updateCustomerConfigSchema: thiếu trường (bản web cũ còn mở) thì giữ giá trị đang lưu; chưa có dòng cấu hình thì false
terminal_no_8_digits: z.boolean().optional()
// CustomerConfigDto
terminal_no_8_digits: boolean;
// CustomerConfigService, M3 gọi trong cùng giao dịch đọc, không tự đọc bảng của M2
listCustomerIdsWithEightDigitTerminalNo(tx: Db): Promise<number[]>
```

- Sai định dạng: có mã, khách đã bật ô, mã không khớp `^[0-9]{8}$`. Chỉ nhận chữ số `0`–`9`.
- `terminal_issue` kết hợp với mọi bộ lọc khác bằng "và". Nhật ký xuất tệp giữ nguyên quy tắc: chỉ ghi khi tệp có cột giá, và tự có bộ lọc mới vì đang ghi cả `query`.
- Lần lưu cấu hình đầu tiên ghi thêm một dòng nhật ký cho `terminal_no_8_digits`, kể cả khi là `false` (3 dòng thay vì 2). Lần sửa sau chỉ ghi khi ô này đổi.
- Tệp xuất Excel giữ nguyên cột.

**Màn hình**
- `EQ-01`: ô chọn "Mã máy cần kiểm tra" với năm giá trị Tất cả, Có vấn đề (`ANY`), Trống, Trùng, Sai định dạng. Lưu vào tùy chọn như sáu ô đang lưu. Nhãn từng loại đặt **cạnh S/N**, bằng chữ, không chỉ bằng màu: cột S/N luôn hiện, còn cột Mã máy người dùng ẩn được.
- `EQ-02`: khối thông tin cơ bản hiện cảnh báo từng loại. Có `terminal_no_duplicate_out_of_scope` thì ghi "trùng với máy ngoài phạm vi của bạn"; không thì ghi "trùng với máy khác, tìm theo mã máy ở danh sách để xem". Không làm nút mở danh sách: màn danh sách chủ ý không nhận mã máy từ địa chỉ trang.
- `CU-02`, tab Cấu hình: một ô đánh dấu, kèm câu giải thích ngắn.
- Lưu máy hay nhập Excel không thêm bước hỏi nào.

## Chia PR

| PR | Tệp | Mức | Cần trước |
|---|---|---|---|
| **13-1** API | `packages/shared`, `apps/api` (M2, M3, migration), `packages/api-client`, dữ liệu mẫu của web để biên dịch được, `scripts/traceability/m2.json` và `m3.json`; các ca đang khóa số dòng nhật ký cấu hình: `apps/api/test/m2/customer-config-fields.e2e.test.ts`, `apps/web/e2e/real/customer-contacts.spec.ts` | Rủi ro (cấu trúc CSDL, phạm vi dữ liệu): thêm một lượt soát bảo mật | – |
| **13-2** Màn | `apps/web` (`pages/equipment`, `pages/customers`, `queries/preferences.ts`, tệp ngôn ngữ, máy chủ giả), e2e | Vừa | 13-1 |

Trưởng nhóm sửa đặc tả (FR-M2-08, FR-M3-02, FR-M3-08, 6.4, 9.2, `EQ-01`, `EQ-02`, `CU-02`) và thiết kế M2, M3 theo đúng điều đã chốt, trong một PR tài liệu riêng gộp trước 13-1.

**Không làm:** chặn lưu, chặn nhập; tự sửa mã; thông báo đẩy; tô màu trong tệp Excel; bộ đếm ở trang chủ; quy tắc định dạng khác 8 chữ số.

## Tiêu chí đạt

| ID | Kiểm | Khẳng định |
|---|---|---|
| T13-01 | Trống | Máy `IN_USE` không có mã → đúng `['EMPTY']`; cùng máy ở từng trạng thái còn lại và trạng thái trống → `[]` |
| T13-02 | Trùng | (a) Hai máy `IN_USE` cùng mã → cả hai có `DUPLICATE`, kể cả khác khách hàng. (b) Một `IN_USE`, một ở từng trạng thái khác hoặc trống trạng thái → máy đầu `DUPLICATE`, máy kia `[]`. (c) Hai máy ngoài `IN_USE` cùng mã → `[]`; hai máy `IN_USE` cùng trống mã → chỉ `EMPTY`; khác nhau số 0 ở đầu → không trùng |
| T13-03 | Sai định dạng | Khách bật ô: 7 số, 9 số, có chữ, chữ số ngoài `0`–`9` → `FORMAT`; `00012345` → `[]`. Khách không bật, hoặc chưa có dòng cấu hình → `[]`. Khách bật ô, máy mã 7 số ở từng trạng thái khác `IN_USE` và trống trạng thái → `[]` |
| T13-04 | Hai loại cùng lúc | Hai máy cùng mã 7 số, khách bật ô → đúng `['DUPLICATE', 'FORMAT']` |
| T13-05 | Bộ lọc | Từng giá trị trả đúng tập id và đúng `total`, qua hai trang; `ANY` bằng hợp của ba loại, không lặp; ghép với `station_id` và `customer_id`; giá trị lạ → 400 |
| T13-06 | Phạm vi | Người phụ trách trạm A: không thấy máy trạm B ở bất kỳ giá trị lọc nào; máy A trùng máy B → `DUPLICATE` và `terminal_no_duplicate_out_of_scope = true`; thêm máy trùng ở trạm A, đang sử dụng hoặc trong kho → `false`. Phản hồi không chứa id, S/N, trạm, khách của máy B |
| T13-07 | Xuất Excel | Cùng bộ lọc ra đúng tập máy của danh sách; đủ cột như cũ. Phiên WEB có `equipment.view_sensitive`: nhật ký có `terminal_issue`. `COORD`: không ghi nhật ký, như ca 171-3 đang có |
| T13-08 | Cấu hình | Bật, tắt, thiếu trường (giữ giá trị), dòng đầu tiên thiếu trường (`false`), phiên bản cũ → 409, người không có `customer.manage` → 403; lần tạo có đúng 3 dòng nhật ký, lần chỉ đổi ô này đúng 1 dòng, đúng giá trị cũ và mới, người khác xem bị che |
| T13-09 | Không chặn | Tạo, sửa, nhập Excel máy trùng mã, sai định dạng vẫn thành công như trước |
| T13-10 | Migration | Nâng cấp trên CSDL đang có dữ liệu: mọi cột cũ giữ nguyên, cột mới là `false` |
| T13-11 | Tốc độ | 10.000 máy trên PostgreSQL: danh sách có `ANY` dưới 500 ms; ghi số đo có và không có bộ lọc vào PR |
| T13-12 | Màn `EQ-01` | Chọn từng giá trị gọi đúng tham số; xóa lọc, lưu tùy chọn, tải lại giữ đúng; nhãn từng loại ở cả hai ngôn ngữ, vẫn hiện khi ẩn cột Mã máy; vùng bấm 48×48 px ở hai khổ điện thoại |
| T13-13 | Màn `EQ-02`, `CU-02` | Ba loại cảnh báo, hai câu trùng trong và ngoài phạm vi; ô cấu hình lưu, xung đột phiên bản như các ô đang có |
| T13-14 | e2e thật | Bật ô cho khách, tạo máy 7 số, lọc "Sai định dạng" thấy đúng máy đó; sửa thành 8 số thì hết |

Đối chứng bắt buộc: bỏ riêng vế "đang sử dụng" ở từng loại trong ba loại; thêm vế đó vào máy trùng (T13-02b), vế loại chính nó khi tìm trùng, vế phạm vi của T13-06, vế khách đã bật ô. Mỗi lần bỏ phải có đúng ca tương ứng đỏ.

Bảng truy vết: bỏ `gap: #375` của `FR-M3-08.empty`, `.duplicate`, `.format`, trỏ tới T13-01, 02, 03; thêm điều kiện cho ô mới ở `FR-M2-08` trong `m2.json`.

## Bẫy

- Máy so trùng với chính nó thì mọi máy đều thành trùng.
- `NOT LIKE`, `!~` với mã trống trả `NULL`: đã loại trống trước rồi mới xét định dạng.
- Đếm `total` và lấy trang phải dùng cùng điều kiện, nối thêm bảng thì dòng bị nhân lên.
- `terminal_no_issues` cũng có ở phản hồi của thêm, sửa máy: tính sau khi ghi, trong cùng giao dịch.
- Xem số migration kế tiếp trên `dev` lúc làm, không lấy số trong tệp này.

## Bằng chứng

Dòng `FAIL` thật của từng đối chứng, số đo T13-11, ảnh màn ở hai khổ điện thoại, kết quả lint, typecheck, kiểm thử.
