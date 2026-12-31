# Task 06b – Truy vết M2, M3, M4

**Đọc trước:** [Task 06](task-06-truy-vet.md) (hợp đồng dữ liệu, luật, "Cách điền M1", bẫy); đặc tả mục 3.2, 3.3, 5.2, 5.3, 5.4, 6.2–6.4. Đối chiếu mã ở `975d68a`. Issue #376.

**Mục đích:** 22 yêu cầu của M2, M3, M4 đang ở `pending` chuyển thành điều kiện có ca chứng minh, hoặc có `gap` kèm issue.

## Phạm vi

| Tệp | Việc |
|---|---|
| `scripts/traceability/m2.json`, `m3.json`, `m4.json` | Thay mọi `pending` của `06b` bằng `due` có điều kiện, hoặc `later` có giai đoạn. `FR-M3-10` giữ nguyên |
| `scripts/traceability-rules.test.js` | Chỉ sửa nếu có ca đang đếm số `pending`; ghi lý do trong PR |

**Không làm:** sửa mã chạy thật, sửa đặc tả, viết hay sửa ca kiểm, sửa luật và công cụ truy vết, đổi `m1.json`, đổi `m5.json`. Ca thiếu ghi `gap`; PR bù ca làm riêng sau.

## Cách điền
Theo bốn bước ở "Cách điền M1" của Task 06. Thêm năm điểm rút từ lượt soát 06a (8 lỗi ở lượt đầu):

1. **Mỗi vế của câu điều kiện phải có khẳng định riêng.** Câu có "tạo và sửa", "xem và sửa", hai loại phiên hay nhiều trường mà ca chỉ kiểm một vế thì tách điều kiện: vế có ca để `tests`, vế thiếu để `gap`. Không rút ngắn câu cho vừa ca.
2. **Phép thử ngược:** với mỗi điều kiện, nói được sửa mã sai kiểu nào thì ca đỏ. Ca chỉ kiểm mã trả về trong khi điều kiện nói về dữ liệu hay nhật ký thì không đủ.
3. **Ca giao diện dùng API giả** (`*.test.tsx`) chỉ chứng minh phần màn hình. Điều kiện về dữ liệu, quyền, nhật ký cần ca ở `apps/api/test/` hoặc `apps/web/e2e/real/`.
4. **Quyền** viết theo mã quyền, không theo tên vai (D36). `contracts/route-policy.test.ts` chỉ chứng minh API đòi đúng quyền; vế "dữ liệu không đổi" cần ca riêng.
5. **Ca khóa, đồng thời** phải chạy trên PostgreSQL (P4 của phần chung).

Bảng dưới là đáp án viết từ đặc tả, không bớt điều kiện, không gộp; được tách thêm. Cột cuối ghi `later: GĐx` thì khai trường `later`, `text` lấy ở cột Nội dung; dòng ghi "Cả yêu cầu" thì khai `status: later` ở cấp yêu cầu. Nhiều mã trên một dòng: mỗi mã một điều kiện, `text` viết theo câu của dòng cho đúng loại đó. Thấy đặc tả và mã lệch nhau thì ghi vào PR, không sửa câu theo mã. Cột ứng viên chỉ tìm theo tiêu đề, **chưa đọc thân ca**.

Tên ngắn: `m2/x`, `m3/x`, `m4/x` là `apps/api/test/<m>/x.e2e.test.ts` (trừ `m4/calendar-resolve`, `m3/system-helpers`, `m2/customer-config-tx` có đuôi `.test.ts`); `contracts/x` là `apps/api/test/contracts/x`; `e2e:x` là `apps/web/e2e/real/x.spec.ts`.

## M2 – Khách hàng, liên hệ

| Điều kiện | Nội dung | Ca ứng viên |
|---|---|---|
| **FR-M2-01** `.create` | Tạo khách hàng đủ tên, tên khác, địa chỉ đăng ký, email, mức; đọc lại đúng từng trường, có nhật ký | `m2/customers` "normalizes leading quotes/spaces on create…"; `e2e:customers` "10-4…" |
| `.required` | Thiếu tên hoặc thiếu địa chỉ đăng ký thì từ chối, không ghi | `m2/customers` "normalizes…"; tìm |
| `.level` | Mức chỉ nhận VIP, Medium, Normal hoặc trống | tìm |
| `.edit` | Sửa một trường giữ nguyên trường khác, có nhật ký giá trị cũ, mới | `m2/customers` "updates customer and writes diff audit_log"; `e2e:customers` "10-4…" |
| `.deactivate` | Ngừng dùng thì còn bản ghi và lọc được theo trạng thái | `m2/customers` "searches customers…"; `e2e:customers` "10-3…", "10-4…" |
| `.no-bank-account` | Không nhận, không trả trường tài khoản ngân hàng (D25) | `m2/customers` "normalizes… strict schema"; tìm |
| `.permission` | Đọc cần `customer.view`, ghi cần `customer.manage`; thiếu quyền thì `403`, dữ liệu không đổi. `COORD` chỉ xem, `ENG` không xem | `m2/customers` "enforces customer permissions…"; `contracts/route-policy.test.ts` |
| `.stale` | Hai người cùng sửa: người lưu sau nhận `409 STALE_VERSION`, dữ liệu người trước còn nguyên | `m2/record-version` "V-A1: $name…"; `e2e:customers` "10-11.S3…" |
| **FR-M2-02** `.create-edit` | Tạo và sửa liên hệ đủ tám trường, đọc lại đúng, có nhật ký | `m2/contacts` "rejects missing mobile_phone…"; `e2e:customer-contacts` "10-6…" |
| `.required` | Thiếu tên, giới tính hoặc di động thì từ chối; giới tính ngoài danh mục cũng từ chối; mỗi trường một lần thử | `m2/contacts` "rejects missing mobile_phone…"; tìm |
| `.permission` | Đọc danh bạ cần `customer.view`, ghi cần `contact.manage`; `CUSTOMER_SIGNER` không đọc, không ghi được | `m2/contacts`; `contracts/route-policy.test.ts` |
| `.other-customer` | Sửa liên hệ qua đường dẫn của khách hàng khác thì `404`, dữ liệu không đổi | `m2/record-version` "V-A6: a branch or contact of another customer…" |
| `.stale` | Lưu sau nhận `409`, không ghi đè | `m2/record-version` "V-A1: $name…" |
| **FR-M2-03** `.link` | Gắn, gỡ liên hệ với máy; danh sách của máy đúng sau khi lưu; có nhật ký | `m3/equipment` "filters GET /equipment by equipment_line…" (phần gắn liên hệ nằm trong ca này, không có ca riêng); `e2e:equipment-detail` "13-E5…" |
| `.many` | Một liên hệ gắn được từ hai máy trở lên cùng lúc | tìm trong `m3/equipment`, `m3/import-contacts` |
| `.same-customer` | Liên hệ của khách hàng khác không gắn được vào máy | tìm trong `m3/equipment` |
| `.change-customer` | Máy còn liên hệ thì không đổi được khách hàng | `m3/equipment` "rejects changing customer_id…" |
| `.permission` | Gắn, gỡ cần `contact.manage`; thiếu thì `403`, liên kết không đổi | `contracts/route-policy.test.ts`; tìm trong `m3/equipment` |
| `.scope` | Máy ngoài phạm vi trạm thì `404`, liên kết không đổi | `m3/equipment-scope` "COORD scoped to HN…", "Fix 7…" |
| `.stale` | Thiếu hoặc sai kiểu `base_contact_ids` thì `400`; lệch tập đang lưu, kể cả hai người lưu cùng lúc, thì `409 STALE_VERSION`, liên kết còn nguyên, phiên bản máy không đổi | `m3/record-version` "13V-8…" (hai ca), "13V-9: a missing or invalid…" |
| **FR-M2-04** `.customer-name` | Tìm khách hàng theo tên, không phân biệt hoa thường, ký tự `%`, `_` hiểu là chữ | `m2/customers` "searches customers case-insensitively…" |
| `.contact-name`, `.contact-phone` | Tìm liên hệ theo tên; tìm theo số điện thoại (hai điều kiện) | `e2e:customer-contacts` "10-6…"; tìm ca API |
| **FR-M2-05** `.customer`, `.branch`, `.contact` | Tên có khoảng trắng đầu cuối và dấu `'` thừa ở đầu thì bản lưu đã sạch, cả khi tạo và khi sửa, cho từng loại (ba điều kiện) | `m2/customers` "normalizes…", "validates and manages branches…"; `m2/contacts`; `m3/import-writer-verification` "T284-07…" |
| **FR-M2-06** | Cả yêu cầu: form tạo ticket tay | `later: GĐ3` |
| **FR-M2-07** `.create-edit` | Tạo, sửa chi nhánh đủ tên, địa chỉ, loại, công ty CIT, hai tọa độ; có nhật ký | `m2/customers` "validates and manages branches…"; `e2e:customers` "10-5…" |
| `.required` | Thiếu tên chi nhánh thì từ chối khi tạo và khi sửa, không ghi | `m2/customers` "validates and manages branches…"; tìm |
| `.permission` | Đọc cần `customer.view`, tạo và sửa cần `customer.manage`; `COORD` chỉ xem | `contracts/route-policy.test.ts`; `e2e:customers` "10-1, 10-1b…" |
| `.stale` | Lưu từ phiên bản cũ thì `409 STALE_VERSION`, bản trước còn nguyên | `m2/record-version` "V-A1: $name…" |
| `.other-customer` | Sửa chi nhánh qua đường dẫn của khách hàng khác thì `404` | `m2/record-version` "V-A6: a branch or contact…" |
| `.type-optional` | Loại không gửi hoặc `null` thì lưu trống; loại lạ bị từ chối, giữ giá trị cũ (D54) | `m2/customers` "D54:…" |
| `.coordinates` | Tọa độ 0 lưu được; ngoài ±90, ±180 bị từ chối | `m2/customers` "validates and manages branches…"; `e2e:customers` "10-5…" |
| `.equipment-fk` | Máy để trống chi nhánh được; chi nhánh của khách hàng khác bị từ chối | `m3/equipment` "validates required fields…"; `e2e:equipment-detail` "13-E4…" |
| `.signer-scope` | Gán chi nhánh cho `CUSTOMER_SIGNER`; chi nhánh khách hàng khác bị từ chối | `m2/signer-branches` cả hai ca |
| `.signer-filter` | `CUSTOMER_SIGNER` chỉ thấy và ký ticket của chi nhánh được gán | `later: GĐ3` |
| `.mgr-ticket-filter` | `CUSTOMER_MGR` chỉ thấy ticket của khách hàng, chi nhánh được gán (D66) | `later: GĐ3` |
| `.mgr-equipment-filter` | `CUSTOMER_MGR` chỉ thấy máy và báo cáo của khách hàng, chi nhánh được gán (D66) | `later: GĐ4` |
| `.ticket-branch` | Ticket lấy chi nhánh từ máy; điều phối viên bổ sung hoặc sửa được trên ticket (D56) | `later: GĐ3` |
| **FR-M2-08** `.recipients` | Lưu, đọc lại đúng danh sách `To`, `Cc`; địa chỉ sai bị từ chối | `m2/customer-config` "returns default config…"; `e2e:customer-contacts` "10-7, 10-8…" |
| `.events` | Bật, tắt riêng từng sự kiện trong bảy sự kiện, đọc lại đúng từng cờ | `m2/customer-config` "returns default config…" |
| `.review-rules` | Khởi tạo đúng hai quy tắc của D10; sửa được; danh sách rỗng đã lưu vẫn là rỗng | `m2/customer-config`; `m2/customer-config-tx` "T06-12…" |
| `.review-rules-used` | Bộ đọc thư dùng đúng quy tắc đã lưu, không phân biệt hoa thường, cả `prefix` và `contains` | tìm trong `apps/api/test/m5/`, `packages/email-parser/` |
| `.permission` | Đọc và ghi cấu hình đều cần `customer.manage` | `m2/customer-config` "returns default config…"; `contracts/route-policy.test.ts` |
| `.audit` | Lưu cấu hình có dòng nhật ký đủ giá trị cũ, mới cho người có `customer.manage`; người khác thấy `***` | `m2/customer-config` "returns default config…" |
| `.stale` | Sửa cấu hình đã lưu bằng `base_version` cũ hoặc `null` thì `409`, bản trước còn nguyên | `m2/record-version` "V-A1: $name…", "V-A2: unchanged PUT…" |
| `.first-save` | Hai người cùng lưu lần đầu: một `200`, một `409` | `m2/customer-config` "accepts exactly one…"; `m2/record-version` "V-A7…" |
| `.send` | Thư báo gửi đúng người nhận và sự kiện đã cấu hình (D9, D40) | `later: GĐ3` |
| `.duplicate-reply` | Công tắc thư trả lời khi trùng mã sự cố, mặc định tắt (D65) | `later: GĐ3` |

## M3 – Thiết bị

| Điều kiện | Nội dung | Ca ứng viên |
|---|---|---|
| **FR-M3-01** `.create` | Tạo máy, đọc lại đúng các trường mục 6.3, có nhật ký; `terminal_no` giữ số 0 đầu, rỗng thành trống | `m3/equipment` "validates required fields…"; `e2e:equipment-detail` "13-E3…" |
| `.required` | Thiếu S/N, loại máy, khách hàng hoặc trạm thì từ chối | `m3/equipment` "validates required fields…" |
| `.nullable` | Trống trạng thái, chi nhánh, mức SLA vẫn lưu được (D47, D48) | `m3/equipment`; `m3/import-equipment` "handles nullable fields…" |
| `.unique-serial` | S/N trùng bị từ chối khi tạo, khi sửa, và khi hai người tạo cùng lúc | `m3/equipment` "handles concurrent duplicate POST…" |
| `.edit` | Sửa ghi đúng dòng nhật ký theo trường; không đổi gì thì không có nhật ký | `m3/equipment` "PUT /equipment/{id} does full replacement…" |
| `.stale` | Lưu sau nhận `409 STALE_VERSION`, bản trước còn nguyên | `m3/record-version` "13V-1, 13V-2, 13V-9…", "13V-3…" |
| `.write-permission` | Không có `equipment.manage` thì không tạo, không sửa được, dữ liệu không đổi | `m3/equipment-scope` "COORD scoped to HN…"; `e2e:equipment-detail` "13-E5…" |
| `.read-permission` | Không có `equipment.view` thì danh sách, chi tiết và bốn API đọc bảng con của máy (`modules`, `contacts`, `log`, `tickets`) trả `403` | `contracts/route-policy.test.ts`; `e2e:equipment` "12-1…" |
| `.scope` | Máy ngoài phạm vi trạm: đọc, sửa, chuyển trạm đều như không tồn tại | `m3/equipment-scope` "narrow-scope equipment.manage…" |
| `.sensitive-read` | Bốn giá và BIOS chỉ trả cho người có quyền ở phiên `WEB`; xem BIOS có nhật ký | `m3/sensitive` "exposes price fields…", "GET /equipment/{id}/bios-password…" |
| `.sensitive-write-deny` | Thiếu `equipment.view_sensitive`, hoặc ở phiên `APP` dù có quyền, mà gửi giá hay BIOS (kể cả `null`) thì `403`, dữ liệu không đổi | `m3/sensitive` "Điểm 2 & Fix 9…", "việc 35 (APP -> opposite web header)…" |
| `.sensitive-write-allow` | Người có quyền ở phiên `WEB` ghi được, gửi `null` thì xóa; không gửi thì giữ nguyên | `m3/sensitive` "13V-10: ADMIN omitting prices…"; `e2e:equipment-detail` "13-E6…" |
| `.bios-encrypted` | BIOS lưu dạng mã hóa, không có trong nhật ký hay phản hồi khác | `m3/sensitive` "handles bios_password omit…" |
| `.excel-many` | Thêm hàng loạt qua Excel | `m3/import-equipment`; `e2e:excel` "14-E3…" |
| **FR-M3-02** mỗi bộ lọc một điều kiện: `.serial`, `.terminal`, `.type`, `.line`, `.station`, `.customer`, `.branch`, `.status`, `.service-status`, `.has-modules`, `.has-sla`, `.contract` | `text` theo mẫu "Lọc theo <tên lọc> ra đúng tập máy khớp, không có máy không khớp". `.station`: trạm cha gồm máy của trạm con, cháu trong phạm vi người gọi. `.has-modules`, `.has-sla`: đủ cả có và không. `.status`: cả tám giá trị nhận được | `m3/equipment` "filters GET /equipment…"; `m3/equipment-scope` "list: parent station…"; `e2e:equipment` "12-E2…" |
| `.combine` | Nhiều bộ lọc cùng lúc lấy phần giao | `m3/equipment-scope` "list: parent station combines…"; `e2e:equipment` "12-E2…" |
| `.scope-paging` | Tổng số và các trang chỉ tính máy trong phạm vi trạm | `m3/equipment-scope` "list: parent station returns…", "list: caller scoped to a child…" |
| **FR-M3-03** `.overwrite` | Ô có giá trị ghi đè phần đang có, kể cả phần người khác vừa sửa; ô trống giữ nguyên | `m3/import-equipment` "handles nullable fields…"; `e2e:excel` "14-E15…" |
| `.version` | Nhập thiết bị có đổi dữ liệu thì tăng phiên bản máy; không đổi, hoặc nhập module, liên hệ thì không tăng | `m3/record-version` "13V-6…" |
| `.permission` | Ba API nhập và ba tệp mẫu cần `equipment.manage`; thiếu thì `403`, không ghi | `m3/import-equipment` "enforces equipment.manage…"; `contracts/route-policy.test.ts`; `e2e:excel` "14-E11…" |
| `.sensitive` | Cột giá, BIOS: thiếu quyền hoặc ở phiên `APP` thì `403`, không ghi; có quyền mà để ô trống thì giữ nguyên | `m3/import-equipment` "enforces equipment.manage…", "việc 35…"; `e2e:excel` "14-E9…" |
| `.audit` | Nhập thật ghi nhật ký từng máy, module, liên hệ đã đổi; chạy thử không ghi | `m3/import-equipment`, `m3/import-modules`, `m3/import-contacts` |
| `.confirm-overwrite` | Hộp xác nhận nói rõ việc ghi đè, đủ hai ngôn ngữ | tìm trong `apps/web/src/pages/excel/` |
| `.branch-create` | Chỉ tạo chi nhánh thiếu khi bật tùy chọn **và** có `customer.manage`; tên trống thì không tạo; thiếu loại thì lưu trống | `m3/import-equipment` "enforces equipment.manage…", "D52: matches…" |
| `.branch-match` | Khớp theo khách hàng và tên đã chuẩn hóa, không phân biệt hoa thường; có rồi thì dùng lại; mỗi tên mới chỉ tạo một chi nhánh | `m3/import-equipment` "D52: matches…"; `e2e:excel` "14-E4…" |
| `.branch-merge` | Địa chỉ, loại lấy riêng từ dòng đầu có giá trị; giá trị khác chỉ cảnh báo | `m3/import-equipment` "Ca gộp D52…" (hai ca) |
| `.branch-concurrent` | Hai lượt nhập cùng lúc chỉ tạo một chi nhánh | `m3/import-writer-verification` "T04-02…" |
| `.dry-run` | Chạy thử không ghi gì; cả chạy thử và nhập thật đều trả danh sách chi nhánh sẽ tạo hoặc đã tạo và cảnh báo | `m3/import-equipment` "Ca đếm D52…" |
| `.modules-one-level` | Nhập module một cấp, nhận tệp xuất của iService, serial trống được (D53) | `m3/import-modules` "imports iService Export…" |
| `.modules-replace` | Nhập thay toàn bộ module của máy đó, ô trống thành trống, máy khác giữ nguyên | `m3/import-modules` "replaces all modules…" |
| `.modules-confirm` | Hộp xác nhận nói rõ thay toàn bộ cấu hình, đủ hai ngôn ngữ | tìm trong `apps/web/src/pages/excel/` |
| `.modules-skip-machine` | Chỉ nhập dòng hợp lệ: máy có một dòng lỗi thì bỏ cả máy | `m3/import-modules` "replaces all modules…"; `e2e:excel` "14-E5…" |
| `.contacts` | Nhập liên hệ: dùng lại liên hệ trùng, tạo mới liên hệ thiếu, giữ liên kết cũ | `m3/import-contacts` "reuses matching contact…"; `e2e:excel` "14-E10…" |
| `.contacts-concurrent` | Hai lượt nhập cùng lúc không tạo trùng liên hệ | `m3/import-writer-verification` "T04-01…" |
| `.scope-equipment` | Nhập thiết bị: máy đã có ở trạm ngoài phạm vi báo `OUT_OF_SCOPE` tại `serial_no`, không ghi, không lộ trường khác của máy (kế hoạch 1.2, mục `POST /equipment/import`) | `m3/import-equipment` "validates missing equipment_type…" |
| `.scope-equipment-station` | Nhập thiết bị: trạm của dòng ngoài phạm vi báo `OUT_OF_SCOPE` tại `station_name`, cả khi tạo mới lẫn cập nhật; không ghi máy, không tạo chi nhánh | `m3/import-equipment` "validates missing equipment_type…" |
| `.scope-modules`, `.scope-contacts` | Máy ngoài phạm vi trạm không ghi, báo như không có (mỗi loại tệp một điều kiện) | `m3/import-modules` "enforces station scope…"; `m3/import-contacts` "enforces station scope…" |
| `.rollback-equipment`, `.rollback-modules`, `.rollback-contacts` | Lỗi giữa lúc ghi thì mọi bảng như trước (mỗi loại tệp một điều kiện) | `m3/import-equipment` "Ca đếm D52…"; `m3/import-modules` "rolls back…"; `m3/import-contacts` "rolls back…" |
| **FR-M3-04** `.basic`, `.install`, `.contacts`, `.modules`, `.log` | Mỗi khối (thông tin cơ bản, lắp đặt, người liên hệ, cấu hình module, nhật ký thay đổi) hiện đúng dữ liệu của đúng máy | `e2e:equipment-detail` "13-E1…"; tìm trong `apps/web/src/pages/equipment/` |
| `.seven-blocks` | Màn có đủ bảy khối; hai khối nhật ký thay linh kiện, lịch sử ticket hiện trạng thái chưa có dữ liệu | `e2e:equipment-detail` "13-E1…" |
| `.tickets-api` | `GET /equipment/{id}/tickets` kiểm quyền, phạm vi trạm và trả trang rỗng | `contracts/route-policy.test.ts`; `m3/equipment-scope`; tìm |
| `.scope` | Máy ngoài phạm vi: màn báo không tìm thấy, mọi API con `404` | `e2e:equipment-detail` "13-E2…" |
| `.log-mask` | Khối nhật ký che giá với người thiếu quyền và ở phiên `APP` | `m3/sensitive` "masks all 4 price fields…", "việc 35 (APP -> opposite web header)…" |
| `.parts-log` | Khối nhật ký thay linh kiện hiện dữ liệu thật của máy | `later: GĐ3` |
| `.ticket-history` | Khối lịch sử ticket hiện dữ liệu thật của máy | `later: GĐ3` |
| **FR-M3-05** `.fields` | Mỗi nút đủ mã linh kiện, serial, serial hãng, phiên bản phần cứng, phần mềm, bảo hành, ngày sản xuất | `m3/import-modules` "imports iService…"; `m3/equipment` |
| `.tree` | Cây nhiều cấp hiện đúng cha con | `e2e:equipment-detail` "13-E12…"; tìm |
| `.same-machine` | Nút cha phải cùng máy | tìm (ràng buộc CSDL) |
| **FR-M3-06** `.found` | Mã khớp đúng một máy `IN_USE` thì `TIM_THAY` kèm thông tin máy, cho cả S/N và Terminal No. | `m3/lookup` "matches exact string…", "classifies IN_USE…" |
| `.not-found` | Mã lạ, mã rỗng, thiếu số 0 đầu, sai loại mã đều `KHONG_TIM_THAY` | `m3/lookup` "matches exact string…"; `e2e:equipment` "12-E7…" |
| `.not-in-use` | Khớp một máy có trạng thái khác `IN_USE` hoặc trống thì `KHONG_CON_SU_DUNG` kèm trạng thái | `m3/lookup` "classifies IN_USE…" |
| `.multiple` | Khớp từ hai máy trở lên, cùng hay khác khách hàng, thì `NHIEU_KET_QUA` kèm danh sách (`docs/thiet-ke/m3-thiet-bi.md` mục 3) | `m3/lookup` "classifies IN_USE…", "handles multiple machines in same customer…" |
| `.permission` | Thiếu `equipment.view` thì không tra được | `contracts/route-policy.test.ts` |
| `.exact` | So chuỗi chính xác, giữ số 0 đầu; cắt khoảng trắng đầu cuối | `m3/lookup` "matches exact string…" |
| `.fields` | Kết quả chỉ gồm trường cho form, không có giá và BIOS | `m3/lookup` "matches exact string… strict 5.3.1 fields"; `e2e:equipment` "12-E6…" |
| `.scope` | Người dùng chỉ tra được máy trong phạm vi trạm | `m3/equipment-scope` "COORD scoped to HN…"; `e2e:equipment` "12-E7…" |
| `.type-case` | Loại máy so không phân biệt hoa thường (`I60XL`, `I60Xl`) | tìm trong `packages/email-parser/`, `apps/api/test/m5/`, `m3/equipment` |
| `.ticket-warning` | Máy không còn sử dụng vẫn tạo được ticket, kèm cờ cảnh báo | `later: GĐ3` |
| **FR-M3-07** `.same-as-list` | Tệp xuất đúng các máy đang lọc, trong phạm vi trạm | `m3/equipment-scope` "export: parent station returns the same…"; `e2e:excel-export` "14-E7…" |
| `.permission` | Thiếu `equipment.view` thì `403`, không trả tệp | `contracts/route-policy.test.ts` |
| `.price` | Chỉ người có quyền ở phiên `WEB` nhận cột giá; không bao giờ có BIOS | `m3/export` "downloads templates…", ba ca "việc 35…" |
| `.price-log` | Tệp có cột giá, kể cả 0 dòng, ghi đúng một dòng nhật ký gồm số dòng, bộ lọc, không ghi giá; tệp không có cột giá thì không ghi | `m3/export-audit` "171-1…", "171-2…", "171-3…" |
| `.price-log-required` | Không ghi được nhật ký thì không trả tệp | `m3/export-audit` "171-5…" |
| `.price-log-mask` | Người thiếu quyền xem giá hoặc không có tất cả trạm vẫn thấy có lần xuất, `new_value` hiện `***` | `m3/export-audit` "171-6…" |
| `.recheck-session` | Mất phiên hoặc bị khóa trong lúc dựng tệp thì `401`, không trả tệp | `m3/export-audit` ca `183-5…` |
| `.recheck-permission` | Mất quyền xem máy hoặc quyền xem giá trong lúc dựng tệp thì `403`, không trả tệp | `m3/export-audit` "171-7…", ca `183-5…`, "183-8…" |
| `.recheck-scope` | Có máy trong tệp ra khỏi phạm vi thì `409 EXPORT_SCOPE_CHANGED`; phạm vi đổi mà mọi máy còn trong phạm vi thì vẫn trả tệp | `m3/export-audit` "183-1…", "183-4a…", "183-4b…" |
| **FR-M3-08** `.empty`, `.duplicate`, `.format` | Cảnh báo Terminal No. trống, trùng, sai định dạng (ba điều kiện) | `gap: #375`: chưa làm, chờ chủ dự án chốt giai đoạn |
| **FR-M3-09** | Cả yêu cầu | `later: GĐ4` |

## M4 – Mức SLA, lịch làm việc

| Điều kiện | Nội dung | Ca ứng viên |
|---|---|---|
| **FR-M4-01** `.levels` | Tạo, đổi tên, ngừng dùng mức; tên trùng bị từ chối; có nhật ký | `m4/sla-levels` "validates input constraints…"; `e2e:sla` "11-2, 11-3…" |
| `.commitments` | Mỗi mức khai riêng ba giờ cho không thay và có thay linh kiện, đọc lại đúng cả sáu ô | `m4/sla-levels` "seeds Service Level A..D…"; `e2e:sla` "11-2, 11-3…" |
| `.unset` | Mức A–D khởi tạo chưa có giờ, hiện "chưa khai", không hiện 0 | như trên |
| `.permission` | Không có `sla.manage` thì không đọc, không sửa được mức và giờ cam kết | `m4/sla-levels` "validates… blocks COORD"; `e2e:sla` "11-1 & 11-12…" |
| **FR-M4-02** `.assign` | Gán, đổi, bỏ mức SLA theo từng máy, có nhật ký | `m3/equipment` "PUT /equipment/{id}…"; `e2e:equipment-detail` "13-E3…" |
| `.inactive-new` | Mức đã ngừng không gán mới được, cả sửa tay và nhập Excel | `m3/equipment` "13V-11…"; `m3/import-equipment` "13N-2…" |
| `.inactive-keep` | Máy đang gắn mức đã ngừng vẫn lưu, vẫn nhập Excel được mà giữ mức đó | `m3/equipment` "13V-11…"; `e2e:excel` "14-E14…" |
| `.ticket-copy` | Ticket lưu bản sao giờ cam kết lúc tạo, đổi mức của máy không ảnh hưởng ticket cũ | `later: GĐ3` |
| `.missing-level` | Máy chưa có mức SLA: ticket hiển thị, cảnh báo, báo cáo theo D56 | `later: GĐ3` |
| **FR-M4-03** `.hours` | Khai giờ ngày thường, thứ Bảy, Chủ nhật; nghỉ thì trống cả cặp; giờ sai bị từ chối | `m4/calendars` "seeds default calendar…", "validates HH:MM…" |
| `.default` | Lịch khởi tạo 08:30–18:00, thứ Bảy 08:30–12:00, Chủ nhật nghỉ, `+07:00` | `m4/calendars` "seeds default calendar…"; `e2e:sla` "11-6, 11-7…" |
| `.create-kinds` | Tạo được lịch theo khách hàng và trạm, theo khách hàng, theo trạm; trùng phạm vi, kể cả hai người tạo cùng lúc, thì từ chối | `m4/calendars` "handles concurrent POST same scope…"; `e2e:sla` "11-6, 11-7…" |
| `.permission` | Không có `sla.manage` thì mọi API lịch, ngày lễ trả `403` | `m4/calendars` "validates HH:MM…"; `contracts/route-policy.test.ts` |
| `.holidays` | Thêm, sửa, xóa ngày lễ của một lịch; ngày trùng bị từ chối | `m4/calendars` "seeds…", "validates…" |
| `.order` | Chọn lịch theo khách hàng + trạm → khách hàng → trạm → mặc định | `m4/calendar-resolve` "resolves exact scope priority…", "prefers CUSTOMER…" |
| `.climb` | Lên trạm cha ở cả lượt khách hàng + trạm và lượt trạm | `m4/calendar-resolve` "climbs to parent station…", "prefers CUSTOMER_STATION at parent MB…" |
| `.whole` | Dùng trọn lịch được chọn, không cộng ngày lễ của lịch khác (D55) | tìm trong `m4/calendar-resolve` |
| `.scope-view` | Người theo trạm xem được lịch của trạm mình, trạm con, trạm cha tới gốc và lịch không gắn trạm; lịch trạm khác `404` và không có trong danh sách | `m4/calendar-scope` "%s: the five APIs…", "%s: the list" |
| `.scope-edit` | Người theo trạm chỉ tạo, sửa giờ, sửa ngày lễ ở lịch của trạm mình và trạm con; lịch trạm cha, lịch không gắn trạm `403`; trạm khác `404`; bị từ chối thì không ghi | `m4/calendar-scope` "%s: the five APIs…", "creates the calendar of the own station…" |
| `.can-edit` | `can_edit` do máy chủ trả đúng với quyền sửa thật | `m4/calendar-scope` "%s: the list" |
| `.resolve-any` | Chọn lịch để tính không phụ thuộc phạm vi người đang xem | `m4/calendar-scope` "`resolve` still finds…" |
| `.count` | Đếm giờ làm việc đúng với cuối tuần, ngày lễ, không phụ thuộc múi giờ máy chủ | `packages/sla-engine/test/working-time.test.ts` "%s (%s -> %s)", "counts working time on Sunday…", "T06-09 produces same results…" |
| `.use-in-sla` | Hạn SLA và cảnh báo sớm của ticket tính theo lịch được chọn | `later: GĐ3` |
| **FR-M4-04** `.commitment`, `.calendar`, `.holiday`, `.config` | Mỗi loại: đổi thì có phiên bản mới, bản cũ còn nguyên, có nhật ký; không đổi thì không thêm phiên bản (bốn điều kiện) | `m4/sla-levels` "seeds…"; `m4/calendars` "seeds…"; `m4/sla-config` "returns default config…" |
| `.stale` | Lưu từ phiên bản cũ bị từ chối ở cả bốn loại, kể cả hai người lưu cùng lúc | `m4/sla-levels`, `m4/sla-config`, `m4/calendars` ca "concurrent"; "PUT /sla/holidays: id bản cũ…" |
| `.effective` | Phiên bản chưa tới ngày áp dụng thì chưa dùng | `m4/calendar-resolve` "skips future calendar…", "resolves…" |
| `.ticket-version` | Ticket lưu phiên bản cấu hình đã dùng để tính lại được | `later: GĐ3` |
| **FR-M4-05** `.defaults` | Chưa khai thì 30 phút, 180 phút, không trừ tạm dừng, 13 giờ | `m4/sla-config` "returns default config…" |
| `.per-customer` | Lưu riêng từng khách hàng, đọc lại đủ bốn giá trị, khách hàng khác không đổi | `m4/sla-config`; `e2e:sla` "11-5, 11-15…" |
| `.warn-per-level` | Ngưỡng cảnh báo sớm khai riêng được theo mức SLA | tìm trong `m4/sla-levels` |
| `.permission` | Không có `sla.manage` thì không đọc, không sửa được | `m4/sla-config` "returns… 404/403"; `contracts/route-policy.test.ts` |
| `.use-feedback` | Ngưỡng Feedback được dùng khi đánh giá ticket | `later: GĐ3` |
| `.use-warning` | Ngưỡng cảnh báo sớm được dùng cho ticket (D17, D41) | `later: GĐ3` |
| `.use-pause` | Cờ trừ tạm dừng được dùng khi tính SLA (D22) | `later: GĐ3` |
| `.use-running-hours` | Số giờ chạy máy mỗi ngày được dùng trong báo cáo | `later: GĐ4` |

## Tiêu chí đạt

| ID | Kiểm | Khẳng định |
|---|---|---|
| T06b-01 | `node scripts/check-traceability.js` và `--report` | Thoát 0; `m2`, `m3`, `m4` không còn `pending`; đủ mọi mã ở bảng trên |
| T06b-02 | Bảng trong PR: mỗi điều kiện `due` một dòng gồm ca, dòng khẳng định `tệp:dòng`, sửa mã sai kiểu nào thì đỏ | Đủ dòng, không gộp |
| T06b-03 | Phá thử mã thật ít nhất 12 điều kiện, mỗi module bốn, ưu tiên quyền, phạm vi trạm, phiên bản | Dán dòng `FAIL` thật; phá qua plugin hoặc khôi phục ngay, `git status` sạch |
| T06b-04 | `pnpm lint`, `node --test scripts/traceability-rules.test.js` | Xanh |

**Số issue của `gap` mới:** worker ghi tạm `#376`; trưởng nhóm mở issue và thay bằng số thật trước khi gộp. Luật cấm `#0`. `gap` đã có số riêng thì giữ số đó.

PR nêu: danh sách `gap` kèm lý do, ca ứng viên bị thay và vì sao, chỗ đặc tả và mã lệch nhau.
