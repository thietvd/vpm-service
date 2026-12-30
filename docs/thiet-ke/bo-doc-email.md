# THIẾT KẾ BỘ ĐỌC EMAIL TẠO TICKET TỰ ĐỘNG

Phiên bản: 0.1 (đề xuất, đi kèm đặc tả 0.1) · Cập nhật: 29/12/2026
Phạm vi: thiết kế kỹ thuật chức năng đọc thư cảnh báo trong Gmail và tự tạo ticket cho hệ thống VPM (đi kèm mục 5.5.2 của [đặc tả hệ thống](../dac-ta-he-thong-vpm.md)).

**Lịch sử sửa đổi**

| Phiên bản | Ngày | Nội dung |
|---|---|---|
| 0.1 | 05/12/2026 | Bản đánh số lại từ đầu, hợp nhất các bản nháp trước đây và cập nhật theo mẫu thư gốc TMS cùng thông tin nhà phân phối máy (căn cứ: CC-01, CC-03, CC-19): cập nhật quy tắc đầu vào, cấu trúc bảng HTML và phân loại máy GRG/VPM (§1); đề xuất chặn DMARC fail và giới hạn chống vòng lặp cho máy GRG khi chạy song song (§5); viết lại mẫu JSON và quy tắc trích trường theo ô bảng HTML, thống nhất `Tower` viết hoa `LEFT`/`RIGHT` (§6); bỏ dự phòng S/N cho mẫu TPBank (§7); ưu tiên liên hệ chính từ ô `Contact` (§8); cập nhật quy tắc vòng đời mã INC và cảnh báo lặp (§9); đề xuất chạy thử CRS trước (§10, §16 cũ); bổ sung bảo mật dữ liệu tiền mặt và liên hệ (§14); cập nhật việc cần quyết định và thông tin còn thiếu (§17) |
| 0.1 | 11/12/2026 | Chốt 5 điểm khi duyệt kế hoạch GĐ1 đợt 1.1 (PR #8): chọn mẫu chỉ theo người gửi, tiêu đề `KPSC` chỉ ghi nhận; thư từ địa chỉ VPM kiểm trước danh sách người gửi (`VONG_LAP`); chặn DMARC khi khác `pass`; `THIEU_TRUONG_BAT_BUOC` tối thiểu; định nghĩa tạm SĐT hợp lệ; tách `fault_name` (tên lỗi chính thức) và `intro_fault_name` (tên lỗi từ đoạn mở đầu) |
| 0.1 | 12/12/2026 | Đổi tên cột/khóa `tower_suy_luan` → `tower_inferred` theo quy ước tên tiếng Anh (đặc tả, thiết kế, `expected.json`; giá trị không đổi). |
| 0.1 | 20/12/2026 | Đồng bộ với đặc tả chốt T1–T4 (#138): lịch SLA dùng trọn lịch được chọn theo D50, D55 (§8.1, §17); ghép thư muộn D57, nhắc một lần mỗi ticket mỗi lần gom, loại `Close` bị loại, `notification_log.source_email_ids`, ca kiểm T3 (§9, §16); thiếu mức SLA hoặc chi nhánh theo D56 (§8, §8.1); nội dung thư chờ duyệt chia ba nhánh theo trạng thái ký (§15); cập nhật ticket do thư gửi lại áp quy tắc phiên bản nội dung đã ký (§9) |
| 0.1 | 25/12/2026 | Rà với D45–D57 (#126): dòng máy tách khỏi loại máy (D46: §1, §7, §10); trạng thái khi tra mã (D47: §7); bản sao cam kết SLA (D49: §8, §12); thứ tự chọn lịch qua trạm cha (D50: §8.1); chưa có ticket cũ cho cả ba dòng máy (D51: §8). Tách các hàng quá dài ở §9, §10 thành §9.1, §9.2, §10.1, không đổi quy tắc. Thêm đối chiếu với mã lõi phân tích (§6.3) và điểm còn thiếu trước GĐ2 (§17). Chuyển kế hoạch triển khai và ca kiểm thử (§16 cũ) sang `docs/plans/gd2/README.md` |
| 0.1 | 25/12/2026 | Thêm các điểm chủ dự án chốt: D58–D62 của đặc tả và nhánh dự kiến "gắn chờ" ở `CHAY_THU` (§6, §7, §8, §10, §17) |
| 0.1 | 26/12/2026 | Theo D63, D65, D67 của đặc tả: `HO_TRO` chỉ dùng ngắn lúc mới chạy (§10), giờ đếm cảnh báo lâu không có thư (§13), thư trả lời khi trùng mã sự cố (§15) (#206) |
| 0.1 | 26/12/2026 | Khép đợt 2.1: luật nhận kết quả DMARC chặt hơn, chủ dự án đồng ý khi làm Task 07 (§5); phần lõi đã làm xong (§6.3) (#206) |
| 0.1 | 28/12/2026 | Khép đợt 2.2, rà với mã (#230): thư không đọc được header và cách bỏ qua (§11, §12.3); định danh và ngày không lưu được (§12.1); thứ tự khóa, khóa cây trạm, chạy lại theo khoảng ngày (§12.3); màn hàng đợi đúng như đã làm (§11); số đo ở `EM-05` (§13); ghi rõ phần chưa có mã (§4, §10) |
| 0.1 | 28/12/2026 | Đợt 2.3 Task 02 (#287): vòng quét hộp thư, trạng thái kết nối (§4.1, §12.1) |
| 0.1 | 29/12/2026 | Đợt 2.3 Task 04 (#294): kiểm tay kết quả đọc thư (§10.2, §12.1) |
| 0.1 | 29/12/2026 | Đợt 2.3 Task 10 (#286): dòng thư phải tới trong 1 giờ sau tệp, tuổi tệp theo giờ của kho, khóa tệp thư (§12.3); dọn tệp không có dòng thư, ba con số ở nhật ký (§14) |
| 0.1 | 29/12/2026 | Đợt 2.3 Task 05 (#323): chốt Q1, Q2, Q3, Q5, Q10 về kiểm tay kết quả đọc thư (§10.2) |

> **Cách đọc tài liệu**
> - Đây là **tài liệu thiết kế kỹ thuật bộ đọc email tự tạo ticket** đi kèm [`docs/dac-ta-he-thong-vpm.md`](../dac-ta-he-thong-vpm.md), phục vụ lập trình, kiểm thử và nghiệm thu.
> - Toàn bộ căn cứ khảo sát, số liệu thống kê vận hành và kết quả đối chiếu dữ liệu thực tế được dẫn chiếu theo mã `CC-01` đến `CC-22` (tài liệu căn cứ nội bộ của VPM). Tài liệu này không chứa tên người, số điện thoại hay địa chỉ email cá nhân; bộ mẫu kiểm thử đã ẩn danh đi kèm nằm tại [`docs/test-emails/`](../test-emails/README.md).
> - **[Cần quyết định]** là việc chủ dự án (VPM) phải chốt; **[Cần xác nhận]** là thông tin còn chờ đối tác hoặc hợp đồng chốt. Các quy tắc phân tích, ngưỡng và danh sách lọc được đặt trong **cấu hình có phiên bản**, không viết cứng trong mã.
> - **Nguồn chính:** tài liệu này là nguồn chính cho kết nối Gmail (§4), cấu trúc mẫu phân tích (§6.1) và luồng xử lý thư (§3 Kiến trúc). Yêu cầu, tên bảng/cột, danh mục mã, ngưỡng giám sát và công thức SLA lấy theo [đặc tả hệ thống](../dac-ta-he-thong-vpm.md); các mục §8.1, §12, §13 ở đây là bản tóm tắt.

---

## 1. Đầu vào đã biết

Bảng dưới đây tổng hợp các đặc điểm định dạng đầu vào của thư cảnh báo TMS và quy tắc kỹ thuật tương ứng mà bộ đọc email phải đáp ứng:

| Đặc điểm | Quy tắc áp dụng | Căn cứ |
|---|---|---|
| Người gửi | Hệ thống giám sát TMS của ngân hàng gửi từ `TMS Sender <support.vhml@tpb.com.vn>` (có header `Message-ID` chuẩn RFC dùng làm khóa chống trùng phụ). Hộp thư thực tế nhận kèm nhiều thư trả lời/chuyển tiếp (`Re:`/`Fw:`) và thư từ người gửi khác nên phải lọc bỏ ngay từ header trước khi tải thân thư (§5) | CC-03, CC-19 |
| Người nhận | Thư cảnh báo nhóm máy VTM/CDM được TMS gửi đồng thời tới các **hộp thư nhận cảnh báo của VPM** và **hộp thư của nhà phân phối GRG**; thư nhóm máy CRS chỉ gửi tới các **hộp thư nhận cảnh báo của VPM**. Trường `Cc` gồm các hộp thư nhóm của ngân hàng và các nhân sự liên hệ nêu trong ô `Contact`. Danh sách hộp thư cụ thể do VPM cung cấp khi triển khai | CC-01, CC-19 |
| Dòng máy và nhà phân phối | TPBank vận hành 3 dòng máy chính: **VTM và CDM do GRG phân phối** (đang chạy song song với iService trong giai đoạn chuyển đổi) và **CRS do VPM phân phối** (không có trên iService); ngoài ra có một số ít thư cảnh báo thiết bị khác (như EKYC, CRM) dùng cùng bảng 9 cột. Dòng máy của một thiết bị lấy từ danh mục (D46, §7), không lấy từ chữ đầu ô `ATM NAME`. Hệ thống dùng chung một mẫu phân tích và áp dụng danh sách loại lỗi cần điều phối viên duyệt theo cấu hình khách hàng (quyết định **D10**) | CC-01, CC-03, CC-08 |
| Xác thực và định dạng | Thư gốc TMS gồm một phần `text/html` duy nhất, mã hóa UTF-8, không có tệp đính kèm; đạt xác thực SPF, DKIM (`d=tpb.com.vn`) và DMARC. Mặc định chặn thư không đạt DMARC vào hàng đợi tay `XAC_THUC_THAT_BAI` (cấu hình được, §5). Thư `Re:`/`Fw:` có thể kèm ảnh, PDF, video dung lượng lớn nên không tải thân thư khi đã loại ở bước header | CC-03, CC-13, CC-19 |
| Tiêu đề | Chứa từ khóa `KPSC`; thứ tự thành phần trên tiêu đề không cố định giữa thư tự động (giờ lỗi trước phân loại, dạng `TPBank KPSC <ATM NAME> <ATM ID 8 số> <dd-Mmm-yyyy HH:mm:ss>  CRM FAIL <Upper\|Lower>  In Progress`) và thư người nhập (giờ lỗi sau tên lỗi, dạng `... <ATM ID> <tên lỗi> In Progress <dd-Mmm-yyyy HH:mm:ss>`); thư đóng kết thúc bằng `… <thông điệp> INC<mã> Close`. Đuôi tiêu đề có thể ghi `"In Progress"` khác với ô `Step`, và nhãn vùng trong `ATM NAME` (`HN`, `HCM`, `DNG`, `NTG`…) không tương ứng 1-1 với trạm dịch vụ → tiêu đề **không dùng để chọn mẫu**, chỉ ghi nhận có `KPSC` hay không (`subject_ok`) để đối chiếu; thư đúng người gửi, có bảng 9 cột mà tiêu đề không có `KPSC` vẫn được phân tích (thư mẫu 036, 040); **toàn bộ trường dữ liệu lấy từ bảng trong thân thư** | CC-04, CC-06, CC-14 |
| Cấu trúc thân thư | Gồm: (1) **Đoạn mở đầu** mô tả lỗi theo mẫu tổng quát hoặc dạng (c) ở §6.1 (chỉ dùng dự phòng lấy tên lỗi khi dòng đầu ô `Problem` trống; `fault_category` có thể rỗng); (2) **Bảng trường chính đúng 9 cột**: `ATM ID \| ATM NAME \| Reference number \| Contact \| Step \| Start Date \| Problem \| Tower \| Address`; (3) **Các bảng phụ** theo dòng máy: bảng hộc tiền (`S1_I0…` hoặc `CAS_A`–`CAS_E`, `RJCAS` — không đưa vào ticket, §14), bảng thẻ (nếu có) và các bảng `List Events` (chỉ có ở thư tự động) | CC-03, CC-04, CC-06 |
| Thư cảnh báo không có bảng | Một số thư TMS có từ khóa `KPSC` trên tiêu đề nhưng thân thư chỉ là dòng cảnh báo thiết bị, **không có bảng trường 9 cột** → không khớp cấu trúc bảng mẫu và đi vào hàng đợi tay với lý do **`KHONG_KHOP_MAU`** | CC-03 |
| Mô tả lỗi và giờ gọi vào | Ô `Problem` giữ nguyên văn (`keep_raw`, gồm cả nhật ký thiết bị chi tiết ở thư tự động và ghi chú người nhập). Thời điểm phát sinh lỗi trên thiết bị (`Start Date`) có thể sớm hơn nhiều so với thời điểm gửi/nhận thư (như cảnh báo ban đêm gửi buổi sáng hoặc thư bước phụ giữ `Start Date` gốc), nên giờ gọi vào (`call_in_time`) luôn lấy theo **giờ hộp thư nhận thư** (`internalDate`) | CC-03, CC-04, CC-05, CC-20 |
| Mã sự cố và vòng đời INC | Ô `Reference number` hiện mang định dạng `INC` + `yyMMdd` + 8 chữ số (14 chữ số, ví dụ giả lập `INC26120500000001`) và có thể gặp định dạng cũ 13–16 chữ số (ví dụ giả lập `INC2026041400000001`) → dùng biểu thức `[A-Z]{1,4}\d{10,16}`. Cùng một mã `INC` có thể xuất hiện qua nhiều thư (`Assigned`, `In Progress`, `Arrived`, `Pending Arrival`, `Close`) hoặc thư gửi lại nên xử lý theo vòng đời INC (§9) | CC-03, CC-06, CC-08, CC-20 |
| Các bước phụ TMS (`Arrived`, `Pending Arrival`, `Close`) | Là thông báo từ phía hệ thống giám sát ngân hàng, **không đồng nghĩa** với thao tác hiện trường hay xác nhận hoàn tất của kỹ thuật viên: `Arrived` là tín hiệu phía máy/ngân hàng; `Pending Arrival` là thư nhắc tự động theo giờ của TMS (ô `Step` gốc thường gồm nhiều dòng kết thúc bằng `Pending Arrival`); `Close` là thông báo tự đóng sự cố từ TMS (thường khi máy tự hết lỗi). Cả 3 bước **không tạo ticket** và **không tự đổi trạng thái hay mốc thời gian xử lý của ticket**, chỉ gắn tham khảo và phát nhắc nhở theo quy tắc §9 (quyết định **D8, D11, D13**) | CC-06, CC-07, CC-20 |
| `Tower` và người liên hệ | Trường `Tower` (`LEFT`/`RIGHT`, cho biết khoang lỗi) **bắt buộc cho cả 3 dòng máy VTM, CDM, CRS**; khoang lỗi không cố định theo máy, ô `Tower` có thể trống hoặc lẫn thêm chữ ghi chú sau từ đầu tiên (§6). Ô `Contact` gồm **2–4 dòng** theo mẫu `Tên - SĐT - email` (SĐT có thể là `N/A`) | CC-04, CC-05, CC-20 |
| Quy mô thiết kế | Lưu lượng thiết kế **khoảng 75 thư cảnh báo/ngày** (khoảng 2.300 thư/tháng), phát sinh cả 7 ngày trong tuần, tập trung cao điểm vào đầu giờ sáng (lô cảnh báo ban đêm gửi dồn buổi sáng) | CC-01, CC-03, CC-19 |
| Cảnh báo lặp | Cùng một thiết bị (ví dụ giả lập máy `00000000`) có thể phát sinh nhiều thư cảnh báo mang mã `INC` khác nhau trong vòng 24 giờ hoặc khi ticket trước của máy còn đang mở → vẫn tạo ticket mới và gắn cờ nghi trùng (`MAY_DANG_CO_TICKET_MO`, `CANH_BAO_LAP`) để điều phối viên quyết định (§9, quyết định **D6**) | CC-12 |

---

## 2. Mục tiêu và tiêu chí chấp nhận

| # | Tiêu chí | Mục tiêu | Căn cứ |
|---|---|---|---|
| 1 | Không mất thư | 100% thư vào hộp thư có trạng thái cuối (tạo ticket / cập nhật ticket / TMS không khớp ticket / trùng / bỏ qua có lý do / hàng đợi tay) | — |
| 2 | Không tạo trùng | 0 ticket trùng cùng mã sự cố | CC-05, CC-08 |
| 3 | Độ trễ nhận thư → tạo ticket | p99 ≤ 60 giây; cảnh báo nếu > 5 phút | CC-01, CC-14 |
| 4 | Tỷ lệ tạo tự động đúng | ≥ 97% trong giai đoạn chạy thử trước khi bật tự động | — |
| 5 | Thư không xử lý được | 100% vào hàng đợi tay, kèm lý do | — |

---

## 3. Kiến trúc

```
 Gmail (hộp thư riêng)
   │  ① Nhận thư mới: Gmail API watch (Pub/Sub) + quét dự phòng 1 phút/lần
   ▼
 [Thu nhận] ──② Lưu thư thô (.eml) + metadata, idempotent theo Gmail message id
   ▼
 [Lọc nguồn] ──③ Re/Fw/Fwd/TL/TR (trước người gửi), danh sách người gửi cho phép, chống vòng lặp chung trên header, kiểm tra xác thực ──▶ BỎ QUA (có lý do) / HÀNG ĐỢI TAY (DMARC fail)
   ▼
 [Chọn mẫu + Kiểm mode OFF] ──④a chọn mẫu theo người gửi (không theo tiêu đề, §6.1); nếu mẫu `mode = OFF` → dừng, giữ trạng thái `MOI` (chưa phân tích thân thư)
   ▼
 [Phân tích theo mẫu] ──④b trích trường từ bảng HTML 9 cột ──▶ HÀNG ĐỢI TAY (không khớp mẫu / bước TMS lạ)
   │  (riêng Step ∈ {Arrived, Pending Arrival, Close}: chuyển thẳng sang ⑦ tra ticket theo (customer_id, reference_no), không qua ⑤⑥)
   ▼
 [Chuẩn hóa + Khớp thiết bị] ──⑤ Terminal No. → thiết bị ──▶ HÀNG ĐỢI TAY (0 hoặc >1 thiết bị)
   ▼
 [Làm giàu] ──⑥ khách hàng, trạm, SLA, người liên hệ, tower, mặc định
   ▼
 [Vòng đời INC + Chống trùng] ──⑦ INC mới → lọc D10 (`customer_config`) (HÀNG ĐỢI TAY: LOAI_LOI_CAN_DUYET) hoặc tạo; gửi lại → cập nhật/TRÙNG; Arrived/Pending Arrival/Close → ghi mốc / TMS_KHONG_KHOP; cảnh báo lặp 24h
   ▼
 [Quyết định theo chế độ] ──⑧ CHẠY THỬ / HỖ TRỢ / TỰ ĐỘNG
   ▼
 [Tạo / cập nhật ticket] ──⑨ gán nhãn Gmail, ghi nhật ký, đo độ trễ ──▶ thư báo trạng thái cho ngân hàng (D9, D40)
```

**Nguyên tắc**
- Mỗi bước ghi kết quả vào bản ghi `email_message` (mục 12). Có thể chạy lại từ bất kỳ bước nào mà không tạo trùng.
- Với các thư thông báo bước TMS không phải thư giao (`Step` là `Arrived`, `Pending Arrival` hoặc `Close`), hệ thống tra ticket theo cặp `(customer_id, reference_no)` (lấy `customer_id` từ mẫu email) ngay trước bước khớp thiết bị ⑤⑥, nên dù `ATM ID` chưa khai báo hoặc trùng trong danh mục, thư vẫn đi vào nhánh gắn ticket (`DA_CAP_NHAT_TICKET`) hoặc `TMS_KHONG_KHOP`, không bị đẩy vào `HANG_DOI_TAY`. Theo quyết định **D11**, các thư này **không bao giờ tự đổi trạng thái hay các mốc thời gian xử lý của ticket** (`arrive_time`, `start_time`, `completion_time`… chỉ do người dùng hệ thống VPM cập nhật).
- Với thư giao (`Assigned`/`In Progress`) của mã `INC` mới có dòng đầu ô `Problem` khớp danh sách quy tắc loại lỗi cần duyệt lưu duy nhất tại `customer_config.d10_review_rules` của khách hàng (quyết định **D10**, khởi tạo `prefix` `"Laser Printer"` và `contains` `"Open slow transaction"`, không phân biệt hoa thường), hệ thống đưa vào `HANG_DOI_TAY` với lý do `LOAI_LOI_CAN_DUYET` (ở `HO_TRO` và `TU_DONG`) để điều phối viên chọn tạo ticket hoặc bỏ qua.
- **Không xóa thư trong Gmail.** Chỉ gắn nhãn trạng thái.
- Quy tắc phân tích nằm trong **mẫu cấu hình `email_template` có phiên bản**, còn danh sách loại lỗi cần duyệt D10 lưu duy nhất ở **`customer_config`** theo khách hàng. Đổi cấu hình không cần sửa mã; mỗi ticket ghi lại mẫu và phiên bản đã dùng.

---

## 4. Kết nối Gmail

> Vòng quét (§4.1) đã có mã. Lớp nối Gmail trong bảng dưới chưa có; hiện chỉ có nguồn đọc tệp dùng cho kiểm thử, nên `MAIL_SOURCE` để trống và vòng quét không chạy.

| Hạng mục | Thiết kế |
|---|---|
| Hộp thư | Một hộp thư **riêng** cho ticket, dùng **Google Workspace** của VPM với ứng dụng OAuth loại *Internal*; quản trị viên Workspace của VPM quản lý quyền (đặc tả D19) |
| Lý do nên dùng Workspace | Với Gmail cá nhân, ứng dụng OAuth loại *External* ở trạng thái *Testing* có refresh token **hết hạn sau 7 ngày**; muốn dùng lâu dài phải qua thẩm định của Google cho phạm vi Gmail hạn chế. Workspace *Internal* không vướng hai điều này |
| Phạm vi quyền | `gmail.modify` (đọc và gắn nhãn). Không dùng quyền gửi thư nếu chưa bật thư xác nhận |
| Nhận thư mới | `users.watch` → Pub/Sub, **gia hạn watch hằng ngày** (watch hết hạn sau 7 ngày). Đọc thay đổi bằng `users.history.list` từ `historyId` đã lưu |
| Dự phòng | Quét `messages.list` mỗi 1 phút cho thư chưa có nhãn trạng thái; nếu `historyId` quá cũ thì quét lại toàn bộ trong khoảng thời gian gần nhất |
| Thư rác | Tạo bộ lọc Gmail "Không bao giờ gửi vào Spam" cho người gửi TMS, và khi quét dùng `includeSpamTrash=true` để không sót thư bị xếp nhầm vào Spam (căn cứ: CC-13) |
| Nhãn trạng thái | `ticket/da-xu-ly` (gồm `DA_TAO_TICKET` và `DA_CAP_NHAT_TICKET`), `ticket/tms-khong-khop` (cho `TMS_KHONG_KHOP`), `ticket/trung`, `ticket/hang-doi-tay`, `ticket/bo-qua`, `ticket/loi` |

Theo quyết định **D35** của đặc tả, tầng thu nhận thiết kế theo kiểu **cắm nguồn thư** (phần đọc, lọc và phân tích từ bước ② trở đi không phụ thuộc nguồn): bản đầu dùng **Gmail API** của Google Workspace (D19), dự phòng **IMAP** khi đổi nhà cung cấp hộp thư hoặc phải dùng máy chủ thư trong nước (đặc tả mục 16.1 dòng 21); không dùng dịch vụ nhận thư qua webhook của bên thứ ba ở nước ngoài.

### 4.1 Vòng quét

Chạy trong tiến trình nền, không chạy trong API. Mỗi lượt đi hết danh sách thư của nguồn, thu nhận từng thư rồi báo kết quả lại cho nguồn (`settle`). Nguồn tự nhớ đã đọc tới đâu; thư có kết quả `LOI` hoặc `THAT_BAI` thì lượt sau đưa lại.

| Tình huống | Xử lý |
|---|---|
| Xong một lượt | Nghỉ 60 giây rồi mới quét tiếp, nên hai lượt không chồng nhau |
| Các lượt lỗi liên tiếp | Nghỉ 1, 2, 4 rồi tối đa 5 phút |
| Thu nhận một thư ném lỗi hoặc quá 10 phút | Kết quả `THAT_BAI`, làm thư kế tiếp. Ba thư liên tiếp như vậy thì dừng lượt |
| Thư tải hoặc lưu tệp hỏng (`LOI`) | Lượt vẫn tính là kết nối tốt |
| Báo kết quả cho nguồn hỏng hoặc quá 2 phút | Đi tiếp; thư đó được đưa lại và nhận `DA_CO` |
| Lấy danh sách lỗi, hoặc chờ thư kế tiếp quá 2 phút | Dừng lượt |
| Tắt tiến trình | Làm nốt thư đang dở, tối đa 8 giây, rồi mới dừng hàng đợi việc và đóng CSDL. Thư chưa xong được nhận lại ở lần chạy sau |

Mỗi lượt ghi lỗi **đầu tiên** gặp phải. Mã lỗi: `MAILBOX_AUTH_FAILED`, `MAILBOX_UNREACHABLE`, `MAILBOX_LIST_FAILED`, `MAILBOX_SETTLE_FAILED`, `MAIL_INGEST_FAILED`. Nhật ký chạy và CSDL chỉ có mã, không có địa chỉ hộp thư, tên máy chủ hay lỗi gốc.

---

## 5. Lọc nguồn và chống vòng lặp

Trong hộp thư vận hành thực tế, các thư trả lời/chuyển tiếp (`Re:`/`Fw:`) và thư ngoài luồng cảnh báo TMS chiếm tỷ trọng đáng kể (căn cứ: CC-03, CC-19). Các luật dưới đây loại bỏ trọn nhóm thư này sang trạng thái `BO_QUA`, không để bảng TMS bị trích dẫn lại hoặc thư thông báo trạng thái tạo ticket giả:

1. **Lọc theo header trước khi tải thân thư:** thư trả lời/chuyển tiếp thực tế thường đính kèm nhiều ảnh, tài liệu PDF hoặc video dung lượng lớn (căn cứ: CC-03, CC-19). Bước thu nhận đọc metadata/header trước, đủ 9 header lõi cần (`From`, `Subject`, `Date`, `Message-ID`, `In-Reply-To`, `References`, `Auto-Submitted`, `X-Autoreply`, `Authentication-Results`); nếu bị loại ngay ở bước lọc nguồn thì ghi bản ghi `BO_QUA` mà **không cần tải toàn bộ thân thư và tệp đính kèm**. Chỉ `BO_QUA` mới bỏ tải; thư `XAC_THUC_THAT_BAI` vẫn tải đủ `.eml` để hiện và gợi ý trường trên hàng đợi tay.
2. **Loại thư trả lời/chuyển tiếp (Re/Fw) — kiểm tra TRƯỚC danh sách người gửi:** bỏ qua thư có header `In-Reply-To`/`References` hoặc tiêu đề bắt đầu bằng `Re:`/`Fw:`/`Fwd:`/`TL:`/`TR:` (không phân biệt hoa thường) → `BO_QUA` với lý do **`RE_FW`**, kể cả khi người gửi không thuộc danh sách cho phép hoặc thân thư có trích lại bảng HTML của TMS.
3. **Danh sách người gửi cho phép** (cấu hình theo khách hàng): ban đầu chỉ địa chỉ TMS của TPBank (`support.vhml@tpb.com.vn`). Thư từ địa chỉ khác → `BO_QUA` với lý do **`NGUOI_GUI_LA`** (tương ứng `NON_TMS_SENDER` trong `docs/test-emails/expected.json`). Riêng thư từ chính địa chỉ gửi của hệ thống VPM được kiểm **trước** danh sách này và ghi lý do `VONG_LAP` (mục 4), để thống kê vòng lặp không lẫn vào `NGUOI_GUI_LA`.
4. **Chống vòng lặp (áp dụng chung trên header cho toàn hộp thư, không phụ thuộc bước khớp thiết bị để đọc `equipment.distributor`):**
   - Bỏ qua thư từ chính địa chỉ gửi của hệ thống VPM (kiểm trước mục 3) và thư tự động trả lời (header `Auto-Submitted` khác `no`, có `X-Autoreply`) → `BO_QUA` (`VONG_LAP`).
   - Bỏ qua thư từ địa chỉ gửi của iService (`VN.iService@grgbanking.com`, không phân biệt hoa thường; → `BO_QUA`, lý do `NGUOI_GUI_LA` / `NON_TMS_SENDER`) và thư có tiêu đề chứa mẫu `In Progress T\d{12}` hoặc `Đang xử lý T\d{12}` (→ `BO_QUA`, lý do `VONG_LAP`; mục đích nghiệp vụ là bảo vệ nhóm máy GRG khi chạy song song, áp dụng trực tiếp ở tầng header cho toàn hộp thư vì tiêu đề thư gốc TMS không chứa mã `T\d{12}`; căn cứ: CC-03, CC-13).
5. **Xác thực người gửi:** đọc header `Authentication-Results` (SPF, DKIM, DMARC) và lưu lại; thư có nhiều header này thì chỉ dùng **header trên cùng**, do máy chủ nhận thư thêm vào sau cùng (các header dưới có thể do người gửi tự đặt). Trong header đó cũng có phần người gửi đặt được (chú thích, `smtp.mailfrom`), nên chỉ nhận `dmarc=` ở đầu mỗi mệnh đề, sau khi bỏ chú thích và chuỗi trong dấu ngoặc kép. Để không thể giấu một kết quả `fail` sau một `pass`, chỉ nhận `pass` khi chữ `dmarc` xuất hiện **đúng một lần** trong cả header, tính cả chú thích và chuỗi trong ngoặc kép, không tính tên máy chủ ở đầu; header sai cú pháp thì coi như không có kết quả nào. Hai trường hợp này vào hàng đợi tay, nên có thể loại oan thư thật mà máy chủ nhận ghi thêm `dmarc=pass` trong chú thích: đợt 2.3 đo tỷ lệ này trên hộp thư thật, và chỉ tin header do đúng máy chủ nhận thư của VPM ghi. Địa chỉ người gửi lấy từ địa chỉ thật của `From`, không lấy từ tên hiển thị; không có đúng một header `From` với đúng một địa chỉ thì coi là người gửi lạ. Thư gốc từ TMS đều đạt SPF, DKIM (`d=tpb.com.vn`) và DMARC (căn cứ: CC-03, CC-19). **Tạm theo mặc định cấu hình được (đặc tả 16.1 dòng 31):** **bật chặn thư không đạt DMARC** (kết quả `dmarc` khác `pass`, kể cả không có kết quả DMARC) bằng cách đưa vào hàng đợi tay với lý do `XAC_THUC_THAT_BAI` (không xóa thư); có cấu hình chuyển về chỉ ghi cảnh báo khi cần. *(Lưu ý: tên miền gửi thư riêng của VPM cần được IT VPM cấu hình đầy đủ SPF, DKIM, DMARC trước khi bật gửi thư báo trạng thái ra ngoài để tránh rơi vào Spam, xem §15 và §17; căn cứ: CC-13.)*
6. **Thứ tự kiểm** (mỗi thư chỉ ghi lý do khớp đầu tiên): `RE_FW` → địa chỉ gửi của hệ thống VPM (`VONG_LAP`) → ngoài danh sách cho phép (`NGUOI_GUI_LA`) → `Auto-Submitted`/`X-Autoreply`/mẫu tiêu đề iService (`VONG_LAP`) → DMARC (`XAC_THUC_THAT_BAI`). Vì vậy thư tự động trả lời từ người gửi lạ mang lý do `NGUOI_GUI_LA`, không phải `VONG_LAP`; cả hai đều là `BO_QUA`.
7. **Tệp đính kèm:** thư gốc TMS không có tệp đính kèm (căn cứ: CC-03); vẫn giữ quy tắc chỉ lưu, không mở hay chạy nếu phát sinh sau này.

---

## 6. Phân tích theo mẫu cấu hình

### 6.1 Cấu trúc một mẫu

```json
{
  "id": "tpbank-tms",
  "version": 1,
  "mode": "CHAY_THU",
  "condition": { "sender": ["support.vhml@tpb.com.vn"], "subject_hint_regex": "\\bKPSC\\b" },
  "fields": {
    "terminal_no":       { "source": "html_table", "column": "ATM ID", "regex": "^(\\d{8})$", "group": 1 },
    "reference_no":      { "source": "html_table", "column": "Reference number", "regex": "\\b([A-Z]{1,4}\\d{10,16})\\b", "group": 1 },
    "fault_start_time":  { "source": "html_table", "column": "Start Date", "format": "dd-MMM-yyyy HH:mm:ss", "timezone": "+07:00" },
    "fault_description": { "source": "html_table", "column": "Problem", "keep_raw": true },
    "tower":             { "source": "html_table", "column": "Tower", "parse": "first_word_left_right", "rest_to": "tower_note", "fallback": { "source": "derived", "rule": "tower_v1", "flag": "tower_inferred" } },
    "contacts":          { "source": "html_table", "column": "Contact", "split_lines": true, "line_format": "Tên - SĐT - email" },
    "address":           { "source": "html_table", "column": "Address" },
    "step":              { "source": "html_table", "column": "Step", "parse": "last_nonempty_line", "raw_to": "tms_step_raw", "allowed": ["Assigned", "In Progress", "Arrived", "Pending Arrival", "Close"] },
    "fault_name":        { "source": "html_table", "column": "Problem", "parse": "first_nonempty_line", "fallback": "intro_fault_name" },
    "intro_fault_name":  { "source": "html_intro", "patterns": ["intro_general", "intro_c"], "optional": true, "store_only": true },
    "fault_category":    { "source": "html_intro", "regex": "phân loại(?: lỗi)?\\s+([^\\n<]+)", "group": 1, "optional": true, "store_only": true },
    "events":            { "source": "html_table_list", "section": "List Events", "store_only": true }
  },
  "defaults": { "ticket_type": "Corrective Maintenance", "fault_level": "Normal", "status": "NEW", "source": "EMAIL" }
}
```

Phần cấu hình được là người gửi, mẫu tiêu đề, tên 9 cột, mẫu tìm mã máy và mã sự cố, danh sách bước TMS, chặn DMARC và cửa sổ lặp. Ở GĐ2, API và màn `EM-04` chỉ cho sửa tên mẫu, người gửi, tên 9 cột, chặn DMARC và cửa sổ lặp; biểu thức chính quy và danh sách bước TMS chỉ đọc (Q3 của đợt 2.2, chủ dự án chốt 27/12/2026). Bốn trường `fault_name`, `intro_fault_name`, `fault_category`, `events` cùng luật `tower_v1` nằm trong mã, chưa cấu hình được ở GĐ2. `atm_name` (cột `ATM NAME`) cũng là một trường của mẫu.

Khóa JSON dùng cùng tên với cột của bảng `email_template` và bảng `ticket` ở đặc tả (`condition`, `fields`, `defaults`, `fault_start_time`, `reference_no`…). Danh sách loại lỗi cần điều phối viên duyệt (D10) **không** lưu trong `email_template` mà lưu duy nhất tại `customer_config.d10_review_rules` của khách hàng (mục 6.4 đặc tả) dạng mảng đối tượng `{ "match": "prefix" | "contains", "pattern": "..." }` không phân biệt hoa thường.
- **Trích theo ô bảng HTML (`html_table`):** toàn bộ trường chính trích từ bảng 9 cột trong thân thư; các thư cảnh báo thiết bị có `KPSC` trên tiêu đề nhưng không có bảng 9 cột đi vào hàng đợi tay `KHONG_KHOP_MAU` (căn cứ: CC-03). Tiêu đề thư chỉ dùng để đối chiếu (`subject_ok`), không dùng để chọn mẫu, **không dùng đuôi tiêu đề làm trạng thái** và không dùng để bóc trường chính (căn cứ: CC-06, CC-14).
- **Tiền xử lý HTML trước khi trích:**
  - Trong ô bảng: đổi `<br>` và thẻ đóng khối (`</p>`, `</div>`) thành xuống dòng, bỏ các thẻ còn lại, giải mã thực thể HTML (mọi ô đều bắt đầu bằng `&nbsp;`), rồi cắt khoảng trắng từng dòng. Ô `Problem` có thể xuống dòng bằng cả `<p>` lẫn `\r\n` bên trong `<p>`.
  - Đoạn mở đầu (`html_intro`): chữ "phân loại" nằm trong thẻ `<span>` và được mã hóa thực thể (`ph&acirc;n loại`), nên phải bỏ thẻ và giải mã thực thể trước khi trích `intro_fault_name` và `fault_category`.
  - `List Events` (`html_table_list`): mỗi sự kiện là **một bảng riêng** có dòng tiêu đề `List Events`. Phải gom tất cả các bảng này theo thứ tự, không chỉ lấy bảng đầu.
- **Ô `Step` quyết định hành động theo vòng đời INC (§9):** chuẩn hóa ô nhiều dòng bằng cách lấy **dòng cuối khác rỗng** làm trạng thái hiện tại (ví dụ `Assigned` + xuống dòng + `In Progress` → `In Progress`; `Assigned` + xuống dòng + `Pending Arrival` → `Pending Arrival`), đồng thời lưu nguyên văn ô vào `tms_step_raw`. Tập **5 giá trị cho phép (`allowed`)**: `Assigned`, `In Progress`, `Arrived`, `Pending Arrival`, `Close`; nếu gặp giá trị ngoài 5 giá trị này (ví dụ `Opening`) → đưa vào hàng đợi tay với lý do **`BUOC_TMS_LA`** (căn cứ: CC-06).
- **Đoạn mở đầu (`html_intro`) — mẫu tổng quát + dạng (c), chỉ dùng làm dự phòng (căn cứ: CC-04, CC-20):**
  - **Mẫu tổng quát** (`intro_general`, không phân biệt hoa thường):
    `^(Máy đang|Anh\\Ch[iị])\s+(?:(In Progress|Completed|Pending Arrival)\s+)?lỗi\s+<X>[ - …][ phân loại [lỗi] <Y>]`
    Khớp các biến thể: `Máy đang lỗi <X> …`, `Máy đang In Progress lỗi <X> …`, `Anh\CHị In Progress lỗi <X> - …`, `Anh\CHị Completed lỗi <X> - …`, `Anh\CHị Pending Arrival lỗi …`, `Máy đang Pending Arrival lỗi …`.
  - **Dạng (c):** `^Máy\s+(?:CRS|VTM|CDM)\s+.+?\s+\d{8}\s+đang lỗi\s+<X>[ phân loại [lỗi] <Y>]`.
  - **Vai trò dự phòng:** `fault_name` là **tên lỗi chính thức** (dòng đầu ô `Problem`, khớp `expected.json` và FR-M5-04). Tên lỗi trích từ câu mở đầu lưu ở khóa riêng **`intro_fault_name`**, **chỉ dùng dự phòng cho `fault_name` khi dòng đầu ô `Problem` trống** (cùng `fault_category` tùy chọn lưu vào `email_message.parsed` để tra cứu). `intro_fault_name` giữ cả phần sau dấu ` - ` (ví dụ `Receipt Printer - Paper out`), chỉ cắt từ chữ `phân loại`. Các thư `EKYC`/`CRM` có câu mở đầu dạng khác (`Máy eKYC TPBank <chi nhánh>…`, `Máy CRM <nhãn> …`) **không bắt buộc khớp** — không chặn việc xử lý vì trường chính luôn lấy từ bảng trường 9 cột.
- **Chọn mẫu:** `condition` chỉ xét người gửi; `subject_hint_regex` chỉ ghi `subject_ok` vào `parsed` để đối chiếu, **không** loại thư. Thư không có bảng 9 cột vẫn vào hàng đợi tay `KHONG_KHOP_MAU` như trên.
- **Mã sự cố (`reference_no`):** giữ regex linh hoạt `\b([A-Z]{1,4}\d{10,16})\b` (hoặc `^[A-Z]{1,4}\d{10,16}$` trên ô bảng) để đọc trọn cả định dạng hiện hành `INC` + 14 chữ số (ví dụ giả lập `INC26120500000001`) lẫn định dạng cũ 13–16 chữ số (ví dụ giả lập `INC2026041400000001`; căn cứ: CC-03, CC-20).
- **Loại lỗi cần điều phối viên duyệt (quyết định D10):** lưu duy nhất tại **`customer_config.d10_review_rules`** theo từng khách hàng (quản trị trên `CU-02`, API `/customers/{id}/config`, không lưu trong `email_template`, không sửa mã; ghi chú *có thể điều chỉnh sau*) dạng mảng đối tượng `{ "match": "prefix" | "contains", "pattern": "..." }` so khớp **không phân biệt hoa thường** trên dòng đầu ô `Problem`. Cấu hình khởi tạo: `[{ "match": "prefix", "pattern": "Laser Printer" }, { "match": "contains", "pattern": "Open slow transaction" }]` (căn cứ: CC-08, CC-20). Khi thư giao mã INC mới khớp bất kỳ quy tắc nào trong danh sách này: ở chế độ `HO_TRO` và `TU_DONG` **không tự tạo ticket** mà đưa vào hàng đợi tay với lý do **`LOAI_LOI_CAN_DUYET`** để điều phối viên chọn tạo ticket hoặc bỏ qua; ở `CHAY_THU` giữ `DA_PHAN_TICH` và chỉ ghi nhánh dự kiến.
- **Ô `Tower` (bắt buộc cho cả 3 dòng máy VTM, CDM, CRS):** đọc **từ đầu tiên** khớp `left|right` (không phân biệt hoa thường) → chuẩn hóa `LEFT`/`RIGHT`; **phần chữ ghi chú còn lại** trong ô (nếu có) đưa vào `tower_note` (**không bỏ**). Nếu ô trống hoặc từ đầu tiên không phải `LEFT`/`RIGHT` → áp dụng luật suy luận `tower_v1` và gắn cờ **`tower_inferred = true`** hiển thị trên ticket, đồng thời vẫn lưu phần chữ gốc vào `tower_note` (căn cứ: CC-04, CC-20).
- **Ô `Problem` và đoạn mở đầu:** ở thư tự động, ô `Problem` có thể chứa **nhật ký thiết bị chi tiết** sau ghi chú nên giữ nguyên văn (`keep_raw: true`). Khi ô `Problem` khác đoạn mở đầu, `fault_description` lấy ô `Problem` và lưu kèm đoạn mở đầu, `fault_name`, `intro_fault_name`, `fault_category` (tùy chọn) cùng toàn bộ `List Events` trong `email_message.parsed` (đặc tả D34).
- **Bảng hộc tiền và bảng thẻ:** đề xuất **bỏ qua không đưa vào ticket** (chỉ nằm trong thư thô `.eml` lưu mã hóa), vì dữ liệu tiền mặt trong máy là thông tin nhạy cảm (§14).
- **Mẫu chung cho VTM, CDM và CRS:** dùng chung mẫu `tpbank-tms` cho cả 3 dòng máy VTM, CDM, CRS và các thư cảnh báo thiết bị khác có cùng bảng 9 cột (căn cứ: CC-01, CC-03).

### 6.2 Quy tắc trích trường

| Trường | Quy tắc | Căn cứ |
|---|---|---|
| Thời điểm lỗi | Lấy từ ô `Start Date` trong bảng trường; định dạng `dd-Mmm-yyyy HH:mm:ss`, tháng viết tắt tiếng Anh, múi giờ `+07:00`. Thư giao thiếu hoặc sai ô này → `THIEU_TRUONG_BAT_BUOC` (đặc tả D58) | CC-03, CC-04, CC-05 |
| Trạng thái TMS (`step`) | Lấy từ ô `Step`, chuẩn hóa ô nhiều dòng → **dòng cuối khác rỗng**; 5 giá trị cho phép: `Assigned`, `In Progress`, `Arrived`, `Pending Arrival`, `Close`; lưu nguyên văn vào `tms_step_raw`. **Không dùng đuôi tiêu đề**. Giá trị ngoài 5 bước trên (ví dụ `Opening`) → hàng đợi tay (`BUOC_TMS_LA`). Các bước TMS không đổi trạng thái hay mốc xử lý của ticket (quyết định **D11**) | CC-06 |
| Mô tả lỗi | Lấy **nguyên văn** ô `Problem` cho `fault_description` (`keep_raw`, kể cả nhật ký thiết bị chi tiết ở thư tự động hoặc ghi chú tái diễn ở thư gửi lại); lưu kèm đoạn mở đầu, `fault_name`, `intro_fault_name`, `fault_category` (tùy chọn) và toàn bộ `List Events` trong `email_message.parsed` (đặc tả D34); `intro_fault_name` chỉ dùng **dự phòng** cho `fault_name` khi dòng đầu `Problem` trống (thư eKYC/CRM khác mẫu không bắt buộc khớp) | CC-03, CC-04, CC-20 |
| Thông điệp thiết bị và ghi chú | Tách nội dung ô `Problem` theo xuống dòng (`\r\n`, `\r`, `\n` hoặc thẻ ngắt dòng HTML). Dòng đầu là thông điệp thiết bị (thư tự động) hoặc tên lỗi người nhập (đồng thời là đầu vào lọc loại lỗi cần duyệt **D10**); các dòng sau là ghi chú. **Không tách theo dấu phẩy** | CC-03, CC-05 |
| Mã sự cố | Lấy từ ô `Reference number`; khớp regex linh hoạt `^[A-Z]{1,4}\d{10,16}$` (bao quát cả định dạng hiện hành `INC` + 14 chữ số và định dạng cũ 13–16 chữ số) | CC-03, CC-05, CC-20 |
| Terminal No. | Lấy từ ô `ATM ID`; chuỗi 8 chữ số, **giữ số 0 đứng đầu** (ví dụ giả lập `00000000`), không ép kiểu số | CC-03, CC-05 |
| Tower | **Bắt buộc cho cả VTM, CDM, CRS**. Đọc **từ đầu tiên** của ô `Tower` khớp `left\|right` (không phân biệt hoa thường) → `LEFT`/`RIGHT`; phần chữ còn lại đưa vào `tower_note` (không bỏ). Nếu ô trống hoặc không có `LEFT`/`RIGHT` → dùng luật dự phòng **`tower_v1`** và gắn cờ **`tower_inferred = true`**: (1) đoạn ghi chú cuối bắt đầu bằng `Left`/`Right` → lấy giá trị đó; (2) khớp bộ từ khóa module tiền và EPP/Encryptor (không phân biệt hoa thường; xét dòng đầu `Problem` và các dòng ghi chú): `dispenser`, `deposit`, `acceptor`, `cash`, `cdm`, `crm`, `shutter`, `tiền`, `kẹt tiền`, `kén tiền`, `note`, `epp`, `encryptor` → `RIGHT`, còn lại (Receipt Printer, Lost Communications, Cam Face ID, DVR, Card Reader…) → `LEFT` | CC-04, CC-05, CC-20 |
| Người liên hệ | Lấy từ ô `Contact` (**2–4 dòng**), tách từng dòng theo mẫu `Tên - SĐT - email` (SĐT có thể là `N/A`; có cả hộp thư nhóm DVKH, HUB). **Liên hệ chính** điền vào ticket là dòng đầu tiên có số điện thoại hợp lệ (bỏ qua dòng `N/A`; SĐT hợp lệ theo đặc tả D59: chỉ xét cột SĐT, bỏ dấu cách và dấu chấm, `+84` đổi thành `0`, còn 9–11 chữ số bắt đầu bằng `0`); toàn bộ danh sách lưu trong `email_message.parsed` để hiển thị trên ticket. Dự phòng theo mục 8 khi ô trống hoặc không có SĐT hợp lệ | CC-03, CC-05 |
| Giờ gọi vào (Call-in) | **Giờ Gmail nhận thư** (`internalDate`), không phải `Start Date`. Lưu riêng cả `Start Date` và header `Date` | CC-03, CC-05, CC-20 |
| Mức lỗi | **Mức lỗi do ngân hàng quyết định:** mặc định `Normal` khi tạo tự động; KTV, `TEAM_LEAD`, `COORD` đổi được mức lỗi (nâng hoặc hạ) khi ngân hàng báo, mỗi lần đổi ghi nhật ký (đặc tả D24) | CC-05 |
| Loại dịch vụ | Mặc định `Corrective Maintenance` | CC-05 |

### 6.3 Đối chiếu với lõi phân tích hiện có

Lõi `packages/email-parser` (đợt 1.1 và 2.1, rà ngày 26/12/2026 ở commit `67f1a54`) khớp 70/70 thư mẫu. Lõi nhận dữ liệu qua tham số, không đọc CSDL. Hai khác biệt về cách ghi, không đổi hành vi: mã dùng tên camelCase (`terminalNo` ↔ `terminal_no`), và nhánh vòng đời dùng mã nội bộ dưới đây.

| Nhánh (`Lifecycle`) | Nghĩa | Trạng thái, lý do của thư ở `TU_DONG` |
|---|---|---|
| `TAO_MOI` | Thư giao, mã INC mới | `DA_TAO_TICKET`, hoặc `HANG_DOI_TAY` nếu khớp thiết bị không thành (§7) |
| `LOAI_LOI_CAN_DUYET` | Thư giao, mã INC mới, thuộc D10 | `HANG_DOI_TAY`, `LOAI_LOI_CAN_DUYET`; khớp thiết bị không thành thì theo lý do của §7 vì bước ⑤ chạy trước bước ⑦ |
| `CAP_NHAT_GUI_LAI` | Gửi lại, có đổi hoặc sau `Close` | `DA_CAP_NHAT_TICKET` |
| `BO_TRUNG` | Gửi lại, không đổi | `TRUNG` |
| `TMS_ARRIVED`, `TMS_PENDING_ARRIVAL`, `DONG_TMS` | Bước TMS, đã có ticket | `DA_CAP_NHAT_TICKET` |
| `TMS_KHONG_KHOP` | Bước TMS, chưa có ticket | `TMS_KHONG_KHOP` |
| `GAN_CHO` (thêm ở GĐ2) | Thư đến sau khi thư giao đầu còn chờ (§10.1) | Gắn chờ theo thư giao đầu |
| `KHONG_KHOP_MAU`, `BUOC_TMS_LA`, `THIEU_TRUONG_BAT_BUOC` | Không xử lý tự động được; kiểm theo đúng thứ tự này | `HANG_DOI_TAY`, lý do cùng tên |

Ở `CHAY_THU`, thư xử lý được (sáu hàng đầu của bảng; thư giao phải khớp đúng một thiết bị theo §7) giữ `DA_PHAN_TICH` và chỉ ghi nhánh vào `parsed` (§10). Hàng cuối của bảng và thư giao không khớp hoặc khớp nhiều thiết bị, kể cả thư D10, vẫn vào `HANG_DOI_TAY`.

**Phần lõi thêm ở GĐ2 đợt 2.1:**

| Thiết kế | Cách làm trong mã |
|---|---|
| Mẫu có phiên bản, đổi cấu trúc trường không cần sửa mã (§6.1, FR-M5-04) | `parserConfigFrom` dựng cấu hình từ `email_template`; tên cột và regex của mã máy, mã sự cố lấy từ `fields`. **Vẫn viết cứng:** luật `tower_v1` (`tower.ts`) và mẫu câu mở đầu (`intro.ts`), muốn đổi phải sửa mã. Không cho mẫu cấu hình hai phần này |
| Tách ô `Contact`, chọn liên hệ chính (§6.2, D59) | `parseContactLine`, `normalizePhone`, `primaryContact` |
| Thư giao thiếu hoặc sai `Start Date` vào hàng đợi tay (D58) | `ownQueueReason` |
| So với thư đã xử lý trước đó, thư đến lệch thứ tự | `replayIncident` chạy lại cả chuỗi `(customer_id, reference_no)` theo giờ nhận, so `Close` theo giờ gửi trong header. Cảnh báo lặp theo `equipment_id` do máy chủ tính (§12.3); `processBatch` chỉ còn dùng để chấm bộ 70 thư |
| Gắn chờ thư cùng mã INC khi thư giao đầu ở hàng đợi tay (§10.1) | Nhánh `GAN_CHO` |
| Lọc header trước khi tải thân thư (§5) | `readHeaders` đọc riêng phần header, cho cùng kết quả lọc như đọc cả thư |

---

## 7. Chuẩn hóa và khớp thiết bị

1. **Khóa khớp:** Terminal No. so khớp **chuỗi chính xác** sau khi bỏ khoảng trắng. Không bỏ số 0 đứng đầu (ví dụ `00000000`). Hệ thống tra thiết bị theo cặp **(loại mã, mã)** với loại mã `1` = Equipment S/N, `2` = Terminal No. và lưu lại loại mã đã dùng để khớp (căn cứ: CC-05, CC-16, CC-17).
2. **Kết quả:**

   | Kết quả tra mã (đặc tả 5.3.1) | Bộ đọc thư làm |
   |---|---|
   | `TIM_THAY` (đúng 1 máy, `IN_USE`) | Đi tiếp bước làm giàu (căn cứ: CC-05) |
   | `KHONG_CON_SU_DUNG` (đúng 1 máy, trạng thái khác `IN_USE` hoặc trống, D47) | Đi tiếp như trên, vẫn tạo ticket, kèm cờ `MAY_KHONG_CON_SU_DUNG` (đặc tả D61) để điều phối viên kiểm tra (căn cứ: CC-17) |
   | `KHONG_TIM_THAY` | Hàng đợi tay, lý do `KHONG_TIM_THAY_THIET_BI` |
   | `NHIEU_KET_QUA` (từ 2 máy, cùng hay khác khách hàng) | Hàng đợi tay, lý do `NHIEU_THIET_BI` (căn cứ: CC-05, CC-17) |
   | Đúng 1 máy nhưng thuộc khách hàng khác với khách hàng của mẫu | Hàng đợi tay, lý do `KHAC_KHACH_HANG` (đặc tả D60) |

   Tập trạng thái đang dùng là hằng số `IN_USE_STATUSES` (chỉ gồm `IN_USE`). Hàm tra mã: [m3-thiet-bi.md](m3-thiet-bi.md) §3.
3. **Dự phòng S/N:** thư gốc TMS **không có số S/N thiết bị** (căn cứ: CC-03), nên không có đường khớp dự phòng theo S/N cho mẫu TPBank; giữ cơ chế khớp S/N trong thiết kế để dùng cho khách hàng khác nếu thư của họ có S/N.
4. **Loại máy và dòng máy (D46):** `equipment.equipment_type` lưu **mã model** (ví dụ `I60XL`), so sánh không phân biệt hoa thường (`I60XL` và `I60Xl` là một; căn cứ: CC-05, CC-17). **Dòng máy** (`EQUIPMENT_LINE`: VTM, CDM, CRS…) suy từ `parent_code` của mã model trong danh mục, không lưu trên `equipment`. `parent_code` có thể còn trống, khi đó chưa biết dòng máy và chờ `ADMIN` bổ sung ở màn danh mục. Không suy dòng máy từ `distributor` (chỉ phân biệt GRG/VPM, không phân biệt được VTM với CDM) hay từ `ATM NAME`.
5. **Chất lượng danh mục thiết bị:** kiểm tra định kỳ để cảnh báo Terminal No. trùng, trống hoặc sai định dạng chuẩn (căn cứ: CC-17).

---

## 8. Làm giàu dữ liệu ticket

| Trường ticket | Lấy từ | Căn cứ |
|---|---|---|
| Khách hàng, chi nhánh, địa chỉ, trạm dịch vụ, loại máy (mã model), bảo hành | Thiết bị đã khớp (chi nhánh còn trống thì gắn cờ `THIEU_CHI_NHANH`, điều phối viên bổ sung trên ticket theo đặc tả D56, không sửa danh mục máy) — **trạm dịch vụ luôn lấy từ danh mục thiết bị, không suy từ nhãn trong `ATM NAME`** (ví dụ nhãn `NTG` — Nha Trang thuộc trạm Miền Trung/Đà Nẵng, không tương ứng 1-1 với tên trạm) | CC-04, CC-05, CC-17 |
| SLA | Mức SLA (`sla_level_id`) **của thiết bị**; mức gán theo từng máy. Ticket lưu **bản sao** mức và giờ cam kết lúc tạo, nên đổi mức của máy sau đó không ảnh hưởng ticket cũ (D49). Thiết bị chưa có mức SLA thì vẫn tạo ticket, không vào hàng đợi tay, để trống hạn, gắn cờ `THIEU_MUC_SLA`, báo điều phối viên (D48, D56, D61) | CC-05 |
| Giờ cam kết SLA | Theo mức SLA; **giờ xử lý và TAT đổi khi phải thay linh kiện** (ví dụ cùng một mức: 4/4/8 giờ nếu không thay, 4/14/18 giờ nếu thay) → bộ tính SLA phải biết ticket có dùng linh kiện; công thức ở mục 8.1; ánh xạ từng mức hợp đồng **[Cần xác nhận]** | CC-15 |
| Người liên hệ, số điện thoại | **Liên hệ chính** (`contact_name`, `contact_phone`) lấy **dòng đầu tiên có số điện thoại** trong ô `Contact` của thư gốc (bỏ qua dòng `N/A`); toàn bộ danh sách 2–4 dòng lưu trong `email_message.parsed` và hiển thị trên ticket. Nếu ô `Contact` trống hoặc mọi dòng đều `N/A` → người liên hệ của **ticket gần nhất cùng thiết bị** → danh bạ gắn theo thiết bị (nhiều người thì lấy người đầu tiên có SĐT hợp lệ, xếp theo `contact.id`, đặc tả D59); nếu vẫn không có → vẫn tạo ticket, để trống và gắn cờ `THIEU_LIEN_HE`. **Chưa có ticket cũ ở cả ba dòng máy:** CRS chưa từng có, VTM/CDM thì chưa chuyển lịch sử từ iService (D51). Vì vậy lúc mới bật, nguồn dự phòng duy nhất là danh bạ: cần **nhập danh bạ liên hệ gắn theo máy trước khi bật tự động cho từng nhóm máy**, CRS trước theo D28 | CC-05 |
| Chuẩn hóa chuỗi | Cắt khoảng trắng đầu/cuối, bỏ dấu `'` thừa đứng đầu tên | CC-13, CC-16 |
| Kỹ sư | Để trống; bản đầu điều phối viên/trưởng nhóm giao tay (đặc tả D21), luật tự gán theo trạm để GĐ5 | CC-01 |

---

### 8.1 Bộ tính SLA (tóm tắt)

Hệ thống tự tính các chỉ tiêu SLA từ các mốc thời gian hiệu lực của ticket và lưu kết quả kèm phiên bản quy tắc (chỉ tiêu chưa có mốc kết thúc lưu `NULL`, `qualified = NULL` khi chưa hoàn tất); báo cáo tháng chỉ cộng các kết quả đã lưu (nguồn chính ở mục 5.6 và 5.9 của [đặc tả hệ thống](../dac-ta-he-thong-vpm.md); căn cứ: CC-15).

| Chỉ tiêu | Công thức |
|---|---|
| Lịch làm việc | Mặc định thứ 2–6 08:30–18:00; thứ 7 08:30–12:00; Chủ nhật nghỉ; múi giờ `+07:00`; ngày lễ khai trên từng lịch và chỉ áp dụng cho lịch đó (đặc tả D55), danh sách ngày lễ theo hợp đồng **[Cần xác nhận]**; lịch chọn theo D50, FR-M4-03: (1) khách hàng + trạm → (2) khách hàng → (3) trạm → (4) mặc định; ở (1) và (3) thử lần lượt từ trạm của máy qua các trạm cha đến gốc rồi mới sang bước sau |
| Phản hồi | Giờ làm việc từ **giờ hẹn SLM** đến **giờ đến nơi**; `0` nếu đến trước giờ hẹn |
| Xử lý | Giờ làm việc từ **giờ bắt đầu xử lý** đến **hoàn tất**; mặc định không trừ tạm dừng |
| TAT | Phản hồi + xử lý |
| Feedback | Giờ làm việc từ **giờ gọi vào** đến **giờ nhận ticket** |
| Đạt | Đạt phản hồi **và** đạt Feedback (mặc định ≤ 30 phút) **và** đạt giải quyết (TAT); `NULL` khi ticket chưa có mức SLA (đặc tả D56) |
| Thời gian còn lại | Giờ cam kết − thực tế (tính khi hiển thị trên danh sách); ticket chưa có mức SLA hiện "Chưa có mức SLA" thay hạn và thời gian còn lại (đặc tả D56) |

Các điểm thiết kế cần chú ý:
- **Phản hồi tính từ giờ hẹn với ngân hàng (`slm_appointment_time`)**, không từ giờ gọi vào; giờ hẹn do kỹ thuật viên nhập (căn cứ: CC-15). Hệ thống phải **ghi nhật ký mọi lần đổi giờ hẹn** và phân quyền rõ ai được sửa.
- Giờ xử lý và TAT cam kết **lớn hơn khi ticket có thay linh kiện** (ví dụ `4/4/8` giờ không thay; `4/14/18` giờ có thay cho cùng một mức), nên bộ tính SLA phải đọc trạng thái dùng linh kiện của ticket.
- Xây dựng bộ tính SLA thành **một hàm riêng có thể kiểm thử độc lập**, đọc lịch làm việc được chọn theo D50 cùng ngày lễ của chính lịch đó (đặc tả D55, không cộng ngày nghỉ của lịch khác), lưu cả kết quả lẫn phiên bản quy tắc để có thể tính lại hàng loạt.
- **Feedback:** dùng ngưỡng mặc định **30 phút** làm tham số cấu hình và quy định rõ cách xử lý trường hợp ngoại lệ trên 30 phút **[Cần xác nhận]** (căn cứ: CC-15).
- **Tạm dừng:** lưu tổng số phút tạm dừng theo lịch làm việc nhưng mặc định **không trừ** khỏi giờ xử lý; để cấu hình theo khách hàng (`subtract_pause`) khi hợp đồng cho phép trừ. Khi bật `subtract_pause = true`, **chỉ trừ phần thời gian tạm dừng giao nhau với khoảng `[start_time, completion_time]`** và chặn dưới kết quả tại **`0`**. Thời gian chờ trước khi KTV đến được xử lý bằng **giờ hẹn SLM** (đặc tả D22; căn cứ: CC-11, CC-15, CC-21).
- Quy tắc làm tròn ở các trường hợp biên, ngoại lệ Feedback trên 30 phút và ca rơi vào ngày lễ của lịch được chọn sẽ được đo đối chiếu trên ticket thật trong giai đoạn chạy thử để chốt phiên bản quy tắc; cách chọn lịch và dùng trọn lịch được chọn đã chốt ở D50, D55 (căn cứ: CC-15).
- Công thức tổng hợp báo cáo Service Report gửi ngân hàng (SAR, Annual Call/ATM, CTR) từ các chỉ tiêu trên lấy theo mục 5.9 của [đặc tả hệ thống](../dac-ta-he-thong-vpm.md) (căn cứ: CC-15).

---

## 9. Xử lý theo vòng đời INC, chống trùng và cảnh báo lặp

Trong vận hành thực tế, cùng một mã `INC` có thể xuất hiện ở nhiều thư theo vòng đời sự cố (`Assigned`, `In Progress`, `Arrived`, `Pending Arrival`, `Close`) hoặc thư gửi lại, nên không thể bỏ qua mọi thư trùng mã `INC` như một bản trùng đơn thuần (căn cứ: CC-03, CC-06). Theo quyết định **D11**, các bước TMS **không bao giờ tự đổi trạng thái hay các mốc thời gian xử lý của ticket** (`arrive_time`, `start_time`, `completion_time`… chỉ do người dùng hệ thống VPM cập nhật); riêng trạng thái `ARRIVED` của ticket không đồng nghĩa với `Step = Arrived` của TMS.

| Tình huống | Xử lý | Căn cứ |
|---|---|---|
| Cùng thư được đọc nhiều lần (watch và quét dự phòng) | Bỏ qua theo **Gmail message id** (khóa duy nhất) | Thiết kế |
| Cùng thư được chuyển tiếp hoặc gửi lại cùng `Message-ID` | Bỏ qua theo **`Message-ID`** của thư gốc (khóa phụ `rfc_message_id`), chỉ khi thư trước cùng khách hàng, đạt DMARC và đã lưu `.eml` (§12.3). Cột này không đặt duy nhất trong CSDL, để thư giả dùng lại `Message-ID` không chặn được thư thật | CC-19 |
| Thư `Assigned` (hoặc `In Progress`) với **mã INC mới**, dòng đầu `Problem` khớp **danh sách loại lỗi cần duyệt D10 (`customer_config.d10_review_rules`)** | **Không tự tạo ticket.** Đưa vào hàng đợi xử lý tay với lý do **`LOAI_LOI_CAN_DUYET`** (ở chế độ `HO_TRO`, `TU_DONG`; ở `CHAY_THU` chỉ ghi nhánh dự kiến); điều phối viên chọn tạo ticket hoặc bỏ qua. Cấu hình duy nhất tại `customer_config` theo khách hàng dạng `{ "match": "prefix" \| "contains", "pattern": "..." }` không phân biệt hoa thường (khởi tạo: `prefix` `"Laser Printer"` và `contains` `"Open slow transaction"`; có thể điều chỉnh sau không sửa mã) | Quyết định **D10**; CC-06, CC-08, CC-20 |
| Thư `Assigned` (hoặc `In Progress`) với **mã INC mới** (không thuộc D10) | Tạo ticket mới theo quy trình chuẩn | CC-06, CC-08 |
| Thư cùng **mã INC đã có ticket**, `Step` là `Assigned` hoặc `In Progress` (**TMS gửi lại / tái diễn**) | **Không tạo ticket mới.** Ticket đã khóa thì chỉ gắn thư và báo điều phối viên; ticket đang mở thì cập nhật hoặc bỏ trùng theo §9.1. Mọi trường hợp đều trả lời ngân hàng (§15, đặc tả D65) | Quyết định **D8, D65**; CC-03, CC-06, CC-20 |
| Thư `Arrived` với **mã INC đã có ticket** | Đi thẳng bước tra ticket theo `(customer_id, reference_no)` (không qua khớp thiết bị ⑤⑥). Gắn thư vào ticket (`DA_CAP_NHAT_TICKET`), ghi `ticket.tms_arrived_at = email_message.received_at` của thư `Arrived` đầu tiên, cập nhật `tms_step_raw`, hiển thị nhãn **"TMS báo Arrived lúc …"** trên ticket; **không gửi thông báo**; **không đổi trạng thái và không đổi `arrive_time`** của ticket (quyết định **D11**) | Quyết định **D11**; CC-06, CC-20 |
| Thư `Pending Arrival` với **mã INC đã có ticket** | Đi thẳng bước tra ticket theo `(customer_id, reference_no)`. Gắn thư vào ticket (`DA_CAP_NHAT_TICKET`), ghi `ticket.tms_pending_arrival_at = email_message.received_at` (lần đầu), cập nhật `tms_step_raw`, hiển thị nhãn **"Ngân hàng nhắc KTV chưa đến lúc …"**; **thông báo điều phối viên** (và KTV phụ trách nếu đã giao) *"Ngân hàng nhắc KTV chưa đến"* **trừ khi** ticket đã ở `ARRIVED` hoặc trạng thái sau đó (khi đó chỉ ghi nhật ký); **không đổi trạng thái ticket** (quyết định **D11**; độc lập với cảnh báo sớm nội bộ ở mốc 3 giờ của hệ thống VPM theo quyết định **D17** của đặc tả) | Quyết định **D11, D17**; CC-06, CC-20 |
| Thư `Close` với **mã INC đã có ticket** | Đi thẳng bước tra ticket theo `(customer_id, reference_no)`. **Không đổi trạng thái ticket, không tự đóng** (quyết định **D8, D11, D13**). Ghi `tms_closed_at = email_message.received_at` (`internalDate` Gmail của thư `Close` đầu tiên; thư `Close` sau của cùng mã chỉ ghi log), cập nhật `tms_step_raw`, gắn thư vào ticket (`DA_CAP_NHAT_TICKET`); hiện nhãn **"TMS đã đóng lúc …"** trên ticket (nếu chưa có thư giao gửi lại mới hơn). Nhắc xác nhận theo tình huống ticket lúc nhận `Close` (quyết định **D13** của đặc tả): **(1) Đã giao KTV, chưa `ARRIVED`** → thông báo **KTV phụ trách** kèm nút *"Gọi chi nhánh"* và yêu cầu ghi kết quả gọi (`MAY_DA_HOAT_DONG`, `VAN_LOI`, `KHONG_LIEN_LAC_DUOC` kèm ghi chú vào `close_call_result`, `close_call_at`, `close_call_by`); **(2) Chưa giao KTV (`NEW`)** → thông báo **Trưởng nhóm (`TEAM_LEAD`)** của trạm (nếu trạm chưa chia nhóm → `COORD`); **(3) Từ `ARRIVED` trở đi** → **không nhắc**, chỉ hiện nhãn *"TMS đã đóng lúc …"*. Không tự hủy chuyến hay đóng ticket (chờ TPBank trả lời ở đặc tả mục 16.2 dòng 14) | Quyết định **D8, D11, D13**; CC-06, CC-07, CC-20 |
| Thư `Arrived`, `Pending Arrival` hoặc `Close` nhưng **chưa có ticket** theo `(customer_id, reference_no)` | **Không tạo ticket**, không vào hàng đợi xử lý tay: trạng thái thư **`TMS_KHONG_KHOP`**, hiện trong danh sách **"Thư TMS không khớp ticket"** để điều phối viên xem (loại `TMS_KHONG_KHOP` khỏi cảnh báo lặp 24 giờ). Nếu thư giao (`Assigned`/`In Progress`) cùng mã INC đến sau (lệch thứ tự) → tạo ticket như thường, gắn sẵn các mốc tương ứng đã có (`tms_closed_at` / `tms_arrived_at` / `tms_pending_arrival_at`), đồng thời gán `ticket_id` và chuyển các thư `TMS_KHONG_KHOP` trước đó của mã INC này sang `DA_CAP_NHAT_TICKET` (nếu `header_date` của thư giao mới hơn thư `Close` thì hiện nhãn **"TMS gửi lại sau khi đóng"**) | Quyết định **D8, D11**; CC-03, CC-06, CC-07, CC-20 |
| **Ghép muộn:** thư `Close`, `Arrived`, `Pending Arrival` đến trước thư giao, hoặc đến sau trong lúc thư giao đầu còn chờ ở `CHO_XAC_NHAN`/`HANG_DOI_TAY` | Gom hết thư của mã INC khi tạo ticket, rồi nhắc tối đa một lần theo §9.2 | Quyết định **D57**, **D8, D11, D13**; CC-06, CC-07 |
| Ô `Step` là `Opening` hoặc giá trị khác ngoài 5 bước chuẩn | Đưa vào hàng đợi xử lý tay với lý do **`BUOC_TMS_LA`** (cả khi đã có hoặc chưa có ticket cùng mã INC) | CC-06 |
| **Mã sự cố mới** nhưng cùng máy đang có ticket mở | Mặc định **tạo ticket mới** (để SLA tính đúng từng sự cố) và **gắn cờ "máy đang có ticket mở"** (`MAY_DANG_CO_TICKET_MO`) + liên kết hai ticket cho điều phối viên | Quyết định **D6**; CC-12 |
| **Cảnh báo lặp của cùng máy** (cùng thiết bị trong cửa sổ 24 giờ, mã sự cố khác nhau, bất kể cùng hay khác lỗi) | Kiểm tra cùng **thiết bị** có ticket mang mã sự cố `INC` khác trong cửa sổ thời gian cấu hình được (mặc định **24 giờ**, tham số cấu hình, quyết định D20 của đặc tả; **mốc so sánh là `fault_start_time`**, dự phòng `call_in_time` khi ticket tạo tay không có `fault_start_time`; loại trừ thư `TMS_KHONG_KHOP`), **bất kể cùng hay khác dòng đầu `Problem`** → **gắn cờ nghi trùng** (`CANH_BAO_LAP`) và để điều phối viên quyết định, không tự hủy. Việc trùng dòng đầu `Problem` chỉ là thông tin phụ hiển thị (tương ứng `repeat_24h_same_problem` trong `docs/test-emails/expected.json`); theo dõi máy hay hỏng dài hạn dùng báo cáo D16 | Quyết định **D6, D20**; CC-12, CC-21 |

Khóa duy nhất trong CSDL: `(customer_id, reference_no)` trên bảng ticket; `gmail_message_id` trên bảng thư. Hai khách khác nhau có thể trùng mã sự cố và có hai ticket riêng; cùng khách, cùng mã, khác `Message-ID` thì đi qua các dòng D8 ở trên (quyết định D57).

### 9.1 Thư giao gửi lại cùng mã INC (D8)

**Bước 1 – Ticket đã khóa** (`APPROVAL`, `SUCCESS`, `DISCARD`): không sửa dữ liệu ticket. Gắn thư (`DA_CAP_NHAT_TICKET`), hiện nhãn **"TMS gửi lại sau khi đóng"**, báo điều phối viên tự quyết (tạo ticket mới tay nếu cần). Không tạo thư chờ. Dừng.

**Bước 2 – Ticket đang mở** (kể cả `REJECTED`): so `Problem` và `Tower` của thư mới với **thư giao TMS gần nhất** cùng mã INC, lấy từ `email_message.parsed`; tính cả thư đang chờ, đã giữ hoặc đã tự đóng. Bước này **chỉ để phát hiện gửi lại**; trường nào được ghi vào ticket thì xét ở bước 4. Không so với `ticket.fault_description` vì chuỗi này đã nối thêm, sẽ nối lặp khi lần gửi lại thứ ba giống lần hai.

- **Không đổi cả hai và thư không sau thư `Close`** → chỉ ghi log, gắn vào ticket, thư là `TRUNG`. Dừng.
- **Có đổi, hoặc `header_date` của thư giao sau thư `Close`** → sang bước 3.

**Bước 3 – Gắn thư và nhãn** (áp cho mọi dòng của bước 4):
- Gắn thư vào ticket, thư là `DA_CAP_NHAT_TICKET`, cập nhật `tms_step_raw`, hiện dấu **"TMS gửi lại / lỗi tái diễn"**.
- Ticket đã có `tms_closed_at` và thư giao có `header_date` mới hơn thư `Close`: đổi nhãn thành **"TMS gửi lại sau khi đóng"**, giữ `tms_closed_at` lần đầu, đặt `tms_close_ignored = true` (không nhắc `Close` nữa, bỏ khỏi danh sách chưa gọi; nhắc đã phát trước đó giữ nguyên).

**Bước 4 – Áp nội dung mới vào ticket.** `Problem`, `Tower` "đổi" ở bước này luôn là khác **mốc đã áp dụng** (định nghĩa dưới bảng), kể cả khi ticket chưa có chữ ký; không dùng kết quả so ở bước 2. Khi thư gửi lại không làm đổi dữ liệu trên ticket, việc tăng `tms_resend_count`, hiện nhãn và báo người phụ trách còn chờ chốt (§17 R7).

| Bản nội dung hiện tại | Xử lý |
|---|---|
| Không có chữ ký còn hiệu lực | Tự cập nhật ticket theo cách dưới đây, tăng `tms_resend_count`, báo kỹ thuật viên phụ trách (và điều phối viên nếu chưa giao). Nếu còn thư chờ cũ (chữ ký đã mất sau khi thư đó đến) thì thư chờ cũ tự đóng vì đã bị thay |
| Có chữ ký còn hiệu lực, thư mới **không khác mốc đã áp dụng** | Thư tự đóng "không đổi", thư chờ trước đó cũng đóng. Không báo `COORD` quyết, không tạo bản mới, giữ mọi chữ ký. Riêng thư đi tiếp vì sau thư `Close` thì vẫn báo kỹ thuật viên phụ trách (và điều phối viên nếu chưa giao) như dòng đầu |
| Có chữ ký còn hiệu lực, thư mới **khác mốc đã áp dụng** | **Không tự ghi đè.** Báo `COORD`, đặt thư làm **thư chờ** (`ticket.tms_resend_pending_email_id`). Đang có thư chờ thì thư mới nhất thay thư cũ, không áp dụng dồn |

*Cách cập nhật:*
- `Problem` đổi: nối `\n--- [TMS gửi lại lúc YYYY-MM-DD HH:mm] ---\n<nội dung Problem mới>` vào `ticket.fault_description`, giữ nguyên `fault_description_original`.
- `Tower` đổi: cập nhật `tower`, `tower_note`. Thư gửi lại có ô `Tower` trống hoặc `tower_inferred = true` thì **không** ghi đè `tower` đã xác định rõ (`tower_inferred = false`).

*Mốc đã áp dụng* (đặc tả D8) là giá trị nguồn TMS gần nhất đã thực sự ghi vào ticket, xét riêng từng trường, lấy lần ghi sau cùng: từ thư tạo ticket, từ thư đã tự cập nhật khi chưa ký, hoặc từ thư đã Áp dụng. Không tính thư đang chờ, đã bị thay, đã Giữ, đã tự đóng, và giá trị `Tower` trống hoặc suy luận đã bị bỏ qua. `Tower` trống hoặc suy luận không tính là khác khi ticket đã có `tower` xác định rõ.

**Quyết thư chờ:**
- Thư chờ hết hiệu lực vì bất kỳ lý do nào (Áp dụng, Giữ, tự đóng "không đổi", tự đóng vì bị thay khi đã mất chữ ký, đóng "không áp dụng") thì đưa `ticket.tms_resend_pending_email_id` về `NULL`; bị thư chờ mới hơn thay thì trỏ sang thư mới.
- Người quyết: `COORD` hoặc `ADMIN` đúng phạm vi trạm, gửi kèm `email_id` của thư chờ hiện tại. Thư cũ hoặc đã đóng bị từ chối.
- **Áp dụng:** cập nhật theo đủ nội dung thư chờ so với mốc đã áp dụng, rồi xét chữ ký tại lúc quyết. Còn chữ ký hiệu lực thì tạo đúng một bản mới theo D7 (vô hiệu chữ ký bản cũ, KTV ký lại); không còn (ví dụ sau `REJECTED → ASSIGN`) thì cập nhật như bình thường.
- **Giữ:** giữ bản hiện tại, thư vẫn lưu để tra.
- Còn thư chờ thì ticket không gửi duyệt được. Chỉ quyết được trước `APPROVAL`; ticket sang `SUCCESS`/`DISCARD` thì thư chờ tự đóng "không áp dụng".

### 9.2 Ghép thư muộn khi tạo ticket (D57)

- **Phạm vi gom:** thư đến trước thư giao (`TMS_KHONG_KHOP`) và thư gắn chờ đến sau thư giao đầu trong lúc thư đó ở `CHO_XAC_NHAN`/`HANG_DOI_TAY`.
- **Mốc:** `tms_closed_at` giữ thư `Close` nhận đầu tiên; thư `Close` sau của cùng mã chỉ ghi log.
- **Nhắc sau khi gom hết,** tối đa **một lần cho mỗi ticket, mỗi lần gom**, không tách theo loại thư hay `Message-ID`, nội dung theo trạng thái hiện tại của ticket.

| Loại thư | Đủ tư cách nhắc khi | Người nhận |
|---|---|---|
| `Close` | Ticket chưa `ARRIVED` **và** không có thư giao nào có `header_date` mới hơn thư `Close` | Theo D13 (dòng `Close` ở bảng trên) |
| `Pending Arrival` | Ticket chưa `ARRIVED` | Theo D11 (dòng `Pending Arrival` ở bảng trên) |
| `Arrived` | Không bao giờ | – |

- `Close` bị loại vì có thư giao mới hơn: đặt `tms_close_ignored = true`, chỉ hiện nhãn, không nhắc, không vào danh sách chưa gọi.
- Cả hai loại cùng đủ tư cách: **gộp một lần nhắc**, người nhận là hợp người nhận của hai loại.
- **Chống nhắc lặp:** mỗi lần nhắc ghi `notification_log` kèm `source_email_ids` (các `email_message.id` thư nguồn). Thư đã nằm trong một lần nhắc thì không nhắc lại, nên chạy lại cùng lô không phát thêm nhắc.

---

## 10. Chế độ vận hành và chạy thử

| Chế độ | Hành vi | Dùng khi |
|---|---|---|
| `OFF` | Chỉ thu nhận và lưu thư | Bảo trì |
| `CHAY_THU` | Thu nhận, phân tích, khớp thiết bị, ghi **kết quả dự kiến**; **không tạo ticket** | Giai đoạn chạy thử, đối chiếu trước khi vận hành thật |
| `HO_TRO` | Ghi **đề xuất ticket** để điều phối viên xác nhận một chạm; chỉ khi xác nhận mới tạo ticket thật | Một thời gian ngắn sau chạy thử, để kiểm hệ thống đọc đúng thư, không phải để duyệt nội dung lỗi (đặc tả D63). Từ GĐ3 |
| `TU_DONG` | Tạo ticket thật; thư lỗi vào hàng đợi tay | Vận hành chính thức. Từ GĐ3 |

Chế độ đặt **theo từng mẫu** (theo khách hàng), không phải cho toàn hệ thống. Ở GĐ2, API chỉ nhận `OFF` và `CHAY_THU`; hai chế độ còn lại trả 422 `EMAIL_MODE_NOT_AVAILABLE`.

**Trạng thái cuối của thư theo chế độ** (cột `state` của `email_message`):

| Chế độ | Trạng thái cuối khi phân tích thành công | Ghi chú |
|---|---|---|
| `OFF` | `MOI` | Kiểm tra ngay sau bước chọn mẫu theo header (bước ④a, trước khi phân tích thân thư); thư chỉ được lưu, khi bật lại chế độ khác sẽ chạy xử lý lại theo khoảng thời gian |
| `CHAY_THU` | `DA_PHAN_TICH` | Kết quả dự kiến (kể cả nhánh vòng đời INC dự kiến, đối chiếu trên các thư đã phân tích mà không ghi bảng `ticket`) nằm trong `parsed`; dùng cho đối chiếu |
| `HO_TRO` | `CHO_XAC_NHAN` → `DA_TAO_TICKET` khi điều phối viên xác nhận, hoặc `BO_QUA` khi từ chối (bắt buộc ghi lý do) | **Không có ticket nháp trong bảng `ticket`**: đề xuất nằm trong `parsed` của thư, chưa sinh mã ticket, chưa tính SLA. Giờ gọi vào của ticket vẫn là giờ nhận thư, không phải giờ xác nhận |
| `TU_DONG` | `DA_TAO_TICKET` | — |

**Trạng thái của các thư khác theo chế độ:**

| Thư | `TU_DONG` và `HO_TRO` | `CHAY_THU` | `OFF` |
|---|---|---|---|
| Bị loại ở bước lọc nguồn (bước ③, chạy trước khi kiểm chế độ) | `BO_QUA`; không đạt DMARC: `HANG_DOI_TAY` | như bên trái | `BO_QUA`; không đạt DMARC: `MOI`, xử lý lại khi bật chế độ khác (đặc tả D62) |
| Bỏ trùng thật | `TRUNG` | `DA_PHAN_TICH`, ghi nhánh dự kiến | `MOI` |
| Gửi lại có thay đổi; `Arrived`/`Pending Arrival`/`Close` đã gắn ticket | `DA_CAP_NHAT_TICKET` | `DA_PHAN_TICH`, ghi nhánh dự kiến | `MOI` |
| `Arrived`/`Pending Arrival`/`Close` không có ticket | `TMS_KHONG_KHOP` | `DA_PHAN_TICH`, ghi nhánh dự kiến | `MOI` |
| Loại lỗi cần duyệt (D10) | `HANG_DOI_TAY`, `LOAI_LOI_CAN_DUYET` | `DA_PHAN_TICH`, ghi nhánh dự kiến | `MOI` |
| Không xử lý được sau bước lọc nguồn | `HANG_DOI_TAY` hoặc `LOI` | `HANG_DOI_TAY` hoặc `LOI` | `MOI` vì chưa phân tích; lỗi hệ thống lúc thu nhận, lưu thư: `LOI` |

Ở `HO_TRO`, chỉ thư giao mã INC mới chờ xác nhận. Thư khác nhận trạng thái ở bảng này ngay, trừ thư gắn chờ theo thư giao đầu (§10.1): chỉ nhận trạng thái khi thư đầu được tạo ticket hoặc bị từ chối.

**Thứ tự chạy thử và chuyển đổi (đặc tả D28):** vì máy **CRS do VPM phân phối** không có trên iService (không có nguy cơ tạo trùng ticket với iService), **chạy thử và bật `TU_DONG` cho nhóm máy CRS trước** (đối chiếu bằng kiểm tra tay của điều phối viên; căn cứ: CC-01, CC-03), rồi mới chuyển **VTM và CDM (máy GRG)** theo từng trạm, **Đà Nẵng đầu tiên** (xem đặc tả D28 và mục 12.2; căn cứ: CC-01).

*Còn thiếu:* chế độ đặt theo mẫu, mà ba dòng máy dùng chung mẫu `tpbank-tms`, nên chưa có cách bật `TU_DONG` riêng cho CRS hay cho từng trạm. Cần chốt trước GĐ3 (§17). Khi chọn theo dòng máy thì dòng máy lấy theo D46; mã model còn trống `parent_code` phải được bổ sung trước khi bật.

**Đối chiếu khi chạy thử (cho VTM/CDM, quyết định D39):** trong thời gian chạy song song, **không** đọc thư thông báo của iService (luật lọc bỏ thư từ `VN.iService@grgbanking.com` ngay từ header ở §5 giữ nguyên). Việc đối chiếu (tùy chọn, khi tài khoản VPM trên iService xuất được tệp; nếu không, điều phối viên kiểm tra tay như nhóm CRS) thực hiện bằng cách **nhập tệp Excel/CSV danh sách ticket xuất từ iService** lên màn hình `EM-03` (`POST /emails/compare`). Hệ thống ghép kết quả chạy thử (`DA_PHAN_TICH`) với các dòng trong tệp theo khóa **(Terminal No., Start Date)**, rồi so từng trường có trong tệp: thiết bị, khách hàng, trạm, mức lỗi, loại dịch vụ, người liên hệ (và `tower` chỉ so khi tệp xuất có cột này; bỏ qua `tower` nếu tệp không có). Báo cáo hằng ngày gồm tỷ lệ đúng từng trường, số thư không khớp mẫu, số dòng/thư chỉ một bên có.

**Điều kiện chuyển sang `TU_DONG`** *(tạm theo mặc định cấu hình được, xem đặc tả 16.1 dòng 30)*:
- **Khớp 100%** các trường trên toàn bộ **70 thư mẫu đã ẩn danh** tại [`docs/test-emails/expected.json`](../test-emails/expected.json) (căn cứ: CC-03).
- Chạy thử tối thiểu 2 tuần (nhóm VTM/CDM đối chiếu qua nhập tệp Excel/CSV xuất từ iService theo D39; nhóm CRS đối chiếu bằng kiểm tra tay của điều phối viên; căn cứ: CC-01, CC-19).
- Tỷ lệ đúng ≥ 97% cho các trường bắt buộc.
- 0 trùng mã sự cố, 100% thư có trạng thái cuối.

### 10.1 Thư đến khi thư giao đầu còn chờ (`HO_TRO`, `TU_DONG`)

Ở `CHAY_THU` không có gì để gắn, nhưng thư cùng mã INC đến sau thư đáng lẽ nằm chờ (ví dụ thư D10) phải ghi nhánh dự kiến "gắn chờ", giống lúc chạy thật (chủ dự án chốt 25/12/2026).

Thư ở `CHO_XAC_NHAN` hiện trong hàng đợi (§11) ở nhóm riêng "chờ xác nhận".

- **Gắn chờ:** thư giao đầu đang ở `CHO_XAC_NHAN` hoặc `HANG_DOI_TAY` (ví dụ `LOAI_LOI_CAN_DUYET`, `KHONG_TIM_THAY_THIET_BI`) thì mọi thư cùng `(customer_id, reference_no)` đến sau thuộc 5 bước chuẩn (`Assigned`/`In Progress` gửi lại, `Arrived`, `Pending Arrival`, `Close`) được gắn liên kết chờ theo thư đó và hiện cùng nhóm. Không tạo bản ghi chờ thứ hai, tránh đụng khóa duy nhất khi duyệt.
- **Bấm Tạo ticket** (GĐ3, `POST /emails/{id}/create-ticket`, dùng cho cả hai trạng thái): tự gom mọi thư liên quan, gồm thư `TMS_KHONG_KHOP` đến trước và thư gắn chờ đến sau, rồi áp đúng quy tắc vòng đời INC:
  - gửi lại không đổi → `TRUNG`;
  - gửi lại có đổi → `DA_CAP_NHAT_TICKET`, cập nhật `Problem`/`Tower`;
  - bước TMS → `DA_CAP_NHAT_TICKET`, ghi `tms_arrived_at`/`tms_pending_arrival_at`/`tms_closed_at`;
  - nhắc sau khi gom theo §9.2.
- **Từ chối thư đầu** (`BO_QUA`): các thư `Arrived`/`Pending Arrival`/`Close` đi kèm chuyển `TMS_KHONG_KHOP` (đặc tả FR-M5-10).

### 10.2 Kiểm tay kết quả đọc thư

Điều phối viên đánh dấu đúng hoặc sai từng trường máy đọc được, hệ thống tính tỷ lệ. Chấm **bản máy đọc**, không chấm bản sửa tay; không đổi gì ở `email_message`.

| Điểm | Quy tắc |
|---|---|
| Thư cần kiểm | Thư giao (`Assigned`, `In Progress`) ở `DA_PHAN_TICH`, máy khớp thuộc dòng đang chọn (CRS, VTM hoặc CDM), trong phạm vi người xem |
| Trường | Mã sự cố, máy, giờ lỗi, mô tả lỗi, tháp (bắt buộc đạt); liên hệ, nhánh xử lý (chỉ tham khảo) |
| Đạt | **Từng** trường bắt buộc đúng từ 97% trở lên, tính trên thư đã kiểm. Số hiển thị làm tròn xuống một chữ số thập phân |
| Thư không vào tỷ lệ | Hiện số thư chưa kiểm, số thư giao chưa khớp được máy và số thư có máy chưa gán dòng cạnh tỷ lệ, để không báo đạt khi còn sót |
| Máy đã đổi trạm | Phải thấy được cả trạm hiện tại lẫn trạm lúc khớp thì mới thấy và kiểm được thư, vì liên hệ lấy theo trạm lúc khớp |

**Dấu vân tay** là SHA-256 của các giá trị máy đọc được (máy chỉ góp mã máy, không góp tên hay trạm). Chạy lại thư ra kết quả khác thì bản kiểm cũ thành `STALE`, không tính vào tỷ lệ, phải kiểm lại; ra kết quả y hệt thì giữ nguyên. Thư đã kiểm mà chạy lại thành không khớp máy thì không còn ở các thẻ kiểm nhưng vẫn đếm vào số thư giao chưa khớp máy (theo phạm vi người xem); chạy lại thành máy chưa gán dòng hoặc trạng thái khác thì không hiện và không đếm ở đâu. Người dùng gửi lại dấu vân tay khi lưu, nên không thể chấm nhầm một bản vừa đổi (`409 EMAIL_READING_CHANGED`).

Trạng thái kiểm tính lúc đọc, nên mỗi lần xem tối đa 5.000 thư cần kiểm trong khoảng ngày; nhiều hơn thì trả `422 EMAIL_REVIEW_RANGE_TOO_LARGE`.

> Danh sách trường bắt buộc, cách tính "từng trường", kiểm mọi thư, việc dùng cho VTM, CDM và cách đếm thư đã kiểm chạy lại không khớp máy đã được chủ dự án chốt ngày 29/12/2026 (câu Q1, Q2, Q3, Q5, Q10 của kế hoạch đợt 2.3).

---

## 11. Hàng đợi xử lý tay

**Danh mục mã `reason` theo trạng thái** (mã cố định, tách riêng hai nhóm):
- **Lý do bỏ qua (`state = BO_QUA`):** `RE_FW` (thư trả lời/chuyển tiếp), `NGUOI_GUI_LA` (người gửi ngoài danh sách cho phép, gồm thư iService; tương ứng `NON_TMS_SENDER` trong `expected.json`), `VONG_LAP` (địa chỉ gửi của hệ thống VPM, header `Auto-Submitted`/`X-Autoreply` hoặc tiêu đề `In Progress T\d{12}`/`Đang xử lý T\d{12}`), `TU_CHOI_THU_CONG` (điều phối viên bỏ qua từ hàng đợi / `CHO_XAC_NHAN`).
- **Lý do đưa vào hàng đợi tay (`state = HANG_DOI_TAY`):** `KHONG_KHOP_MAU` (kể cả thư cảnh báo thiết bị có `KPSC` nhưng không có bảng 9 cột), `THIEU_TRUONG_BAT_BUOC` (tối thiểu: thiếu mã sự cố ở mọi bước, hoặc thiếu mã máy ở thư giao `Assigned`/`In Progress`; danh sách đầy đủ chốt ở GĐ2), `BUOC_TMS_LA` (ô `Step` ngoài `Assigned`/`In Progress`/`Arrived`/`Pending Arrival`/`Close`), `LOAI_LOI_CAN_DUYET` (dòng đầu `Problem` khớp `customer_config.d10_review_rules`, khởi tạo `prefix` `"Laser Printer"` và `contains` `"Open slow transaction"` — quyết định D10), `KHONG_TIM_THAY_THIET_BI`, `NHIEU_THIET_BI`, `KHAC_KHACH_HANG` (đặc tả D60), `XAC_THUC_THAT_BAI` (khi bật chặn, `dmarc` khác `pass`), `LOI_HE_THONG` (hết số lần thử, hoặc không đọc được header của thư).

Nghi trùng **không** đưa thư vào hàng đợi: ticket vẫn được tạo và chỉ gắn cờ nghi trùng để điều phối viên quyết định (mục 9; quyết định D6 của đặc tả).

**Màn hình**
- Danh sách: thời gian chờ, lý do, tiêu đề, mã sự cố, mã máy, bước, máy hiệu lực. Hai nhóm: chờ xử lý và đã sửa tay; thư đã sửa vẫn ở `HANG_DOI_TAY` nhưng không tính vào số chờ.
- Chi tiết: thư gốc dạng khối chữ và bảng do máy chủ tách, không đưa HTML của thư vào trang; bảng không nhận ra (gồm bảng hộc tiền) chỉ báo "đã ẩn". Các trường gợi ý có thể sửa, chọn thiết bị bằng cách tìm trong máy cùng khách hàng và thuộc phạm vi trạm của người sửa.
- Thao tác GĐ2, theo `allowed_actions` máy chủ trả về:

| Thao tác | Khi nào được | API |
|---|---|---|
| **Sửa gợi ý** | Thư ở `HANG_DOI_TAY`, có khách hàng | `PUT /emails/{id}/manual` |
| **Bỏ qua** (bắt buộc ghi chú, không hoàn tác) | Thư ở `HANG_DOI_TAY`, kể cả chưa rõ khách hàng (chủ dự án đồng ý 28/12/2026) | `POST /emails/{id}/ignore` |
| **Chạy lại phân tích** (sau khi sửa mẫu hoặc danh mục thiết bị) | Thư ở `MOI`, `DA_PHAN_TICH`, `HANG_DOI_TAY`, có tệp gốc và khách hàng, mẫu không `OFF` | `POST /emails/{id}/reprocess` |

- Từ GĐ3 thêm **Tạo ticket** và **Gắn vào ticket có sẵn**.
- Ba API trên trả `{ email }`; `email` là `null` khi đã ghi xong nhưng thư vừa rời phạm vi người gọi.
- Mọi thao tác ghi nhật ký người làm và thời điểm.

**Cảnh báo:** thư chờ trong hàng đợi quá 15 phút trong giờ làm việc, hoặc hàng đợi vượt 10 thư → báo điều phối viên *(tạm theo mặc định cấu hình được, xem đặc tả 16.1 dòng 29)*. Đợt 2.2 mới hiện cảnh báo vượt 10 thư, ngưỡng là hằng số; cảnh báo 15 phút và phần cấu hình ở đợt 2.3.

---

## 12. Mô hình dữ liệu

Tên bảng và cột theo mục 6 của [đặc tả hệ thống](../dac-ta-he-thong-vpm.md); khi khác nhau, đặc tả là chuẩn.

**`email_message`** — mỗi thư một bản ghi
`id, gmail_message_id (duy nhất), rfc_message_id, gmail_thread_id, sender, recipients, subject, received_at (internalDate), header_date, auth_result (SPF/DKIM/DMARC), eml_path, has_attachment, state (MOI | BO_QUA | DA_PHAN_TICH | CHO_XAC_NHAN | HANG_DOI_TAY | TRUNG | DA_CAP_NHAT_TICKET | TMS_KHONG_KHOP | DA_TAO_TICKET | LOI), reason, template_id, template_version, parsed (JSON), ticket_id (GĐ3), retry_count, last_error, created_at, processed_at`; cột kỹ thuật của GĐ2 ở §12.1

**`email_template`** — mẫu phân tích
`id, customer_id, version, mode (CHAY_THU | HO_TRO | TU_DONG | OFF), condition (JSON), fields (JSON), defaults (JSON), updated_by, updated_at`; thêm `code`, `name`, `options` ở §12.1

**Bổ sung cho bảng `ticket`**
`source` (`EMAIL` với ticket từ thư), `email_message_id`, `reference_no` (mã sự cố, duy nhất theo khách hàng), `fault_start_time` (ô `Start Date` trong thư gốc), `call_in_time`, `tower` (`LEFT` | `RIGHT`), `tower_note` (phần ghi chú dư từ ô `Tower`), `tower_inferred` (bool, `true` khi suy luận từ `tower_v1`), `tms_step_raw` (nguyên văn ô `Step` mới nhất từ TMS), `tms_arrived_at` (`email_message.received_at` — `internalDate` Gmail của thư `Arrived` đầu tiên từ TMS), `tms_pending_arrival_at` (`email_message.received_at` của thư `Pending Arrival` đầu tiên từ TMS), `tms_closed_at` (`email_message.received_at` của thư `Close` đầu tiên từ TMS, giống quy ước `call_in_time`), `tms_resend_count` (số lần TMS gửi lại cùng mã INC có thay đổi), `tms_resend_pending_email_id` (thư chờ quyết, §9.1), `tms_close_ignored` (bool, §9.1, §9.2), `fault_description_original` (bản lúc tạo, chỉ đọc), `template_id`, `template_version`, bản sao cam kết SLA `sla_level_id`, `commit_response_hours`, `commit_handling_hours`, `commit_tat_hours` (D49; trống khi máy chưa có mức SLA, D56), `dup_flags` (tập hợp, có thể chứa `MAY_DANG_CO_TICKET_MO`, `CANH_BAO_LAP`; rỗng nếu không nghi trùng), `related_ticket_id`.

Một ticket có thể gắn nhiều thư: thư đã tạo ticket (`ticket.email_message_id`) và các thư theo vòng đời INC gắn vào sau (thư gửi lại cập nhật, thư `Arrived`, `Pending Arrival`, `Close`, hoặc thư bỏ trùng thật qua `email_message.ticket_id`, tạo thành chuỗi sự kiện TMS theo ticket mà không cần thêm bảng mới).

### 12.1 Cột kỹ thuật và ràng buộc (GĐ2)

Cột kỹ thuật và chi tiết bổ sung cho đặc tả 6.6, cần cho lọc, khóa và phân quyền:

| Bảng | Cột | Dùng để |
|---|---|---|
| `email_message` | `customer_id` | Khách hàng của mẫu; trống khi thư `BO_QUA` vì không có mẫu, hoặc khi không đọc được header của thư |
| | `reference_no`, `step`, `lifecycle` | Bản sao từ `parsed` để tìm chuỗi INC và lọc theo nhánh dự kiến, gồm danh sách "Thư TMS không khớp ticket" khi `CHAY_THU` (`lifecycle = TMS_KHONG_KHOP`) |
| | `head_email_id` | Thư giao đầu của chuỗi INC; trống khi chưa có thư giao |
| | `equipment_id`, `fault_start_time` | Máy đã khớp và thời điểm lỗi, dùng cho cảnh báo lặp và phạm vi trạm |
| | `version` | Phiên bản bản ghi (đặc tả 6.2), bắt đầu từ 1. Chỉ thao tác của người mới tăng; nhận thư và phân tích lại không đổi. Không ghi vào nhật ký |
| | `manual_equipment_id` | Máy điều phối viên chọn tay; không ghi đè `equipment_id` |
| | `manual_edit` | Bản sửa tay: `{ v: 1, reference_no, fault_start_time, fault_description, tower, contact_name, contact_phone }`, trường trống là dùng bản máy đọc; không ghi đè `parsed` |
| | `manual_edited_by`, `manual_edited_at` | Người sửa và lúc sửa gần nhất |
| | `ignored_note`, `ignored_by`, `ignored_at` | Ghi chú, người và lúc bỏ qua thư (`TU_CHOI_THU_CONG`) |
| | `first_processed_at` | Lần đầu thư có kết quả, kể cả `BO_QUA` lúc nhận và `LOI_HE_THONG`; phân tích lại không đổi. `processed_at` là lần gần nhất |
| | `eml_deleted_at` | Lúc xóa tệp `.eml` vì hết hạn lưu (§14); khi đó `eml_path` trống |
| | `created_at`, `updated_at` | |
| `email_template` | `code`, `name` | Mã mẫu (`tpbank-tms`) và tên hiển thị |
| | `options` | `{ require_dmarc_pass, repeat_window_hours }` |
| | `created_at/by`, `updated_at/by` | |
| `mail_source_state` | `source` | Tên nguồn thư, khóa chính; mỗi nguồn một dòng |
| | `first_started_at` | Lần đầu quét nguồn này, không đổi về sau |
| | `last_started_at` | Ghi đầu mỗi lượt và mỗi 60 giây trong lượt dài; lâu không đổi nghĩa là tiến trình nền đã dừng |
| | `last_success_at` | Lượt gần nhất chạy hết mà không lỗi |
| | `last_error`, `last_error_at` | Mã lỗi (§4.1) và lúc lỗi; cùng có hoặc cùng trống, xóa khi có lượt thành công |
| | `failure_count` | Số lượt lỗi liên tiếp |
| `email_review` | `email_id` | Thư được kiểm, khóa chính; mỗi thư một bản kiểm mới nhất |
| | `reading_hash` | Dấu vân tay của bản máy đọc lúc kiểm (§10.2) |
| | `correct` | Đúng hay sai của đủ bảy trường |
| | `note` | Ghi chú của người kiểm, có thể trống |
| | `version`, `reviewed_by`, `reviewed_at` | Phiên bản bản kiểm, người và lúc kiểm gần nhất |
| | `created_at`, `updated_at` | |

- `ticket_id` thêm ở GĐ3 cùng bảng `ticket`, vì cần khóa ngoại.
- `gmail_message_id` giữ mã thư của nguồn. Nguồn khác Gmail thêm tiền tố: `file:<tên tệp>`; `imap:<uidvalidity>:<uid>` nếu dùng IMAP (đợt 2.3).
- **Định danh không lưu được** (quá 2.600 byte với mã của nguồn, quá 998 byte với `Message-ID`, có ký tự NUL, không phải Unicode hợp lệ, hoặc bắt đầu bằng `sha256:`) thì lưu `sha256:<mã băm>`: khác nhau vẫn khác nhau. Ngày nhận không lưu được thì lấy giờ hệ thống nhận thư.
- **Khóa tệp:** `eml/<yyyy>/<MM>/<sha256 của gmail_message_id>-<32 ký tự hex ngẫu nhiên>.bin`, năm và tháng theo UTC. Mỗi lượt thu nhận sinh một khóa riêng, nên hai lượt cùng một thư không ghi đè hay xóa tệp của nhau. Thư lưu trước khi có quy ước này không có đuôi ngẫu nhiên, vẫn hợp lệ.
- Ràng buộc: `version` từ 1. `manual_edit` và `manual_edited_at` cùng có hoặc cùng trống; có `manual_equipment_id` thì phải có `manual_edit`. `ignored_at` và `ignored_note` cùng có hoặc cùng trống; `ignored_at` có giá trị khi và chỉ khi `reason = TU_CHOI_THU_CONG`. `eml_deleted_at` có giá trị thì `eml_path` phải trống.
- Chỉ mục thêm: `(received_at DESC, id DESC)`, `(manual_equipment_id)`, `(head_email_id)`.
- **Trạm của thư không lưu trên thư.** Lấy trạm hiện tại của `equipment_id`, để máy chuyển trạm thì thư theo trạm mới.
- **Ai thấy thư nào** (chủ dự án chốt 25/12/2026): `ADMIN` thấy hết; `COORD` thấy thư đã khớp máy thuộc phạm vi trạm của mình (tính cả trạm con, hoặc "Tất cả trạm") và mọi thư chưa khớp máy. Máy dùng để xét là **máy hiệu lực**, lấy theo thứ tự: máy chọn tay của thư khi chưa `DA_PHAN_TICH` → máy của thư → máy chọn tay của thư giao đầu, cùng điều kiện → máy của thư giao đầu; `BUOC_TMS_LA` không vào chuỗi nên tính là chưa khớp máy.
- **Phiên bản mẫu:** một dòng cho mỗi mẫu, `version` tăng mỗi lần sửa; nội dung cũ xem ở `audit_log`. Thư ghi `template_id` và `template_version` đã dùng.

### 12.2 Nội dung `parsed`

Khóa theo tên đặc tả. `v` là phiên bản cấu trúc.

```ts
interface ParsedEmailV1 {
  v: 1;
  subject_ok: boolean;
  email_type: 'TU_DONG' | 'NGUOI_NHAP';
  has_field_table: boolean;
  terminal_no: string | null;
  reference_no: string | null;
  atm_name: { machine_type: string; location_tag: string };
  address: string;
  step: string;                     // dòng cuối khác rỗng, kể cả giá trị lạ
  step_valid: boolean;
  tms_step_raw: string;
  fault_start_time: string | null;  // ISO 8601, +07:00
  problem_lines: string[];
  fault_description: string;        // problem_lines nối bằng "\n"
  fault_name: string;
  intro_text: string;
  intro_fault_name: string;
  fault_category: string | null;
  events: string[][][];             // bảng → dòng → ô
  tower: { tower: 'LEFT' | 'RIGHT'; tower_note: string | null; tower_inferred: boolean; tower_key: string };
  contacts: { raw: string; name: string; phone: string | null; email: string | null }[];
  is_review_fault: boolean;         // D10
  match: {
    result: 'TIM_THAY' | 'KHONG_CON_SU_DUNG' | 'KHONG_TIM_THAY' | 'NHIEU_KET_QUA';
    no_type: 2;
    reason: 'KHONG_TIM_THAY_THIET_BI' | 'NHIEU_THIET_BI' | 'KHAC_KHACH_HANG' | null;
  } | null;                         // null: không phải thư giao, hoặc thiếu ATM ID
  enrich: {
    equipment_id: number; station_id: number; branch_id: number | null;
    equipment_type: string | null; equipment_line: string | null; sla_level_id: number | null;
    contact: { source: 'EMAIL' | 'DANH_BA'; name: string; phone: string } | null;
  } | null;                         // chỉ có khi khớp đúng máy (match.reason = null)
  warning_flags: ('MAY_KHONG_CON_SU_DUNG' | 'THIEU_LIEN_HE' | 'THIEU_MUC_SLA' | 'THIEU_CHI_NHANH')[];
  after_close: boolean;             // thư giao có header_date sau một thư Close đã nhận
  repeat: { repeat: boolean; same_problem: boolean | null };
}
```

### 12.3 Đường đi của một thư (GĐ2)

**Thu nhận** chạy cho từng thư của nguồn, gọi lại bao nhiêu lần cũng được:

| Tình huống | Việc làm | Kết quả |
|---|---|---|
| Đã có `gmail_message_id`, trạng thái khác `LOI`, hoặc đã có `eml_path`, hoặc đã xóa tệp vì hết hạn lưu (`eml_deleted_at`) | Không ghi gì | `DA_CO` |
| Lọc nguồn ra `BO_QUA` | Ghi dòng thư từ header, không tải thân thư | `BO_QUA` |
| Qua bộ lọc, hoặc không đạt DMARC; đã có thư khác cùng `customer_id` và `rfc_message_id`, đạt DMARC, đã lưu `.eml` (kể cả tệp đã xóa vì hết hạn lưu) và không phải `BO_QUA` | Không ghi gì, chỉ ghi log `email_message.id` của thư đã có. Thư này đang có dòng `LOI` chưa lưu được tệp thì xóa dòng đó | `TRUNG_RFC` |
| Như trên, chưa có thư trùng | Tải, mã hóa, lưu `.eml`; rồi trong một giao dịch ghi dòng `MOI` và một việc `email.process`. Không tạo được việc thì hủy cả giao dịch, lần quét sau làm lại | `DA_LUU` |
| Như trên, mẫu đang `OFF` | Lưu `.eml`, ghi dòng `MOI`, không tạo việc | `DA_LUU` |
| Tải hoặc lưu `.eml` lỗi | Ghi dòng `LOI`, `last_error`, tăng `retry_count` | `LOI`; lần quét sau làm lại từ đầu |
| Thư lớn hơn 50.000.000 byte, kể cả thư không đọc được header | Lớp nối hộp thư thật phải dừng tải ngay khi biết quá mức (nguồn đọc tệp dùng cho kiểm thử thì không). Không lưu `.eml`, không tạo việc; ghi `HANG_DOI_TAY`, `LOI_HE_THONG`, `last_error = EML_FETCH_FAILED`, log `EML_TOO_LARGE`. Thư trùng và thư bị lọc vẫn theo các dòng trên | `DA_LUU`; lần quét sau là `DA_CO`, không tải lại |
| Không đọc được header của thư (kiểm ngay sau dòng đầu) | Vẫn tải và lưu `.eml`, ghi `HANG_DOI_TAY`, `LOI_HE_THONG`, `last_error = EML_READ_FAILED`; không khách hàng, không mẫu, không tạo việc, không suy đoán người gửi. Tải hoặc lưu lỗi thì như dòng trên | `DA_LUU` |

**Tệp của mỗi lượt thu nhận:** chỉ giữ tệp vừa lưu khi chính lượt đó ghi được dòng thư trỏ tới nó. Kết quả khác (`TRUNG_RFC`, `DA_CO`), hoặc lưu tệp báo lỗi, thì xóa tệp của mình; không bao giờ xóa tệp của lượt khác. Ghi dòng thư báo lỗi thì có thể đã ghi xong mà chỉ mất câu trả lời: lấy lại khóa khách hàng, tìm dòng thư dùng tệp đó, không có mới xóa; không kiểm được thì giữ tệp. Thư không đọc được header không có khách hàng để khóa: chỉ xóa khi CSDL trả lời rằng câu ghi đã hỏng, còn mất kết nối thì giữ tệp. Xóa không được chỉ ghi log mã, không đổi kết quả.

**Dòng thư phải tới trong vòng 1 giờ sau tệp:** tệp còn sót lại vì tiến trình tắt giữa chừng, hoặc vì giữ lại như trên, được dọn theo §14. Để việc dọn không xóa nhầm tệp của lượt đang chạy, mọi giao dịch ghi `eml_path`:

1. Lấy khóa tệp thư (`M5_EMAIL_FILES`) dạng dùng chung ở câu lệnh đầu tiên, trước khóa khách hàng.
2. Hỏi kho giờ ghi tệp của mình. Tệp phải còn, và tuổi tệp theo **giờ của kho** không quá 12 giờ. Việc dọn cũng tính theo giờ đó và chỉ xóa tệp hơn 24 giờ (§14), nên tệp có dòng thư thì chưa từng đủ tuổi bị dọn, kể cả khi kho xóa rất muộn sau lúc lệnh xóa đã báo lỗi. Giờ của kho nhanh hơn máy chủ thì vẫn ghi.
3. Ngay trước khi ghi dòng thư, sau mọi lần chờ khóa, so giờ hiện tại với giờ đã ghi lại ngay trước lúc lưu tệp: phải trong khoảng 0 tới 1 giờ. Đồng hồ máy chủ lùi lại thì cũng là không đạt.

Tệp không còn (`EML_FILE_NOT_THERE`), kho không trả lời được giờ ghi tệp (`EML_FILE_NOT_CHECKED`), hoặc quá một trong hai hạn (`EML_FILE_TOO_OLD`, `EML_ROW_TOO_LATE`) thì không ghi dòng thư, xóa tệp của mình, ghi log đúng mã lý do và báo lỗi `EMAIL_INGEST_FAILED`; lần quét hộp thư sau tải lại từ đầu với khóa tệp mới.

Ngoài các bước trên, mỗi lượt thu nhận ghi khóa tệp của mình vào một danh sách trong bộ nhớ ngay trước khi gọi lệnh lưu tệp (sau khi tải xong, để lượt tải treo không nằm trong danh sách), và chỉ bỏ ra khi lượt đó đã kết thúc hẳn (kể cả khi lệnh lưu tệp báo lỗi nhưng tệp vẫn có thể đã được ghi). Việc dọn của cùng tiến trình không đụng tới tệp trong danh sách (§14).

Hệ quả: đồng hồ của kho chậm hơn máy chủ quá 12 giờ thì không thư nào có tệp được lưu, và mỗi lượt quét đều báo lỗi (nhật ký ghi `code=EML_FILE_TOO_OLD`) cho tới khi đồng hồ được sửa. Không mất thư, vì thư vẫn ở hộp thư.

Các giao dịch của bước thu nhận có chờ khóa đều ở mức `read committed`, dù máy chủ CSDL đặt mặc định khác: trong lúc chờ khóa hoặc chờ kho, lượt khác có thể đã ghi xong chính thư đó hay thư trùng, và câu đọc sau đó phải thấy.

Dòng thư không có tệp (`LOI`, thư quá lớn) không cần khóa này và không có hạn 1 giờ.

**Xử lý** (`email.process`), chạy lại bao nhiêu lần cũng ra cùng kết quả:

1. Mẫu đang `OFF` thì dừng, giữ `MOI`, không đọc kho tệp. Còn lại: đọc và phân tích `.eml` ngoài giao dịch.
2. Mở giao dịch, giữ khóa theo khách hàng, kiểm lại `OFF`. Lọc ra `BO_QUA` (mẫu đã đổi sau khi lưu thư) thì xóa kết quả cũ của thư, rồi vẫn làm bước 4, 5 cho chuỗi và máy cũ.
3. Thư giao: khớp máy, làm giàu, tính cờ.
4. Đọc mọi thư cùng `(customer_id, reference_no)`, **chạy lại cả chuỗi** theo giờ nhận, ghi lại những thư có kết quả đổi. Làm cho cả mã cũ và mã mới của thư. Thư giao khác trong chuỗi đang khớp máy không thành thì khớp lại. Vì vậy thứ tự xử lý không ảnh hưởng kết quả.
5. Tính lại cảnh báo lặp quanh mọi thư vừa đổi, theo cả giá trị cũ và mới.

Khóa theo khách hàng khiến thư của một khách hàng xử lý lần lượt; đủ cho lượng thư hiện tại và tránh khóa chết.

**Thứ tự khóa ở API ghi:** kiểm người gọi (khóa dòng người dùng, phiên; giữ khóa chung cây trạm ở chế độ chia sẻ, xem [kiến trúc](kien-truc.md) mục 4) → khóa người gửi của các mẫu, chỉ khi sửa mẫu → khóa khách hàng → máy chọn tay → đọc lại phạm vi và thư rồi mới kiểm, ghi. Thư chưa rõ khách hàng thì khóa chính dòng thư thay cho khóa khách hàng. Tiến trình nền lấy khóa tệp thư (chỉ khi ghi `eml_path` hoặc dọn tệp) rồi tới khóa khách hàng.

**Chạy lại theo khoảng ngày** (`POST /emails/templates/{id}/reprocess`): đưa vào hàng đợi mọi thư của mẫu nhận trong khoảng ngày, đã lưu `.eml`, ở `MOI`, `DA_PHAN_TICH`, `HANG_DOI_TAY` hoặc `BO_QUA`, trừ thư do người bỏ qua. Gửi theo lô 500 thư, mỗi lô một giao dịch giữ khóa khách hàng; mẫu chuyển `OFF` thì dừng. Thư đang có việc chờ thì không tạo thêm việc, nhưng vẫn tính vào số trả về.

**Trạng thái cuối ở `CHAY_THU`**, xét từ trên xuống, dừng ở dòng khớp đầu tiên:

| # | Điều kiện | `state` | `reason` |
|---|---|---|---|
| 1 | Không đạt DMARC khi mẫu bật chặn | `HANG_DOI_TAY` | `XAC_THUC_THAT_BAI`; vẫn phân tích để gợi ý trường, không tham gia chuỗi INC |
| 2 | Nhánh `GAN_CHO` | `DA_PHAN_TICH` | – |
| 3 | `KHONG_KHOP_MAU`, `BUOC_TMS_LA`, `THIEU_TRUONG_BAT_BUOC` | `HANG_DOI_TAY` | cùng tên |
| 4 | Thư giao khớp máy không thành | `HANG_DOI_TAY` | theo §7 |
| 5 | Còn lại, gồm D10 | `DA_PHAN_TICH` | – |

**Khi lỗi:** mỗi lần chạy hỏng tăng `retry_count` và ghi mã lỗi vào `last_error`. Việc hỏng được thử lại tối đa 5 lần, giãn cách tăng dần từ 30 giây. Hết số lần thử thì thư đang `MOI` sang `HANG_DOI_TAY`, `LOI_HE_THONG`, thư đã có kết quả giữ nguyên; mẫu đang `OFF` thì giữ `MOI`. `last_error` chỉ chứa mã lỗi, không chứa nội dung thư.

**Nhật ký thao tác trên hàng đợi và thay đổi mẫu** — dùng `audit_log`.

---

## 13. Giám sát và vận hành

| Chỉ số | Ngưỡng cảnh báo đề xuất |
|---|---|
| Độ trễ nhận thư → tạo ticket (p50, p99) | p99 > 60 giây hoặc bất kỳ thư nào > 5 phút (căn cứ: CC-01) |
| Không nhận được thư nào | > 2 giờ (cảnh báo), > 4 giờ (nghiêm trọng); cả hai chỉ đếm 08:00–21:00 mỗi ngày, cộng dồn qua đêm (đặc tả D67; căn cứ: CC-01) |
| Tỷ lệ thư vào hàng đợi tay theo mẫu | > 5% trong 1 ngày |
| Gia hạn watch / làm mới token thất bại | Bất kỳ lần nào |
| Thư ở trạng thái `LOI` | Bất kỳ thư nào |

**Đã có ở đợt 2.2** (màn `EM-05`, `GET /emails/health`, tự tải lại mỗi phút): giờ nhận thư gần nhất; số thư chờ, thư chờ lâu nhất, thư đã sửa tay; thư mới, thư lỗi, thư lỗi hệ thống; độ trễ từ lúc nhận đến kết quả đầu tiên trong 24 giờ (p50, p99, lớn nhất); tỷ lệ vào hàng đợi theo mẫu, đánh dấu khi vượt 5%. **Đã thêm ở đợt 2.3:** cảnh báo hàng đợi theo giờ làm việc và số thư (`GET /emails/queue/alert` cho `EM-02`, `queue_alert` trong `GET /emails/health`, cấu hình qua `email.queue_wait_minutes` và `email.queue_max_waiting`), cảnh báo lâu không có thư 08:00–21:00 (`silence`, D67) và trạng thái kết nối hộp thư (`connection`) trên `EM-05`.

Có công cụ **xử lý lại** theo khoảng ngày (§12.3) và bảng điều khiển theo dõi các chỉ số trên để phát hiện sớm sự cố nghẽn hoặc trễ nhận thư (căn cứ: CC-01).

---

## 14. Bảo mật và dữ liệu cá nhân

- Quyền Gmail tối thiểu (`gmail.modify`); khóa bí mật lưu trong kho bí mật, không trong mã.
- Thư thô chứa **dữ liệu cá nhân của nhân viên ngân hàng** (họ tên, số điện thoại, email trong ô `Contact` và `Cc`) và **thông tin số tiền mặt trong các hộc tiền của máy** (bảng hộc tiền) — cả hai đều là dữ liệu nhạy cảm: lưu **mã hóa**, giới hạn người xem, thời hạn lưu **24 tháng** (tham số cấu hình, đặc tả D29; căn cứ: CC-21), sau đó chỉ giữ metadata và trường đã trích.
- **Xóa thư gốc hết hạn lưu:** tiến trình nền chạy lúc 02:00 (`+07:00`) mỗi ngày, hàng đợi `email.retention`.
  - Xóa tệp của mọi thư nhận trước mốc "bây giờ lùi `eml_retention_months` tháng" theo giờ `+07:00`, không xét trạng thái thư. Ngày không có ở tháng đích thì lấy ngày cuối tháng đó.
  - Xóa tệp trước, rồi mới để trống `eml_path` và ghi `eml_deleted_at`. Hỏng giữa chừng thì lần sau làm tiếp được, vì tệp không còn được coi là đã xóa. Dòng thư, `parsed` và các trường đã trích giữ nguyên.
  - Chỉ xóa khi khóa tệp đúng là của thư đó (§12.1) và chỉ có đúng một dòng `email_message` trỏ tới khóa đó. Khóa lạ hoặc của thư khác thì không xóa gì, tính là lỗi, log mã `EML_KEY_MISMATCH`. Với mỗi lô có ít nhất một khóa hợp lệ, hệ thống hỏi CSDL một lần để tìm khóa có từ hai dòng `email_message` trở lên cùng `eml_path` (lô mà mọi khóa đều sai `isEmlKeyOf` thì không hỏi); khóa trùng cũng không xóa tệp và không sửa dòng nào, tính là lỗi, log mã `EML_KEY_SHARED` (kiểm `EML_KEY_MISMATCH` trước, mỗi thư chỉ tính một lỗi; câu hỏi này lỗi thì cả lượt dừng như khi đọc lô lỗi). Khi đọc tệp để hiển thị hoặc phân tích lại, hệ thống cũng kiểm khóa đúng của thư (`isEmlKeyOf`) trước khi gọi kho; khóa không khớp thì từ chối an toàn mà không đọc tệp (dòng đúng chủ khóa vẫn đọc bình thường kể cả khi có dòng khác cùng khóa).
  - Thư không xóa được tệp thì bỏ qua để làm thư khác; cuối lượt báo lỗi `EMAIL_RETENTION_INCOMPLETE` để hàng đợi thử lại, tối đa 2 lần.
  - Xong các thư trên thì **dọn tệp không có dòng thư nào trỏ tới** (§12.3):
    - Chỉ xét tệp có khóa đúng mẫu (§12.1), ghi hơn 24 giờ, và tháng trong khóa (theo UTC) trước tháng của mốc xóa. Khóa không ghi ngày, nên tệp cùng tháng với mốc chờ tới tháng sau.
    - Đọc kho theo năm, theo tháng, từng trang; mỗi 200 tệp hỏi CSDL một lần để bỏ các tệp đang có dòng thư.
    - Trang mà kho S3 trả về phải đủ và đúng: có tệp hay thư mục ngoài thư mục đang quét, số lượng khác với số kho tự báo, hoặc mã trang sau trùng mã vừa gửi thì cả trang là lỗi, không dùng phần nào.
    - Với từng tệp còn lại, trong một giao dịch: lấy khóa tệp thư dạng riêng, chờ tối đa 5 giây; hỏi lại kho giờ ghi, tệp không còn hoặc chưa quá 24 giờ thì bỏ qua, không đếm; tệp mà tiến trình này đang thu nhận cũng bỏ qua, không đếm; đọc lại CSDL, có dòng thư thì giữ; rồi xóa ngay.
    - Câu đọc lại CSDL phải đứng sau câu hỏi kho, sát lệnh xóa: mất kết nối CSDL trong lúc chờ kho thì khóa cũng mất, và câu đọc báo lỗi nên không xóa.
    - Giao dịch đó luôn ở mức `read committed`, dù máy chủ CSDL đặt mặc định khác: câu đọc lại phải thấy dòng thư vừa ghi xong trong lúc chờ khóa.
    - Vì sao không xóa nhầm, trong cùng tiến trình: tệp chỉ có sau khi khóa đã vào danh sách đang thu nhận (§12.3). Khóa không còn trong danh sách thì lượt đó đã xong, có dòng thư thì câu đọc CSDL ngay sau đó thấy. Lập luận này không dùng giờ, nên đồng hồ máy chủ chạy sai hay được chỉnh giữa lượt cũng không sao.
    - Giữa hai tiến trình (vd lúc thay bản mới; bình thường chỉ một tiến trình nền làm cả hai việc) thì dựa vào khóa và tuổi tệp. Cả hai bên tính tuổi tệp theo giờ của kho. Lượt thu nhận chỉ ghi dòng thư cho tệp không quá 12 giờ, việc dọn chỉ xóa tệp hơn 24 giờ, nên một tệp không thể thuộc cả hai. Dòng thư có từ trước thì câu đọc lại CSDL thấy, nhờ hai bên dùng chung khóa tệp thư. Khoảng 12 giờ ở giữa bù cho đồng hồ của các tiến trình lệch nhau. Khi đó chỉ mất tệp nếu đồng hồ sai cả ngày, đúng lúc đang thu nhận thư ấy, và kho xóa muộn sau khi lệnh xóa đã báo lỗi.
    - **Mỗi CSDL phải có kho riêng.** Việc dọn chỉ biết dòng thư trong CSDL của mình, nên hai bản cài dùng chung một kho sẽ xóa tệp của nhau.
    - Thư mục hoặc tệp lỗi thì tính một lỗi rồi làm tiếp phần khác. Riêng hết 5 giây chờ khóa thì dừng, hàng đợi thử lại sau. Log chỉ có mã, không có khóa tệp.
  - Tiến trình nền đang tắt, hoặc hàng đợi hết giờ chờ: làm xong tệp đang xóa rồi dừng, báo cùng mã lỗi trên. Đang chờ khóa tệp thư thì lấy được khóa là dừng; đang chờ kho cho biết tệp còn không thì có câu trả lời là dừng; đều không xóa.
  - Lượt có xóa hoặc có lỗi thì ghi một dòng `audit_log` (`email_retention`): mốc thời gian (tính tới giây), ba con số dưới đây, mã riêng của lượt (`run`).
    - `deleted`: số thư đã xóa tệp.
    - `failed`: số thư, tệp, thư mục không xử lý được.
    - `orphans`: số tệp không có dòng thư đã xóa.
  - Cách ghi dòng nhật ký đó: dừng hoặc lỗi giữa chừng cũng ghi phần đã làm. Ghi không được thì thử tối đa 3 lần, từ lần hai tìm dòng có mã đó trước để không ghi trùng; vẫn hỏng thì log mã kèm các số trên và báo lỗi. Đây là số liệu của mọi trạm, nên chỉ người có `audit.view`, `email.handle` và phạm vi mọi trạm xem được dòng này.
  - Kho S3 không được bật lưu phiên bản: khi đó lệnh xóa chỉ ẩn tệp. Hệ thống coi là chưa xóa được và báo lỗi, không tự xóa phiên bản cũ.
  - Giảm `eml_retention_months` thì lượt kế tiếp xóa ngay, không lấy lại được; màn Cấu hình có câu cảnh báo.
- **Bảo vệ các tệp thư gốc (`.eml`, `.mbox`):** các bản xuất hộp thư thực tế chứa dữ liệu nhạy cảm **chưa ẩn danh** gồm họ tên, SĐT, email cá nhân trong cả thư cảnh báo lẫn thư trả lời, bảng tiền mặt và các tệp đính kèm từ luồng thư trả lời/chuyển tiếp (căn cứ: CC-03, CC-19). Tuyệt đối không đưa tệp hộp thư gốc chưa ẩn danh lên kho mã hoặc môi trường dùng chung; chỉ lưu cục bộ có kiểm soát truy cập và bắt buộc ẩn danh đầy đủ trước khi trích lập bộ mẫu kiểm thử.
- **Hạn chế hiển thị dữ liệu tiền mặt:** không đưa bảng hộc tiền vào ticket; khi xem thư gốc, máy chủ không gửi bảng này ra, chỉ báo có bảng đã ẩn (đợt 2.2).
- Log hệ thống không ghi nội dung thư; che số điện thoại và email.
- Không mở hay chạy tệp đính kèm.
- Thư thông báo gửi ra chỉ tới danh sách người nhận (`To`, `Cc`) được cấu hình theo khách hàng sau khi VPM và TPBank xác nhận (đặc tả mục 5.7, quyết định D9 và mục 16.1 dòng 10); **không đính kèm** địa chỉ email cá nhân ngoài cấu hình (căn cứ: CC-13).

---

## 15. Thư thông báo gửi ra

Hệ thống VPM tự động gửi thư báo trạng thái cho ngân hàng ở **7 sự kiện vòng đời ticket** ngay từ **GĐ3** (quyết định **D9, D40**; đặc tả mục 5.7 và mục 16.1 dòng 10; căn cứ: CC-13): tạo mới, điều phối (kể cả gửi lại khi điều phối lại sang KTV khác), tạm dừng (chỉ khi bắt đầu, không gửi khi kết thúc tạm dừng), đến nơi, bắt đầu sửa, đã giải quyết và chờ duyệt (kể cả gửi duyệt lại sau `REJECTED`; ticket chưa có mức SLA hiện "Chưa có mức SLA" thay hạn và thời gian còn lại (D56); nội dung thư chờ duyệt chia ba nhánh theo trạng thái ký: đã ký tại chỗ → chờ VPM duyệt, không yêu cầu ký; chưa ký và có chi nhánh → đề nghị ký sau trên app; thiếu chi nhánh → chưa đề nghị ký, theo đặc tả mục 5.7, D7, D56); bảng ánh xạ chi tiết xem mục 5.7 đặc tả. Tiêu đề thư gồm tiêu đề thư cảnh báo gốc kèm trạng thái và mã ticket. Danh sách người nhận cụ thể (`To`, `Cc`) và bật/tắt sự kiện được cấu hình trong `customer_config` theo từng khách hàng và còn chờ TPBank xác nhận; tên miền gửi thư cần được cấu hình đầy đủ SPF, DKIM và DMARC trước khi bật gửi ra ngoài. Để tránh vòng lặp:
- Dùng địa chỉ gửi riêng.
- Gắn header `Auto-Submitted: auto-generated`.
- Bộ lọc nguồn của chính hệ thống luôn bỏ qua địa chỉ gửi này.

**Thư trả lời khi trùng mã sự cố** (GĐ3, đặc tả D65, FR-M7-06): ngoài 7 sự kiện trên, thư giao gửi lại mã sự cố đã có ticket được trả lời một lần, kèm mã ticket đã có. Chỉ xét theo `(customer_id, reference_no)`, nên thư gửi lại rơi vào hàng đợi tay vì không khớp máy (R10) vẫn được trả lời. Giữ chỗ gửi trong giao dịch xử lý thư lần đầu, gửi ở tác vụ riêng sau đó: lỗi gửi không làm hỏng việc xử lý thư, chạy lại chuỗi không gửi thêm. Thư này có `In-Reply-To`, nên nếu quay lại hộp thư sẽ mang lý do `RE_FW` (§5 mục 6), vẫn là `BO_QUA`.

---

## 16. Kế hoạch triển khai và kiểm thử

Đã chuyển sang [`docs/plans/gd2/README.md`](../plans/gd2/README.md) ngày 25/12/2026. Số mục được giữ để các tham chiếu cũ không lệch.

---

## 17. Việc cần quyết định và thông tin còn thiếu

**Cần VPM quyết định**
1. **✔ Đã chốt 09/12/2026, xem đặc tả D19:** dùng **Google Workspace** của VPM (ứng dụng OAuth loại *Internal*), quản trị viên Workspace của VPM quản lý quyền.
2. **✔ Đã chốt 09/12/2026, xem đặc tả D21:** bản đầu điều phối viên/trưởng nhóm giao tay; luật tự gán theo trạm để GĐ5 (căn cứ: CC-01).
3. **✔ Đã chốt 09/12/2026, xem đặc tả D24:** mức lỗi do ngân hàng quyết định; tạo từ email mặc định `Normal`; KTV, `TEAM_LEAD`, `COORD` đổi được mức lỗi (nâng hoặc hạ) khi ngân hàng báo, có nhật ký (căn cứ: CC-05).
4. **✔ Đã chốt gửi thư báo trạng thái cho ngân hàng ở 7 sự kiện (09/12/2026, xem quyết định D9 và mục 16.1 dòng 10 ở đặc tả; căn cứ: CC-13)**; **còn chờ TPBank xác nhận** danh sách địa chỉ người nhận `To`/`Cc` cụ thể.
5. Thời hạn lưu thư thô: **✔ Đã chốt 09/12/2026, xem đặc tả D29** (lưu `.eml` **24 tháng**, tham số cấu hình, sau đó chỉ giữ metadata và trường đã trích; căn cứ: CC-21). Ngưỡng cảnh báo hàng đợi (§11): **tạm theo mặc định cấu hình được** (`> 15 phút` trong giờ làm việc hoặc `> 10 thư`, xem đặc tả 16.1 dòng 29).
6. Lộ trình chuyển đổi: **✔ Đã chốt 09/12/2026, xem đặc tả D28** (**chạy thử/bật tự động CRS trước**, sau đó chuyển VTM/CDM theo từng trạm, **Đà Nẵng đầu tiên**; đối chiếu VTM/CDM bằng nhập tệp Excel/CSV xuất từ iService theo D39; căn cứ: CC-01, CC-03). Điều kiện chuyển từ chạy thử sang `TU_DONG` (§10): **tạm theo mặc định cấu hình được** (khớp 100% 70 thư mẫu `docs/test-emails/`, chạy thử ≥ 2 tuần, đúng ≥ 97% trường bắt buộc, 0 trùng INC, 100% có trạng thái cuối; xem đặc tả 16.1 dòng 30).
7. **✔ Đã chốt 09/12/2026, xem đặc tả D34:** `fault_description` lấy ô `Problem`; lưu kèm đoạn mở đầu, `fault_name`, `fault_category` (tùy chọn) và toàn bộ `List Events` trong `email_message.parsed` (căn cứ: CC-04).
8. Xác thực người gửi (DMARC fail): **tạm theo mặc định cấu hình được** — bật chặn thư không đạt DMARC vào hàng đợi tay `XAC_THUC_THAT_BAI`, có thể chuyển sang chỉ ghi cảnh báo khi cần (xem đặc tả 16.1 dòng 31; căn cứ: CC-03, CC-19).
9. **✔ Đã chốt (09/12/2026): thư `Close`, `Arrived`, `Pending Arrival` không đổi trạng thái/mốc xử lý ticket và không tạo ticket** (xem §9, quyết định D8, D11, D13 và mục 16.1 dòng 23 ở đặc tả; căn cứ: CC-06, CC-07). **Còn hỏi TPBank:** khi TMS đã tự đóng sự cố và chi nhánh xác nhận máy đã hoạt động lại, VPM có bắt buộc cử KTV đến và lập biên bản không (đặc tả mục 16.2 dòng 14; căn cứ: CC-07); nếu không bắt buộc có thể bổ sung luồng hủy chuyến/đóng ticket có xác nhận.

**Còn thiếu, phát hiện khi rà ngày 25/12/2026 (#126), chờ chủ dự án**

Đã chốt 25/12/2026: R1 → đặc tả D58, R2 → D59, R3 → D60, R4 → §10.1, R5 → D61, R8 → D62.

| # | Điểm | Vì sao cần | Chốt trước |
|---|---|---|---|
| R6 | Cách bật chế độ riêng theo dòng máy và theo trạm (§10) | Chế độ đang đặt theo mẫu, ba dòng máy dùng chung một mẫu | GĐ3 |
| R7 | Thư gửi lại không làm đổi dữ liệu trên ticket (thành thư chờ, tự đóng "không đổi", chỉ khác ở ô `Tower` trống hoặc suy luận, hoặc sau `Close` mà `Problem`, `Tower` như cũ): có tăng `tms_resend_count` không; khi `COORD` bấm Áp dụng thư chờ thì tăng thế nào; riêng ca không sau `Close` mà chỉ khác ở ô `Tower` trống hoặc suy luận (bị bỏ qua) có hiện nhãn và báo KTV/điều phối viên không | Đặc tả 6.5 định nghĩa là số lần gửi lại "có thay đổi", FR-M5-07 chỉ nói tăng khi cập nhật ticket | GĐ3 |
| R9 | Thư giao đầu bị từ chối (`BO_QUA`) thì thư giao gửi lại đang gắn chờ theo nó đi đâu | FR-M5-10 chỉ nói `Arrived`/`Pending Arrival`/`Close` chuyển `TMS_KHONG_KHOP` | GĐ3 |
| R10 | Thư giao gửi lại của mã INC đã có ticket nhưng `ATM ID` không khớp danh mục: tra ticket trước hay khớp thiết bị trước | Theo §3 thư giao khớp thiết bị trước nên rơi vào `HANG_DOI_TAY`, dù điều phối viên đã chọn máy và tạo ticket từ thư đầu | GĐ3 |
| R11 | Thư báo trạng thái gửi ngân hàng (FR-M7-04) có đặt `In-Reply-To`/`References` không | Nếu có, thư quay lại hộp thư bị ghi `RE_FW` thay vì `VONG_LAP` (vẫn `BO_QUA`), thống kê vòng lặp bị sót | GĐ3 |

Đã chốt (không còn cần quyết định):
- Cảnh báo mới khi máy đang có ticket mở thì **tạo ticket mới và liên kết, không gộp** (quyết định D6 của đặc tả; căn cứ: CC-12).
- `Tower` (`LEFT`/`RIGHT`) **bắt buộc cho cả 3 dòng máy VTM, CDM, CRS** (căn cứ: CC-04).
- **Loại lỗi cần điều phối viên duyệt** (khởi tạo: `Laser Printer` và `Open slow transaction`, cấu hình được theo khách hàng) **không tự tạo ticket** mà vào hàng đợi tay `LOAI_LOI_CAN_DUYET` (quyết định D10 của đặc tả; căn cứ: CC-08).
- **Bước TMS không đổi trạng thái và mốc thời gian của ticket** (`arrive_time`, `start_time`, `completion_time`… chỉ do người dùng hệ thống VPM cập nhật; quyết định D11 của đặc tả; căn cứ: CC-06).

**Thông tin còn thiếu và việc cần bên ngoài**
1. **✔ Đã hoàn tất bộ 70 thư mẫu đã ẩn danh đủ 3 dòng máy VTM, CDM, CRS (09/12/2026; căn cứ: CC-03, CC-04, CC-06, CC-20):** sẵn sàng tại [`docs/test-emails/`](../test-emails/README.md) kèm `expected.json` (khớp đặc tả mục 16.2 dòng 13); chỉ cần ẩn danh bổ sung nếu trích thêm mẫu mới trong quá trình chạy thử.
2. **IT VPM cấu hình lại đầy đủ bản ghi SPF/DKIM/DMARC cho tên miền gửi thư riêng của VPM** để tránh thư VPM gửi đi và thư thông báo trạng thái gửi ngân hàng bị xếp vào Spam (không ảnh hưởng bộ đọc email; đặc tả mục 16.2 dòng 12; căn cứ: CC-13).
3. **Danh sách hộp thư nhận cảnh báo của VPM** và **danh bạ liên hệ gắn theo máy**, CRS trước, rồi VTM/CDM vì chưa chuyển ticket cũ từ iService (D51) (phục vụ bật tự động; đặc tả mục 16.2 dòng 11; VPM hiện chưa có công cụ xử lý ticket CRS nên chạy thử CRS đối chiếu bằng kiểm tra tay của điều phối viên, đặc tả mục 16.2 dòng 1; căn cứ: CC-03, CC-05, CC-19).
4. Ý nghĩa các mã phân loại cũ trong dữ liệu lịch sử nếu cần nhập dữ liệu cũ khi chuyển đổi (đặc tả mục 16.2 dòng 5; căn cứ: CC-16).
5. Giờ cam kết SLA theo hợp đồng cho từng mức SLA (giờ phản hồi / xử lý / TAT, kể cả khi có thay linh kiện), quy tắc ngoại lệ của chỉ tiêu Feedback trên 30 phút và danh sách ngày lễ để khai trên từng lịch làm việc (cách áp dụng đã chốt ở D55) (mục 8.1; đặc tả mục 16.2 dòng 2–4; căn cứ: CC-15).
