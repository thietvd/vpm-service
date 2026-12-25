# GĐ2 – đầu vào cho kế hoạch

**Chưa phải kế hoạch.** Tệp này giữ phần "Kế hoạch triển khai và kiểm thử" chuyển từ mục 16 của [bo-doc-email.md](../../thiet-ke/bo-doc-email.md) (25/12/2026, #126) để người viết kế hoạch chia vào các đợt. Mục nào đã nằm trong kế hoạch một đợt GĐ2 thì bỏ khỏi đây. Phần của GĐ3 (bước 4–5, mục 3.2 và phần ghi GĐ3 ở mục 2) giữ lại đến khi lập kế hoạch GĐ3. Mục lục các đợt nằm ở [docs/plans/README.md](../README.md), không nằm ở tệp này.

Yêu cầu: đặc tả mục 5.5.2 (gồm phần phân kỳ), 13.4 dòng GĐ2. Thiết kế: [bo-doc-email.md](../../thiet-ke/bo-doc-email.md), [m2-khach-hang.md](../../thiet-ke/m2-khach-hang.md), [m3-thiet-bi.md](../../thiet-ke/m3-thiet-bi.md), [m4-sla-lich.md](../../thiet-ke/m4-sla-lich.md).

## 1. Các bước triển khai bộ đọc email

Đây là bước riêng của bộ đọc email, không phải số giai đoạn dự án.

| Bước | Nội dung | Điều kiện hoàn thành | Giai đoạn |
|---|---|---|---|
| 0. Chuẩn bị | Tạo hộp thư riêng, ứng dụng OAuth, bộ lọc Gmail chống Spam; đề nghị ngân hàng **thêm hộp thư này vào danh sách nhận cảnh báo TMS** (căn cứ: CC-03, CC-19) | Hộp thư nhận được thư TMS thật | GĐ2 |
| 1. Thu nhận | Watch và quét dự phòng, lọc theo header trước khi tải thân thư nặng, lưu thư thô, nhãn, bảng điều khiển độ trễ | 100% thư được lưu, không trùng, loại trọn thư Re/Fw | GĐ2 |
| 2. Phân tích | Mẫu `tpbank-tms`, xử lý vòng đời INC, khớp thiết bị, làm giàu. Lõi phân tích không cần CSDL đã xong ở đợt 1.1; phần lõi còn thiếu ở thiết kế §6.3 | Khớp 100% 70 thư trong `docs/test-emails/expected.json` và xử lý đúng vòng đời INC | GĐ2 |
| 3. Chạy thử | Chế độ `CHAY_THU`: **CRS trước** (đặc tả D28; điều phối viên kiểm tra tay), song song chạy thử VTM/CDM và đối chiếu hằng ngày bằng tệp Excel/CSV xuất từ iService trên `EM-03` (D39) | Tiêu chí ở thiết kế §10 | GĐ2, chưa ghi bảng `ticket` |
| 4. Hỗ trợ | Chế độ `HO_TRO` (CRS trước, rồi VTM/CDM theo trạm) | Điều phối viên xác nhận ≥ 1 tuần không lỗi nghiêm trọng | GĐ3 |
| 5. Tự động | Chế độ `TU_DONG` và hàng đợi tay (**CRS trước**, sau đó VTM/CDM theo từng trạm) | Tiêu chí ở thiết kế §2 | GĐ3 |

## 2. Yêu cầu kiểm thử chung

- **Tiêu chí bàn giao:** khớp 100% các trường trên 70 thư của [`docs/test-emails/`](../../test-emails/README.md) (66 thư trích từ thư TMS đã ẩn danh, 4 thư tự dựng cho lọc `Re/Fw`, chống vòng lặp iService và DMARC; căn cứ: CC-03).
- **Kiểm thử đơn vị:** tra `Terminal No.` (giữ số 0 đầu), kế thừa thông tin thiết bị, luật `tower_v1`, liên hệ dự phòng từ danh bạ thiết bị (GĐ3 thêm ticket gần nhất). Bộ tính SLA theo mục 13.2 của đặc tả, từ GĐ3 (căn cứ: CC-05, CC-15).
- **Hồi quy:** thư thật thu được khi chạy thử (cả CRS và VTM/CDM) chỉ thành bộ mẫu mới sau khi ẩn danh đầy đủ.

## 3. Ca lỗi và ca biên

### 3.1 Làm ở GĐ2

**Lọc nguồn và kết nối**
- Thư lạ.
- `Re:/Fw:/Fwd:/TL:/TR:` kiểm trước danh sách người gửi → `RE_FW`; thư có trích bảng TMS và đính kèm nặng phải bị bỏ ở bước header.
- Thư thông báo iService bị bỏ qua trên header cho toàn hộp thư.
- Thư không đạt DMARC → `XAC_THUC_THAT_BAI`; khi mẫu ở `OFF` thì giữ `MOI` và được xử lý lại khi bật chế độ khác (D62).
- Mất kết nối Gmail; watch hết hạn.

**Phân tích**
- Thư có `KPSC` nhưng không có bảng 9 cột → `KHONG_KHOP_MAU`.
- Thư giao thiếu hoặc sai `Start Date` → `THIEU_TRUONG_BAT_BUOC`; thư bước TMS thiếu ô này vẫn đi tiếp (D58).
- SĐT có dấu cách, dấu chấm, `+84`; dãy số nằm ngoài cột SĐT không tính (D59).
- Ô `Step` nhiều dòng (`Assigned`/`In Progress`, `Assigned`/`Pending Arrival`) → lấy dòng cuối; giá trị lạ như `Opening` → `BUOC_TMS_LA`.
- Ô `Tower` trống hoặc lẫn ghi chú (`tower_note`, `tower_inferred = true`).
- Dòng đầu `Problem` khớp quy tắc D10 (`prefix` `"Laser Printer"`, `contains` `"Open slow transaction"`) → ở `CHAY_THU` chỉ ghi nhánh dự kiến.

**Khớp thiết bị**
- Terminal không có → `KHONG_TIM_THAY_THIET_BI`; trùng → `NHIEU_THIET_BI`; máy thuộc khách hàng khác → `KHAC_KHACH_HANG` (D60).
- Thiếu liên hệ, mức SLA, chi nhánh → ghi cờ dự kiến (D61).
- Máy ngừng dùng hoặc trống trạng thái → đi tiếp, có cảnh báo (D47).

**Vòng đời INC dự kiến** (so giữa các thư đã phân tích, không ghi bảng `ticket`)
- Gửi lại có đổi và không đổi `Problem`/`Tower`; gửi lại sau `Close`; `Close` lặp cùng mã.
- `Arrived`, `Pending Arrival`, `Close` có và không có thư giao trước đó, kể cả khi `ATM ID` chưa khớp thiết bị (không vào hàng đợi tay).
- Bước TMS đến trước thư giao.
- Thư cùng mã INC đến sau thư D10 → nhánh dự kiến "gắn chờ" (thiết kế §10.1).

### 3.2 Làm ở GĐ3 (cần bảng `ticket`)

**Thư giao gửi lại (thiết kế §9.1)**
- Ticket đang mở: so với thư giao TMS gần nhất; có đổi và không đổi; `Tower` trống hoặc suy luận không ghi đè `tower` đã xác định rõ; `header_date` sau `Close` → nhãn *"TMS gửi lại sau khi đóng"*, giữ `tms_closed_at` lần đầu.
- Ticket khóa ở `APPROVAL`/`SUCCESS`/`DISCARD`: không sửa ticket, gắn thư `DA_CAP_NHAT_TICKET`, nhãn *"TMS gửi lại sau khi đóng"*, báo điều phối viên.
- Gửi lại sau `Close` trên ticket đã có (`tms_close_ignored`): đã phát một nhắc `Close` hợp lệ thì tích lũy vẫn 1 và phát thêm 0; thư giao mới hơn đã có đủ trước khi xét nhắc thì tích lũy 0 (ca T3-09).
- Gửi lại đổi trường đã ký: không tự ghi đè; thư chờ mới nhất thay thư trước; áp dụng so với mốc đã áp dụng; không khác mốc thì tự đóng "không đổi"; chặn gửi duyệt khi còn thư chờ; đúng `email_id` và đúng quyền `COORD`/`ADMIN` (ca CK-02).

**Bước TMS trên ticket đã có**
- `Arrived`: gắn thư, ghi `tms_arrived_at`, nhãn *"TMS báo Arrived lúc …"*, **không thông báo**, **không đổi trạng thái và `arrive_time`**.
- `Pending Arrival`: ticket còn `ASSIGN` → ghi `tms_pending_arrival_at`, nhãn *"Ngân hàng nhắc KTV chưa đến lúc …"*, **có thông báo** điều phối viên/KTV; ticket từ `ARRIVED` → chỉ ghi mốc và nhật ký.
- `Close`: không đổi trạng thái ở mọi trạng thái ticket; nhắc theo D13 (đã giao, chưa `ARRIVED` → KTV phụ trách gọi chi nhánh và ghi `close_call_result`; `NEW` → `TEAM_LEAD`, hoặc `COORD` nếu trạm chưa chia nhóm; từ `ARRIVED` → chỉ hiện nhãn *"TMS đã đóng lúc …"*).

**Bước TMS chưa có ticket**
- `Arrived`, `Pending Arrival`, `Close` không có ticket → `TMS_KHONG_KHOP`, không tạo ticket, không vào `HANG_DOI_TAY` kể cả khi `ATM ID` chưa khớp thiết bị.
- Thư giao đến sau ở `TU_DONG` tự tạo ticket (không qua `create-ticket`): gắn sẵn `tms_arrived_at`/`tms_pending_arrival_at`/`tms_closed_at`, gán `ticket_id`, đổi các thư `TMS_KHONG_KHOP` sang `DA_CAP_NHAT_TICKET`.

**Hàng đợi, ghép muộn (thiết kế §9.2, §10.1)**
- D10 ở `HO_TRO`/`TU_DONG` → hàng đợi tay `LOAI_LOI_CAN_DUYET`.
- Thư cùng INC đến khi thư giao đầu ở `CHO_XAC_NHAN` hoặc `HANG_DOI_TAY` được gắn chờ và tự gom khi bấm `create-ticket`, kể cả `TMS_KHONG_KHOP` đến trước (gắn sẵn các mốc, gán `ticket_id`, đổi sang `DA_CAP_NHAT_TICKET`).
- Ghép muộn D57 theo ca T3-01 đến T3-09 (đặc tả mục 13.3 ví dụ 10), gồm: lô có nhắc ở lần đầu rồi chạy lại không tăng (đếm theo loại sự kiện, ticket, người nhận trong `notification_log`); lô có `Close` bị loại đi cùng `Pending Arrival` vẫn nhắc đúng một lần; ca gộp hai loại thành một nhắc; ca ghép muộn bị loại → giao KTV → mở app không phát nhắc `Close`.

## 4. Việc phải xử lý khi viết kế hoạch

- Các điểm cần cho GĐ2 đã chốt 25/12/2026 (đặc tả D58–D62, [thiết kế §17](../../thiet-ke/bo-doc-email.md#17-việc-cần-quyết-định-và-thông-tin-còn-thiếu)). R6, R7, R9–R11 chốt trước GĐ3.
- Mã mới phải thêm vào `packages/shared`: lý do `KHAC_KHACH_HANG` (D60) và bốn cờ cảnh báo (D61).
- Phần lõi phân tích còn thiếu: thiết kế §6.3.
- Service M2, M3, M4 chưa đủ cho tiến trình nền: mục "GĐ2 cần thêm" ở từng tệp thiết kế.
- `EM-01` có danh sách "Thư TMS không khớp ticket" (`state = TMS_KHONG_KHOP`) từ GĐ2, nhưng ở `CHAY_THU` các thư này giữ `DA_PHAN_TICH` nên danh sách luôn trống nếu lọc theo `state`. Kế hoạch chốt cách lọc theo nhánh dự kiến.
- Chưa có `worker.ts`, pg-boss và nơi lưu tệp S3 trong mã ([kien-truc.md](../../thiet-ke/kien-truc.md) mục 3).
