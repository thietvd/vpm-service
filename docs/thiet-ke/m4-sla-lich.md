# M4 – Mức SLA, lịch làm việc và cấu hình SLA

Yêu cầu: đặc tả mục 5.4, 6.4; D17, D22, D41, D49, D50, D55, D56. Mã: `apps/api/src/modules/m4-sla-config/`, kiểu dùng chung ở `packages/shared/src/schemas/sla.ts`. Rà với mã ngày 26/12/2026 (`67f1a54`), riêng phần phạm vi trạm ở mục 2 theo #298. Lấy từ kế hoạch đợt 1.2, Task 6. Công thức tính SLA thuộc M6 (đặc tả 5.6).

GĐ2 dùng M4 ở một chỗ: lịch làm việc cho cảnh báo thư chờ quá 15 phút **trong giờ làm việc** ([bo-doc-email.md](bo-doc-email.md) §11).

## 1. Dữ liệu và phiên bản

| Bảng | Duy nhất theo | Phiên bản |
|---|---|---|
| `sla_level` | `lower(name)` | Không; ngừng dùng bằng `active` |
| `sla_commitment` | `(sla_level_id, with_part, version)` | `version` |
| `work_calendar` | `(customer_id, station_id, version)`, `NULL` tính là bằng nhau | `version`, `effective_from` |
| `holiday` | `(calendar_id, date)` | Theo phiên bản lịch chứa nó |
| `sla_config` | `(customer_id, rule_version)` | `rule_version` |

- **Không sửa dòng cũ (FR-M4-04):** mỗi thay đổi chèn dòng mới, phiên bản tăng 1. Giá trị không đổi thì không tạo phiên bản. Nhờ vậy ticket lưu phiên bản đã dùng là tính lại được.
- Lệnh ghi gửi `base_version` là phiên bản mới nhất đã đọc (`null` khi chưa có); lệch thì `409 STALE_VERSION`. Với lịch, `id` cũng phải là phiên bản mới nhất, kể cả khi bản đó chưa tới ngày áp dụng (#154).
- **Ngày lễ thuộc đúng một phiên bản lịch.** Đổi ngày lễ là tạo phiên bản lịch mới; đổi giờ làm thì chép ngày lễ sang.
- Giờ dạng `HH:MM`, giờ cuối sau giờ đầu. Thứ Bảy, Chủ nhật để trống cả cặp là nghỉ, không được trống một nửa. Múi giờ chỉ `+07:00`.
- Mặc định `sla_config`: Feedback 30 phút, cảnh báo sớm 180 phút, không trừ tạm dừng, 13 giờ chạy máy mỗi ngày.

## 2. Chọn lịch (D50, D55)

`CalendarsService.resolve(customerId: number | null, stationId: number | null, at: Date, tx?: Db): Promise<ResolvedCalendar>`

Chuỗi trạm là trạm của máy, rồi các trạm cha đến gốc. Thử lần lượt, lấy lịch đầu tiên có hiệu lực:

1. `CUSTOMER_STATION`: lịch của khách hàng tại từng trạm trong chuỗi.
2. `CUSTOMER`: lịch riêng của khách hàng.
3. `STATION`: lịch của từng trạm trong chuỗi.
4. `DEFAULT`: lịch mặc định hệ thống.

- Trong mỗi lịch, lấy phiên bản có `effective_from ≤ at`, `effective_from` lớn nhất rồi `version` lớn nhất. Chưa có phiên bản hiệu lực thì sang lịch kế tiếp.
- Kết quả gồm `calendarId`, `version`, `scope`, `stationId` (trạm của lịch được chọn), `weekday`, `saturday`, `sunday`, `holidays`. Dùng **trọn** lịch này: không cộng ngày lễ của lịch khác (D55).
- Không truyền `tx` thì hàm tự mở giao dịch chỉ đọc. Đang trong giao dịch thì phải truyền `tx` để mọi truy vấn cùng một ảnh dữ liệu.
- Mất lịch mặc định là lỗi hệ thống: `500 INTERNAL_ERROR`.

### Xem và sửa lịch theo phạm vi trạm (đặc tả 3.2)

`resolve` không lọc theo người gọi. Sáu API lịch và ngày lễ thì có, với "trạm mình" là trạm được gán và mọi trạm con (D37):

| Lịch | Xem | Tạo, sửa giờ, sửa ngày lễ |
|---|---|---|
| Của trạm mình | Có | Có |
| Của trạm cha, lên tới gốc | Có | `403 FORBIDDEN` |
| Không gắn trạm (lịch khách hàng, lịch mặc định) | Có | `403 FORBIDDEN` |
| Của trạm khác | `404`, không có trong danh sách | `404`, giống hệt lịch hoặc trạm không tồn tại |

- Người có tất cả trạm xem và sửa mọi lịch. Người không được gán trạm nào chỉ xem lịch không gắn trạm.
- `WorkCalendarDto.can_edit` do máy chủ tính theo bảng trên; web chỉ dựa vào đó. Phiên bản cũ của lịch cũng theo bảng này.
- Quyền và phạm vi đọc lại trong chính giao dịch. Kiểm phạm vi trước khóa phạm vi lịch, trước kiểm phiên bản và đổi phạm vi, để lỗi trả về không cho biết lịch của trạm khác có tồn tại.

## 3. Hàm khác cho module khác

| Service | Hàm | Trả về |
|---|---|---|
| `SlaLevelsService` | `findById(levelId, tx?)` | `{ id, name, active } \| null` |
| | `findSummariesByIds(ids, tx?)`, `findAllSummaries(tx?)` | `{ id, name, active }[]`, gồm cả mức đã ngừng |
| | `currentCommitment(levelId, withPart, tx?)` | Giờ cam kết phiên bản mới nhất, hoặc `null` khi chưa khai |
| `SlaConfigService` | `current(customerId, tx?)` | Phiên bản mới nhất hoặc mặc định |

Mức A–D khởi tạo **chưa có giờ cam kết** (chờ hợp đồng, đặc tả 16.2 dòng 2), nên `currentCommitment` trả `null` là trường hợp thường gặp, kể cả khi máy đã gắn mức SLA.

## 4. Đếm giờ làm việc (GĐ2)

- `workingMillisBetween(cal: WorkCalendar, from: Date, to: Date): number` trong gói `@vpm/sla-engine` (`packages/sla-engine/src/working-time.ts`): trả số mili giây làm việc trong khoảng `[from, to)` theo múi giờ cố định `+07:00`, không làm tròn (`to <= from` trả `0`); kiểm toàn bộ lịch và mốc ngày ngay đầu hàm, sai ném `RangeError`. GĐ3 dùng lại cho bộ tính SLA.
- `ResolvedCalendar` của M4 gán thẳng vào `WorkCalendar`. Hàng đợi tay chưa có máy hoặc trạm (thư không khớp thiết bị) thì gọi `resolve(customerId của mẫu, null, at)`.
