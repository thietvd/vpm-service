# Task 06 – Hàm M2, M3 cho tiến trình nền; đếm giờ làm việc

**Đọc trước:** [phần chung](README.md); mục "GĐ2 cần thêm" của [M2](../../../thiet-ke/m2-khach-hang.md), [M3](../../../thiet-ke/m3-thiet-bi.md), [M4](../../../thiet-ke/m4-sla-lich.md); đặc tả D50, D55, D59.

## Phạm vi

| Tệp | Việc |
|---|---|
| `apps/api/src/modules/m3-equipment/equipment-lookup.service.ts` | `lookup` nhận thêm `tx` |
| `apps/api/src/modules/m3-equipment/equipment.service.ts` | `getSystemProfile` |
| `apps/api/src/modules/m2-customers/customer-config.service.ts` | `getReviewRulesInTx` |
| `packages/sla-engine/` (mới, cấu hình theo `packages/ticket-rules`, không phụ thuộc `@vpm/shared`) | `workingMillisBetween` |
| `docs/thiet-ke/m2-khach-hang.md`, `m3-thiet-bi.md`, `m4-sla-lich.md` | Mục "GĐ2 cần thêm" chuyển thành mô tả hàm đã có |

Không làm: bộ tính SLA (GĐ3), cảnh báo hàng đợi 15 phút (đợt 2.3). `apps/api` chưa cần phụ thuộc `@vpm/sla-engine`.

## Hợp đồng riêng

- `lookup(noType, code, scope?, tx?)`: có `tx` thì chạy trên `tx`, không mở giao dịch; không có thì như cũ.
- `getSystemProfile(equipmentId, tx)`: không kiểm người dùng, **chỉ dùng cho tiến trình nền**, ghi rõ trong chú thích hàm. `contacts` xếp theo `id`. `equipment_line` suy từ `equipment_type` qua `catalogService.listInTx(tx, 'EQUIPMENT_TYPE', true)`, không phân biệt hoa thường; không biết thì `null`. Không có máy → 404.
- `getReviewRulesInTx(customerId, tx)`: khách hàng chưa cấu hình thì trả quy tắc mặc định; không có khách hàng → 404. `getByCustomer` giữ nguyên hành vi.

```ts
// packages/sla-engine/src/working-time.ts
export interface WorkCalendar {
  weekday: readonly [string, string];            // 'HH:mm'
  saturday: readonly [string, string] | null;
  sunday: readonly [string, string] | null;
  holidays: readonly string[];                   // 'YYYY-MM-DD'
}
export function workingMillisBetween(cal: WorkCalendar, from: Date, to: Date): number;
```

- Trả mili giây trong khoảng `[from, to)`, giờ `+07:00`, **không làm tròn** vì quy tắc làm tròn SLA chưa chốt (thiết kế bộ đọc email §8.1). `to <= from` → 0. Kiểm cả lịch ngay đầu hàm, kể cả phần không dùng tới: giờ sai dạng, giờ đóng không sau giờ mở, ngày lễ không có thật, `from`/`to` không hợp lệ → `RangeError`.
- `ResolvedCalendar` của M4 phải gán thẳng được vào `WorkCalendar`; thêm một ca kiểm kiểu ở `apps/api/test` là không cần, chỉ đối chiếu bằng mắt và ghi vào PR.

## Tiêu chí đạt

Lịch thử: thứ 2–6 `08:30–18:00`, thứ 7 `08:30–12:00`, Chủ nhật nghỉ, lễ `2027-01-01`. Giờ dưới đây là `+07:00`.

| ID | Từ → đến | Kết quả |
|---|---|---|
| T06-01 | 21/12/2026 09:00 → 09:15 | 15 phút |
| T06-02 | 21/12 17:50 → 22/12 08:35 (qua đêm) | 15 phút |
| T06-03 | 26/12 11:50 → 28/12 08:40 (qua Chủ nhật) | 20 phút |
| T06-04 | 31/12 17:55 → 02/01/2027 08:40 (qua lễ) | 15 phút |
| T06-05 | 27/12 00:00 → 28/12 00:00 (Chủ nhật) | 0 |
| T06-06 | 21/12 00:00 → 28/12 00:00 (trọn tuần) | 3060 phút |
| T06-07 | 21/12 09:15 → 09:00 (ngược) | 0 |
| T06-08 | 21/12 09:00:00 → 09:00:30 | 30 000 ms |

| ID | Ca | Khẳng định | Bỏ gì để đỏ |
|---|---|---|---|
| T06-09 | T06-01 đến 04 khi `process.env.TZ` là `UTC` rồi `America/New_York` | Cùng kết quả | Dùng giờ của máy |
| T06-10 | `lookup` trong giao dịch đang mở trên PGlite, máy vừa thêm trong giao dịch đó | Thấy máy, không treo | Bỏ dùng `tx` |
| T06-11 | `getSystemProfile`: ba liên hệ gắn ngược thứ tự `id`; mã model khác hoa thường danh mục; mã model không có `parent_code` | Xếp theo `id`; đúng dòng máy; `null` | Bỏ so không phân biệt hoa thường |
| T06-12 | `getReviewRulesInTx`: chưa cấu hình; đã cấu hình mảng rỗng | Mặc định; mảng rỗng | Coi rỗng là chưa cấu hình |
| T06-13 | `[Hồi quy]` Kiểm thử hiện có của M2, M3 | Xanh, không sửa | – |
| T06-14 | Lịch có `99:99`; giờ Chủ nhật `8:00`; giờ đóng trước giờ mở; ngày lễ `2027-02-30`; `from` không hợp lệ. Bốn ca đầu gọi với `from = to` | `RangeError` | Kiểm giờ trong vòng lặp |

## Bẫy

- `isolationLevel` và `accessMode: 'read only'` chỉ đặt khi tự mở giao dịch.
- Gói mới phải có `tsconfig.build.json` và `exports` như gói mẫu, nếu không `pnpm build` và typecheck lệch nhau.
- T06-10 treo thay vì báo lỗi khi làm sai: đặt thời hạn ngắn cho ca này.

## Bằng chứng trong PR

Dòng `FAIL` của T06-02, 04, 09 đến 12, 14.

Kết quả nháp 25/12/2026: T06-01 đến 08, 14 xanh, ở cả hai múi giờ của T06-09; bỏ phần cộng `+07:00` thì 5 ca đỏ.
