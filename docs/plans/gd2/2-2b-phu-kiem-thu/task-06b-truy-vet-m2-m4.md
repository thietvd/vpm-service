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
Theo bốn bước ở "Cách điền M1" của Task 06. Thêm bốn điểm rút từ lượt soát 06a (8 lỗi ở lượt đầu):

1. **Mỗi vế của câu điều kiện phải có khẳng định riêng.** Câu có "tạo và sửa", "xem và sửa", hai loại phiên hay nhiều trường mà ca chỉ kiểm một vế thì tách điều kiện: vế có ca để `tests`, vế thiếu để `gap`. Không rút ngắn câu cho vừa ca.
2. **Phép thử ngược:** với mỗi điều kiện, nói được sửa mã sai kiểu nào thì ca đỏ. Ca chỉ kiểm mã trả về trong khi điều kiện nói về dữ liệu hay nhật ký thì không đủ.
3. **Ca giao diện dùng API giả** (`*.test.tsx`) chỉ chứng minh phần màn hình. Điều kiện về dữ liệu, quyền, nhật ký cần ca ở `apps/api/test/` hoặc `apps/web/e2e/real/`.
4. **Ca khóa, đồng thời** phải chạy trên PostgreSQL (P4 của phần chung).

Bảng dưới là đáp án viết từ đặc tả, không bớt điều kiện, không gộp; được tách thêm. Thấy đặc tả và mã lệch nhau thì ghi vào PR, không sửa câu theo mã. Cột ứng viên chỉ tìm theo tiêu đề, **chưa đọc thân ca**.

Tên ngắn: `m2/x`, `m3/x`, `m4/x` là `apps/api/test/<m>/x.e2e.test.ts` (trừ `m4/calendar-resolve`, `m3/system-helpers`, `m2/customer-config-tx` có đuôi `.test.ts`); `e2e:x` là `apps/web/e2e/real/x.spec.ts`.

## M2 – Khách hàng, liên hệ

| Điều kiện | Nội dung | Ca ứng viên |
|---|---|---|
| **FR-M2-01** `.create` | Tạo khách hàng đủ tên, tên khác, địa chỉ đăng ký, email, mức; đọc lại đúng từng trường | `m2/customers` "normalizes leading quotes/spaces on create…"; `e2e:customers` "10-4…" |
| `.required` | Thiếu tên hoặc thiếu địa chỉ đăng ký thì từ chối, không ghi | `m2/customers` "normalizes…"; tìm |
| `.level` | Mức chỉ nhận VIP, Medium, Normal hoặc trống | tìm |
| `.edit` | Sửa một trường giữ nguyên trường khác, có nhật ký giá trị cũ, mới | `m2/customers` "updates customer and writes diff audit_log"; `e2e:customers` "10-4…" |
| `.deactivate` | Ngừng dùng thì còn bản ghi và lọc được theo trạng thái | `m2/customers` "searches customers…"; `e2e:customers` "10-3…", "10-4…" |
| `.no-bank-account` | Không nhận, không trả trường tài khoản ngân hàng (D25) | `m2/customers` "normalizes… strict schema"; tìm |
| `.permission` | Có `customer.manage` mới ghi được; `COORD` chỉ xem; `ENG` không xem | `m2/customers` "enforces customer permissions…" |
| `.stale` | Hai người cùng sửa: người lưu sau nhận `409 STALE_VERSION`, dữ liệu người trước còn nguyên | `m2/record-version` "V-A1: $name…"; `e2e:customers` "10-11.S3…" |
| **FR-M2-02** `.create-edit` | Tạo và sửa liên hệ đủ tám trường, đọc lại đúng, có nhật ký | `m2/contacts` "rejects missing mobile_phone…"; `e2e:customer-contacts` "10-6…" |
| `.required` | Thiếu tên, giới tính hoặc di động thì từ chối; mỗi trường một lần thử | `m2/contacts` "rejects missing mobile_phone…"; tìm |
| `.permission` | `COORD`, `ADMIN` ghi được; vai trò khác bị từ chối | `m2/contacts`; `contracts/route-policy.test.ts` |
| `.stale` | Lưu sau nhận `409`, không ghi đè | `m2/record-version` "V-A1: $name…" |
| **FR-M2-03** `.link` | Gắn, gỡ liên hệ với máy; danh sách của máy đúng sau khi lưu; có nhật ký | `m3/equipment` ca gắn liên hệ; `e2e:equipment-detail` "13-E5…" |
| `.many` | Một liên hệ gắn được từ hai máy trở lên cùng lúc | tìm trong `m3/equipment`, `m3/import-contacts` |
| `.same-customer` | Liên hệ của khách hàng khác không gắn được vào máy | tìm trong `m3/equipment` |
| `.change-customer` | Máy còn liên hệ thì không đổi được khách hàng | `m3/equipment` "rejects changing customer_id…" |
| **FR-M2-04** `.customer-name` | Tìm khách hàng theo tên, không phân biệt hoa thường, ký tự `%`, `_` hiểu là chữ | `m2/customers` "searches customers case-insensitively…" |
| `.contact-name`, `.contact-phone` | Tìm liên hệ theo tên; tìm theo số điện thoại (hai điều kiện) | `e2e:customer-contacts` "10-6…"; tìm ca API |
| **FR-M2-05** `.customer`, `.branch`, `.contact` | Lưu tên có khoảng trắng đầu cuối và dấu `'` thừa ở đầu thì bản lưu đã sạch, cho từng loại (ba điều kiện) | `m2/customers` "normalizes…", "validates and manages branches…"; `m2/contacts`; `m3/import-writer-verification` "T284-07…" |
| **FR-M2-06** | `later: GĐ3` (form tạo ticket tay) | – |
| **FR-M2-07** `.create-edit` | Tạo, sửa chi nhánh đủ tên, địa chỉ, loại, công ty CIT, hai tọa độ; có nhật ký | `m2/customers` "validates and manages branches…"; `e2e:customers` "10-5…" |
| `.type-optional` | Loại không gửi hoặc `null` thì lưu trống; loại lạ bị từ chối, giữ giá trị cũ (D54) | `m2/customers` "D54:…" |
| `.coordinates` | Tọa độ 0 lưu được; ngoài ±90, ±180 bị từ chối | `m2/customers` "validates and manages branches…"; `e2e:customers` "10-5…" |
| `.equipment-fk` | Máy để trống chi nhánh được; chi nhánh của khách hàng khác bị từ chối | `m3/equipment` "validates required fields…"; `e2e:equipment-detail` "13-E4…" |
| `.signer-scope` | Gán chi nhánh cho `CUSTOMER_SIGNER`; chi nhánh khách hàng khác bị từ chối | `m2/signer-branches` cả hai ca |
| `.mgr-scope` | `later: GĐ3` (`CUSTOMER_MGR`, D66) | – |
| `.ticket-branch` | `later: GĐ3` (chi nhánh trên ticket) | – |
| **FR-M2-08** `.recipients` | Lưu, đọc lại đúng danh sách `To`, `Cc`; địa chỉ sai bị từ chối | `m2/customer-config` "returns default config…"; `e2e:customer-contacts` "10-7, 10-8…" |
| `.events` | Bật, tắt riêng từng sự kiện trong bảy sự kiện, đọc lại đúng từng cờ | `m2/customer-config` "returns default config…" |
| `.review-rules` | Khởi tạo đúng hai quy tắc của D10; sửa được; danh sách rỗng đã lưu vẫn là rỗng | `m2/customer-config`; `m2/customer-config-tx` "T06-12…" |
| `.review-rules-used` | Bộ đọc thư dùng đúng quy tắc đã lưu, không phân biệt hoa thường, cả `prefix` và `contains` | tìm trong `apps/api/test/m5/`, `packages/email-parser/` |
| `.permission-audit` | Chỉ `customer.manage` đọc, ghi được; nhật ký che với người khác | `m2/customer-config` "returns default config…" |
| `.first-save` | Hai người cùng lưu lần đầu: một `200`, một `409` | `m2/customer-config` "accepts exactly one…"; `m2/record-version` "V-A7…" |
| `.send`, `.duplicate-reply` | `later: GĐ3` (gửi thư theo cấu hình D9, D40; công tắc D65) | – |

## M3 – Thiết bị

| Điều kiện | Nội dung | Ca ứng viên |
|---|---|---|
| **FR-M3-01** `.create` | Tạo máy, đọc lại đúng các trường mục 6.3, có nhật ký | `m3/equipment` "validates required fields…"; `e2e:equipment-detail` "13-E3…" |
| `.required` | Thiếu S/N, loại máy, khách hàng hoặc trạm thì từ chối | `m3/equipment` "validates required fields…" |
| `.nullable` | Trống trạng thái, chi nhánh, mức SLA vẫn lưu được (D47, D48) | `m3/equipment`; `m3/import-equipment` "handles nullable fields…" |
| `.unique-serial` | S/N trùng bị từ chối, kể cả hai người tạo cùng lúc | `m3/equipment` "handles concurrent duplicate POST…" |
| `.edit` | Sửa ghi đúng dòng nhật ký theo trường; không đổi gì thì không có nhật ký | `m3/equipment` "PUT /equipment/{id} does full replacement…" |
| `.stale` | Lưu sau nhận `409 STALE_VERSION`, bản trước còn nguyên | `m3/record-version` "13V-1, 13V-2, 13V-9…", "13V-3…" |
| `.admin-only` | Không có `equipment.manage` thì không tạo, không sửa được | `m3/equipment-scope` "COORD scoped to HN…"; `e2e:equipment-detail` "13-E5…" |
| `.scope` | Máy ngoài phạm vi trạm: đọc, sửa, chuyển trạm đều như không tồn tại | `m3/equipment-scope` "narrow-scope equipment.manage…" |
| `.sensitive-read` | Bốn giá và BIOS chỉ trả cho người có quyền ở phiên `WEB`; xem BIOS có nhật ký | `m3/sensitive` "exposes price fields…", "GET /equipment/{id}/bios-password…" |
| `.sensitive-write` | Không có quyền thì không ghi được giá, BIOS; sửa trường khác giữ nguyên chúng | `m3/sensitive` "Điểm 2 & Fix 9…"; `e2e:equipment-detail` "13-E6…" |
| `.bios-encrypted` | BIOS lưu dạng mã hóa, không có trong nhật ký hay phản hồi khác | `m3/sensitive` "handles bios_password omit…" |
| `.excel-many` | Thêm hàng loạt qua Excel | `m3/import-equipment`; `e2e:excel` "14-E3…" |
| **FR-M3-02** mỗi bộ lọc một điều kiện: `.serial`, `.terminal`, `.type`, `.line`, `.station`, `.customer`, `.branch`, `.status`, `.service-status`, `.has-modules`, `.has-sla`, `.contract` | Lọc ra **đúng tập** máy: có máy khớp và máy không khớp trong dữ liệu | `m3/equipment` "filters GET /equipment…"; `m3/equipment-scope` "list: parent station…"; `e2e:equipment` "12-E2…" |
| `.combine` | Nhiều bộ lọc cùng lúc lấy phần giao | `m3/equipment-scope` "list: parent station combines…"; `e2e:equipment` "12-E2…" |
| `.scope-paging` | Tổng số và các trang chỉ tính máy trong phạm vi trạm | `m3/equipment-scope` "list: parent station returns…", "list: caller scoped to a child…" |
| **FR-M3-03** `.overwrite` | Ô có giá trị ghi đè phần đang có, kể cả phần người khác vừa sửa; ô trống giữ nguyên | `m3/import-equipment` "handles nullable fields…"; `e2e:excel` "14-E15…" |
| `.confirm-overwrite` | Hộp xác nhận nói rõ việc ghi đè, đủ hai ngôn ngữ | tìm trong `apps/web/src/pages/excel/` |
| `.branch-create` | Bật tùy chọn và có `customer.manage` mới tạo chi nhánh thiếu; mỗi tên một chi nhánh | `m3/import-equipment` "enforces equipment.manage…", "D52: matches…" |
| `.branch-merge` | Địa chỉ, loại lấy riêng từ dòng đầu có giá trị; giá trị khác chỉ cảnh báo | `m3/import-equipment` "Ca gộp D52…" (hai ca) |
| `.branch-concurrent` | Hai lượt nhập cùng lúc chỉ tạo một chi nhánh | `m3/import-writer-verification` "T04-02…" |
| `.dry-run` | Chạy thử không ghi gì, trả đúng số sẽ tạo và cảnh báo | `m3/import-equipment` "Ca đếm D52…" |
| `.modules-one-level` | Nhập module một cấp, nhận tệp xuất của iService, serial trống được (D53) | `m3/import-modules` "imports iService Export…" |
| `.modules-replace` | Nhập thay toàn bộ module của máy đó, ô trống thành trống, máy khác giữ nguyên | `m3/import-modules` "replaces all modules…" |
| `.modules-confirm` | Hộp xác nhận nói rõ thay toàn bộ cấu hình | tìm trong `apps/web/src/pages/excel/` |
| `.modules-skip-machine` | Chỉ nhập dòng hợp lệ: máy có một dòng lỗi thì bỏ cả máy | `m3/import-modules` "replaces all modules…"; `e2e:excel` "14-E5…" |
| `.contacts` | Nhập liên hệ: dùng lại liên hệ trùng, tạo mới liên hệ thiếu, giữ liên kết cũ | `m3/import-contacts` "reuses matching contact…"; `e2e:excel` "14-E10…" |
| `.contacts-concurrent` | Hai lượt nhập cùng lúc không tạo trùng liên hệ | `m3/import-writer-verification` "T04-01…" |
| `.scope` | Máy ngoài phạm vi trạm báo như không có, ở cả ba loại tệp (tách ba điều kiện) | `m3/import-equipment` "validates missing equipment_type…"; `m3/import-modules` "enforces station scope…"; `m3/import-contacts` "enforces station scope…" |
| `.rollback` | Lỗi giữa lúc ghi thì không còn gì, ở cả ba loại tệp (tách ba điều kiện) | `m3/import-equipment` "Ca đếm D52…"; `m3/import-modules` "rolls back…"; `m3/import-contacts` "rolls back…" |
| **FR-M3-04** `.basic`, `.install`, `.contacts`, `.modules`, `.log` | Năm khối hiện đúng dữ liệu của đúng máy (năm điều kiện) | `e2e:equipment-detail` "13-E1…"; tìm trong `apps/web/src/pages/equipment/` |
| `.scope` | Máy ngoài phạm vi: màn báo không tìm thấy, mọi API con `404` | `e2e:equipment-detail` "13-E2…" |
| `.log-mask` | Khối nhật ký che giá với người không có quyền | `m3/sensitive` "masks all 4 price fields…" |
| `.parts-log`, `.ticket-history` | `later: GĐ3` | – |
| **FR-M3-05** `.fields` | Mỗi nút đủ mã linh kiện, serial, serial hãng, phiên bản phần cứng, phần mềm, bảo hành, ngày sản xuất | `m3/import-modules` "imports iService…"; `m3/equipment` |
| `.tree` | Cây nhiều cấp hiện đúng cha con | `e2e:equipment-detail` "13-E12…"; tìm |
| `.same-machine` | Nút cha phải cùng máy | tìm (ràng buộc CSDL) |
| **FR-M3-06** `.found`, `.not-found`, `.not-in-use`, `.multiple` | Bốn kết quả của 5.3.1. `.not-found`: mã lạ, mã rỗng, thiếu số 0 đầu, sai loại mã. `.not-in-use`: trạng thái khác `IN_USE` và trạng thái trống, kèm trạng thái | `m3/lookup` "classifies IN_USE…", "matches exact string…"; `e2e:equipment` "12-E7…" |
| `.exact` | So chuỗi chính xác, giữ số 0 đầu; cắt khoảng trắng đầu cuối | `m3/lookup` "matches exact string…" |
| `.fields` | Kết quả chỉ gồm trường cho form, không có giá và BIOS | `m3/lookup` "matches exact string… strict 5.3.1 fields"; `e2e:equipment` "12-E6…" |
| `.scope` | Người dùng chỉ tra được máy trong phạm vi trạm | `m3/equipment-scope` "COORD scoped to HN…"; `e2e:equipment` "12-E7…" |
| `.type-case` | Loại máy so không phân biệt hoa thường (`I60XL`, `I60Xl`) | tìm trong `packages/email-parser/`, `apps/api/test/m5/`, `m3/equipment` |
| `.ticket-warning` | `later: GĐ3` (vẫn tạo ticket kèm cảnh báo) | – |
| **FR-M3-07** `.same-as-list` | Tệp xuất đúng các máy đang lọc, trong phạm vi trạm | `m3/equipment-scope` "export: parent station returns the same…"; `e2e:excel-export` "14-E7…" |
| `.price` | Chỉ người có quyền ở phiên `WEB` nhận cột giá; không bao giờ có BIOS | `m3/export` "downloads templates…", ba ca "việc 35…" |
| `.price-log` | Tệp có cột giá thì có nhật ký; không ghi được thì không trả tệp | `m3/export-audit` "171-1…", "171-5…" |
| `.recheck` | Mất quyền hoặc mất trạm trong lúc dựng tệp thì `403`, `409`, không trả tệp | `m3/export-audit` "171-7…", "183-1…", "183-8…" |
| **FR-M3-08** `.empty`, `.duplicate`, `.format` | Cảnh báo Terminal No. trống, trùng, sai định dạng (ba điều kiện) | `gap: #375`: chưa làm, chờ chủ dự án chốt giai đoạn |
| **FR-M3-09** | `later: GĐ4` | – |

## M4 – Mức SLA, lịch làm việc

| Điều kiện | Nội dung | Ca ứng viên |
|---|---|---|
| **FR-M4-01** `.levels` | Tạo, đổi tên, ngừng dùng mức; tên trùng bị từ chối; có nhật ký | `m4/sla-levels` "validates input constraints…"; `e2e:sla` "11-2, 11-3…" |
| `.commitments` | Mỗi mức khai riêng ba giờ cho không thay và có thay linh kiện, đọc lại đúng cả sáu ô | `m4/sla-levels` "seeds Service Level A..D…"; `e2e:sla` "11-2, 11-3…" |
| `.unset` | Mức A–D khởi tạo chưa có giờ, hiện "chưa khai", không hiện 0 | như trên |
| `.permission` | Không có `sla.manage` thì không đọc, không sửa được | `m4/sla-levels` "validates… blocks COORD"; `e2e:sla` "11-1 & 11-12…" |
| **FR-M4-02** `.assign` | Gán, đổi, bỏ mức SLA theo từng máy, có nhật ký | `m3/equipment` "PUT /equipment/{id}…"; `e2e:equipment-detail` "13-E3…" |
| `.inactive` | Mức đã ngừng không gán mới được, máy đang gắn vẫn giữ được, cả sửa tay và Excel (hai điều kiện) | `m3/equipment` "13V-11…"; `m3/import-equipment` "13N-2…"; `e2e:excel` "14-E14…" |
| `.ticket-copy`, `.missing-level` | `later: GĐ3` (bản sao cam kết; ticket thiếu mức, D56) | – |
| **FR-M4-03** `.hours` | Khai giờ ngày thường, thứ Bảy, Chủ nhật; nghỉ thì trống cả cặp; giờ sai bị từ chối | `m4/calendars` "seeds default calendar…", "validates HH:MM…" |
| `.default` | Lịch khởi tạo 08:30–18:00, thứ Bảy 08:30–12:00, Chủ nhật nghỉ, `+07:00` | `m4/calendars` "seeds default calendar…"; `e2e:sla` "11-6, 11-7…" |
| `.holidays` | Thêm, sửa, xóa ngày lễ của một lịch; ngày trùng bị từ chối | `m4/calendars` "seeds…", "validates…" |
| `.order` | Chọn lịch theo khách hàng + trạm → khách hàng → trạm → mặc định | `m4/calendar-resolve` "resolves exact scope priority…", "prefers CUSTOMER…" |
| `.climb` | Lên trạm cha ở cả lượt khách hàng + trạm và lượt trạm | `m4/calendar-resolve` "climbs to parent station…", "prefers CUSTOMER_STATION at parent MB…" |
| `.whole` | Dùng trọn lịch được chọn, không cộng ngày lễ của lịch khác (D55) | tìm trong `m4/calendar-resolve` |
| `.scope-view`, `.scope-edit` | Lịch của trạm mình, trạm cha, không gắn trạm, trạm khác: xem và sửa đúng bảng mục 3.2 (hai điều kiện) | `m4/calendar-scope` "%s: the five APIs…", "%s: the list" |
| `.count` | Đếm giờ làm việc đúng với cuối tuần, ngày lễ, không phụ thuộc múi giờ máy chủ | `packages/sla-engine/test/working-time.test.ts` |
| `.use-in-sla` | `later: GĐ3` (hạn SLA và cảnh báo sớm trên ticket) | – |
| **FR-M4-04** `.commitment`, `.calendar`, `.holiday`, `.config` | Mỗi loại: đổi thì có phiên bản mới, bản cũ còn nguyên, có nhật ký; không đổi thì không thêm phiên bản (bốn điều kiện) | `m4/sla-levels` "seeds…"; `m4/calendars` "seeds…"; `m4/sla-config` "returns default config…" |
| `.stale` | Lưu từ phiên bản cũ bị từ chối ở cả bốn loại, kể cả hai người lưu cùng lúc | `m4/sla-levels`, `m4/sla-config`, `m4/calendars` ca "concurrent"; "PUT /sla/holidays: id bản cũ…" |
| `.effective` | Phiên bản chưa tới ngày áp dụng thì chưa dùng | `m4/calendar-resolve` "skips future calendar…", "resolves…" |
| `.ticket-version` | `later: GĐ3` | – |
| **FR-M4-05** `.defaults` | Chưa khai thì 30 phút, 180 phút, không trừ tạm dừng, 13 giờ | `m4/sla-config` "returns default config…" |
| `.per-customer` | Lưu riêng từng khách hàng, đọc lại đủ bốn giá trị, khách hàng khác không đổi | `m4/sla-config`; `e2e:sla` "11-5, 11-15…" |
| `.warn-per-level` | Ngưỡng cảnh báo sớm khai riêng được theo mức SLA | tìm trong `m4/sla-levels` |
| `.permission` | Không có `sla.manage` thì từ chối | `m4/sla-config` "returns… 404/403" |
| `.use-warning`, `.use-pause` | `later: GĐ3` (cảnh báo sớm, trừ tạm dừng) | – |
| `.use-running-hours` | `later: GĐ4` (báo cáo) | – |

## Tiêu chí đạt

| ID | Kiểm | Khẳng định |
|---|---|---|
| T06b-01 | `node scripts/check-traceability.js` và `--report` | Thoát 0; `m2`, `m3`, `m4` không còn `pending`; đủ mọi mã ở bảng trên |
| T06b-02 | Bảng trong PR: mỗi điều kiện `due` một dòng gồm ca, dòng khẳng định `tệp:dòng`, sửa mã sai kiểu nào thì đỏ | Đủ dòng, không gộp |
| T06b-03 | Phá thử mã thật ít nhất 12 điều kiện, mỗi module bốn, ưu tiên quyền, phạm vi trạm, phiên bản | Dán dòng `FAIL` thật; phá qua plugin hoặc khôi phục ngay, `git status` sạch |
| T06b-04 | `pnpm lint`, `node --test scripts/traceability-rules.test.js` | Xanh |

PR nêu: danh sách `gap` kèm lý do (trưởng nhóm mở issue, đưa số trước khi gộp), ca ứng viên bị thay và vì sao, chỗ đặc tả và mã lệch nhau.
