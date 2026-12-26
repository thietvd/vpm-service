# Task 05 – Lõi: vòng đời INC, liên hệ, trạng thái

**Đọc trước:** [phần chung](README.md) K5; thiết kế bộ đọc email §6.3, §9, §10, §10.1, §12.3; đặc tả FR-M5-07, D57–D59.

## Phạm vi

`packages/email-parser/src/incident.ts`, `contacts.ts`, `trial-state.ts` (mới); `lifecycle.ts`, `process-batch.ts`, `table-fields.ts`, `types.ts`, `index.ts` và kiểm thử.

Bỏ `decideLifecycle`, `incSnapshot`, `IncSnapshot`. Giữ `checkRepeat`, `queueReasonOf`, `processBatch` (bộ 70 thư dùng).

## Hợp đồng riêng

Chữ ký ở phần chung. "Thư giao" là `Assigned` hoặc `In Progress`.

**`ownQueueReason`**, dừng ở dòng khớp đầu tiên:

| # | Điều kiện | Kết quả |
|---|---|---|
| 1 | Không có bảng 9 cột | `KHONG_KHOP_MAU` |
| 2 | Bước không hợp lệ | `BUOC_TMS_LA` |
| 3 | Thiếu `referenceNo`; hoặc thư giao thiếu `terminalNo` hay `faultStartTime` | `THIEU_TRUONG_BAT_BUOC` |
| 4 | Còn lại | `null` |

**`incidentMailOf`** trả `null` khi không có bảng, bước không hợp lệ hoặc thiếu `referenceNo`. `missingFields` đúng khi `ownQueueReason` khác `null`. `problemKey` là `problemLines` nối bằng `\n`.

**`replayIncident`** xếp thư theo `receivedAt`, rồi `key` (so chuỗi bằng `<`); trả kết quả theo thứ tự đó. Khi đi qua chuỗi thì giữ: thư giao đầu (`head`), chuỗi có đang chờ (`waiting`), thư giao gần nhất (`last`), giờ gửi sớm nhất của các thư `Close` đã qua. Giờ gửi là `headerDate`, trống thì dùng `receivedAt`.

| Thư | Chưa có `head` | Có `head`, đang `waiting` | Có `head`, không `waiting` |
|---|---|---|---|
| Thư giao, `missingFields` | `THIEU_TRUONG_BAT_BUOC`; thành `head`, `last`; `waiting` | `GAN_CHO`; thành `last` | `THIEU_TRUONG_BAT_BUOC`; không đổi `last` |
| Thư giao, `isReviewFault` | `LOAI_LOI_CAN_DUYET`; thành `head`, `last`; `waiting` | `GAN_CHO`; thành `last` | Như ô dưới |
| Thư giao khác | `TAO_MOI`; thành `head`, `last`; `waiting` nếu `blocked` | `GAN_CHO`; thành `last` | Khác `last` ở `problemKey` hoặc `towerKey`, hoặc `afterClose` → `CAP_NHAT_GUI_LAI`; không thì `BO_TRUNG`. Thành `last` |
| `Arrived` / `Pending Arrival` / `Close` | `TMS_KHONG_KHOP` | `GAN_CHO` | `TMS_ARRIVED` / `TMS_PENDING_ARRIVAL` / `DONG_TMS` |

- `afterClose` chỉ đúng với thư giao có giờ gửi **lớn hơn** giờ gửi sớm nhất của `Close` đã qua. `Close` nhận trước thư giao đầu cũng tính.
- `headKey` của mọi thư trong chuỗi là `key` của `head`, kể cả thư nhận trước `head` (ghép muộn D57). Không có `head` thì `null`.
- Không sửa mảng đầu vào.

**`parseContactLine`**: tách theo ` - ` (có khoảng trắng hai bên). Dấu ` -` ở cuối dòng cũng là dấu tách, vì `cellLines` đã cắt khoảng trắng cuối: cột email trống. Từ ba phần trở lên: phần cuối là cột email, phần kề cuối là cột SĐT, còn lại là tên. Hai phần: phần cuối có `@` thì là email, không thì là SĐT. Một phần: là tên. `email` là `null` nếu không có `@`.

**`normalizePhone`**: bỏ khoảng trắng và dấu chấm, `+84` ở đầu thành `0`, rồi phải khớp `^0\d{8,10}$`; không khớp → `null`.

`TableFields` thêm `contactLines: ContactLine[]`; `hasPrimaryContact = primaryContact(contactLines) !== null`.

**`trialStateOf`** theo bảng "Trạng thái cuối ở `CHAY_THU`" của thiết kế §12.3.

**`processBatch`** gọi các hàm trên thay cho hai hàm đã bỏ. `receivedAt` là vị trí sau khi xếp như hiện nay (theo header `Date`, thiếu thì xếp cuối); `headerDate` thiếu thì dùng `Number.POSITIVE_INFINITY`; `blocked` luôn `false`. Thư `BO_QUA` và `XAC_THUC_THAT_BAI` không vào chuỗi.

## Tiêu chí đạt

| ID | Ca | Khẳng định | Bỏ gì để đỏ |
|---|---|---|---|
| T05-01 | Giao, `Arrived`, giao đổi `Problem`, `Close`; đưa vào theo ba thứ tự | Luôn `TAO_MOI`, `TMS_ARRIVED`, `CAP_NHAT_GUI_LAI`, `DONG_TMS` | Bỏ sắp xếp |
| T05-02 | D10, rồi gửi lại, `Arrived`, `Pending Arrival`, `Close`, gửi lại thiếu trường | `LOAI_LOI_CAN_DUYET`, rồi năm thư `GAN_CHO` | Bỏ nhánh `waiting` của thư giao |
| T05-03 | Thư đầu `blocked`, rồi `Close` | `TAO_MOI`, `GAN_CHO` | Bỏ `blocked` |
| T05-04 | `Close`, giao, giao giống hệt | `TMS_KHONG_KHOP`, `TAO_MOI`, `CAP_NHAT_GUI_LAI`; cả ba cùng `headKey`; `afterClose`: sai, đúng, đúng | Chỉ tính `Close` sau `head` |
| T05-05 | Gửi lại nhận sau `Close`, giờ gửi trước / bằng / sau | `BO_TRUNG` / `BO_TRUNG` / `CAP_NHAT_GUI_LAI` | So `receivedAt` |
| T05-06 | Đổi `Tower`, gửi lại y như vậy, rồi đổi về như đầu | `CAP_NHAT_GUI_LAI`, `BO_TRUNG`, `CAP_NHAT_GUI_LAI` | So với `head` |
| T05-07 | Các dòng liên hệ dưới đây; thêm một ca đi từ HTML qua `parseTableFields` với cột email trống | Đúng cột SĐT | Xét cả dòng; tách theo `/\s+-\s+/` |
| T05-08 | Hai dòng, dòng đầu `N/A` | Chọn dòng thứ hai | – |
| T05-09 | `ownQueueReason`: từng dòng của bảng; thư giao và `Close` cùng thiếu `faultStartTime` | Thư giao `THIEU_TRUONG_BAT_BUOC`; `Close` `null` | Bỏ kiểm `faultStartTime` |
| T05-10 | `trialStateOf`: từng dòng của bảng §12.3; thêm `GAN_CHO` + thiếu trường, `GAN_CHO` + không thấy máy, `Close` + không thấy máy | Ba ca thêm đều `DA_PHAN_TICH` | Đảo dòng 2 và 3; bỏ điều kiện "thư giao" ở dòng 4 |
| T05-11 | `[Hồi quy]` Bộ 70 thư | 34/34 trường khớp | – |
| T05-12 | 70 thư qua `trialStateOf`, coi như mọi máy đều khớp | 62 `DA_PHAN_TICH`; `HANG_DOI_TAY`: 2 `KHONG_KHOP_MAU`, 2 `BUOC_TMS_LA`, 1 `XAC_THUC_THAT_BAI`; `BO_QUA`: 2 `RE_FW`, 1 `NGUOI_GUI_LA` | – |
| T05-13 | Thư giao đầu đủ trường, gửi lại thiếu `Start Date`, gửi lại giống thư đầu | `TAO_MOI`, `THIEU_TRUONG_BAT_BUOC`, `BO_TRUNG` | Cho thư thiếu trường thành `last` |

Dòng liên hệ của T05-07 (tên `Nguyễn Văn A01`, email `a01@example.com` trừ khi ghi khác):

| Dòng | SĐT |
|---|---|
| `… - 0900 000 001 - …`; `… - 090.000.0001 - …`; `… - +84 900 000 001 - …` | `0900000001` |
| `… - 0900000001` (không có email); `… - 0900000001 - ` và `… - 0900000001 -` (cột email trống) | `0900000001` |
| `Hub - Miền Bắc - 0900000001 - …` | `0900000001`, tên `Hub - Miền Bắc` |
| `… - N/A - 0900000001@example.com`; `Phòng 0900000001 - N/A - …` | `null` |
| `… - 09000000 - …` (8 số); `… - 090000000123 - …` (12 số); chỉ có tên | `null` |

## Ca cũ đổi kết quả

Đã chạy nháp: đúng các ca này đổi, do thiết kế §6.3 yêu cầu. Ca khác mà đỏ thì là lỗi.

| Ca trong `process-batch.test.ts` | Kết quả mới |
|---|---|
| `handles Assigned -> Close -> Assigned -> Assigned…` | Thư thứ tư `CAP_NHAT_GUI_LAI` (đang là `BO_TRUNG`) |
| `preserves closedSeen across intermediate…` | Thư giao cuối `CAP_NHAT_GUI_LAI` |
| `skips repeat check… faultStartTime === null` | Thư đó thành `THIEU_TRUONG_BAT_BUOC` (D58) |
| `handles D10 review fault resend…` | Thư 04 thành `GAN_CHO`, `queueReason` là `null` |
| `re-exports the full public API…` | Danh sách hàm mới |

`lifecycle.test.ts`: 14 ca của `incSnapshot` và `decideLifecycle` thay bằng T05-01 đến 06, 09, 13. PR lập bảng ca cũ → ca thay thế.

## Bằng chứng trong PR

Dòng `FAIL` của T05-01 đến 07, 09, 10, 13.

Kết quả nháp 25/12/2026: cả 13 ca xanh; mọi ca có ghi ở cột cuối đã đỏ khi làm sai đúng điều kiện đó. Bỏ trọn phần mới thì đúng 14 + 5 ca cũ ở trên đỏ, không ca nào khác.
