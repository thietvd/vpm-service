# THIẾT KẾ BỘ ĐỌC EMAIL TẠO TICKET TỰ ĐỘNG

Phiên bản: 0.1 (đề xuất, đi kèm đặc tả 0.1) · Cập nhật: 20/12/2026
Phạm vi: thiết kế kỹ thuật chức năng đọc thư cảnh báo trong Gmail và tự tạo ticket cho hệ thống VPM (đi kèm mục 5.5.2 của [đặc tả hệ thống](../dac-ta-he-thong-vpm.md)).

**Lịch sử sửa đổi**

| Phiên bản | Ngày | Nội dung |
|---|---|---|
| 0.1 | 05/12/2026 | Bản đánh số lại từ đầu, hợp nhất các bản nháp trước đây và cập nhật theo mẫu thư gốc TMS cùng thông tin nhà phân phối máy (căn cứ: CC-01, CC-03, CC-19): cập nhật quy tắc đầu vào, cấu trúc bảng HTML và phân loại máy GRG/VPM (§1); đề xuất chặn DMARC fail và giới hạn chống vòng lặp cho máy GRG khi chạy song song (§5); viết lại mẫu JSON và quy tắc trích trường theo ô bảng HTML, thống nhất `Tower` viết hoa `LEFT`/`RIGHT` (§6); bỏ dự phòng S/N cho mẫu TPBank (§7); ưu tiên liên hệ chính từ ô `Contact` (§8); cập nhật quy tắc vòng đời mã INC và cảnh báo lặp (§9); đề xuất chạy thử CRS trước (§10, §16); bổ sung bảo mật dữ liệu tiền mặt và liên hệ (§14); cập nhật việc cần quyết định và thông tin còn thiếu (§17) |
| 0.1 | 11/12/2026 | Chốt 5 điểm khi duyệt kế hoạch GĐ1 đợt 1.1 (PR #8): chọn mẫu chỉ theo người gửi, tiêu đề `KPSC` chỉ ghi nhận; thư từ địa chỉ VPM kiểm trước danh sách người gửi (`VONG_LAP`); chặn DMARC khi khác `pass`; `THIEU_TRUONG_BAT_BUOC` tối thiểu; định nghĩa tạm SĐT hợp lệ; tách `fault_name` (tên lỗi chính thức) và `intro_fault_name` (tên lỗi từ đoạn mở đầu) |
| 0.1 | 12/12/2026 | Đổi tên cột/khóa `tower_suy_luan` → `tower_inferred` theo quy ước tên tiếng Anh (đặc tả, thiết kế, `expected.json`; giá trị không đổi). |
| 0.1 | 20/12/2026 | Đồng bộ với đặc tả chốt T1–T4 (#138): lịch SLA dùng trọn lịch được chọn theo D50, D55 (§8.1, §17); ghép thư muộn D57, nhắc một lần mỗi ticket mỗi lần gom, loại `Close` bị loại, `notification_log.source_email_ids`, ca kiểm T3 (§9, §16); thiếu mức SLA hoặc chi nhánh theo D56 (§8, §8.1); nội dung thư chờ duyệt chia ba nhánh theo trạng thái ký (§15); cập nhật ticket do thư gửi lại áp quy tắc phiên bản nội dung đã ký (§9) |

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
| Loại máy và nhà phân phối | TPBank vận hành 3 dòng máy chính: **VTM và CDM do GRG phân phối** (đang chạy song song với iService trong giai đoạn chuyển đổi) và **CRS do VPM phân phối** (không có trên iService); ngoài ra có một số ít thư cảnh báo thiết bị khác (như EKYC, CRM) dùng cùng bảng 9 cột. Hệ thống dùng chung một mẫu phân tích và áp dụng danh sách loại lỗi cần điều phối viên duyệt theo cấu hình khách hàng (quyết định **D10**) | CC-01, CC-03, CC-08 |
| Xác thực và định dạng | Thư gốc TMS gồm một phần `text/html` duy nhất, mã hóa UTF-8, không có tệp đính kèm; đạt xác thực SPF, DKIM (`d=tpb.com.vn`) và DMARC. Mặc định chặn thư không đạt DMARC vào hàng đợi tay `XAC_THUC_THAT_BAI` (cấu hình được, §5). Thư `Re:`/`Fw:` có thể kèm ảnh, PDF, video dung lượng lớn nên không tải thân thư khi đã loại ở bước header | CC-03, CC-13, CC-19 |
| Tiêu đề | Chứa từ khóa `KPSC`; thứ tự thành phần trên tiêu đề không cố định giữa thư tự động (giờ lỗi trước phân loại, dạng `TPBank KPSC <ATM NAME> <ATM ID 8 số> <dd-Mmm-yyyy HH:mm:ss>  CRM FAIL <Upper\|Lower>  In Progress`) và thư người nhập (giờ lỗi sau tên lỗi, dạng `... <ATM ID> <tên lỗi> In Progress <dd-Mmm-yyyy HH:mm:ss>`); thư đóng kết thúc bằng `… <thông điệp> INC<mã> Close`. Đuôi tiêu đề có thể ghi `"In Progress"` khác với ô `Step`, và nhãn vùng trong `ATM NAME` (`HN`, `HCM`, `DNG`, `NTG`…) không tương ứng 1-1 với trạm dịch vụ → tiêu đề **không dùng để chọn mẫu**, chỉ ghi nhận có `KPSC` hay không (`subject_ok`) để đối chiếu; thư đúng người gửi, có bảng 9 cột mà tiêu đề không có `KPSC` vẫn được phân tích (thư mẫu 036, 040); **toàn bộ trường dữ liệu lấy từ bảng trong thân thư** | CC-04, CC-06, CC-14 |
| Cấu trúc thân thư | Gồm: (1) **Đoạn mở đầu** mô tả lỗi theo mẫu tổng quát hoặc dạng (c) ở §6.1 (chỉ dùng dự phòng lấy tên lỗi khi dòng đầu ô `Problem` trống; `fault_category` có thể rỗng); (2) **Bảng trường chính đúng 9 cột**: `ATM ID \| ATM NAME \| Reference number \| Contact \| Step \| Start Date \| Problem \| Tower \| Address`; (3) **Các bảng phụ** theo loại máy: bảng hộc tiền (`S1_I0…` hoặc `CAS_A`–`CAS_E`, `RJCAS` — không đưa vào ticket, §14), bảng thẻ (nếu có) và các bảng `List Events` (chỉ có ở thư tự động) | CC-03, CC-04, CC-06 |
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

---

## 5. Lọc nguồn và chống vòng lặp

Trong hộp thư vận hành thực tế, các thư trả lời/chuyển tiếp (`Re:`/`Fw:`) và thư ngoài luồng cảnh báo TMS chiếm tỷ trọng đáng kể (căn cứ: CC-03, CC-19). Các luật dưới đây loại bỏ trọn nhóm thư này sang trạng thái `BO_QUA`, không để bảng TMS bị trích dẫn lại hoặc thư thông báo trạng thái tạo ticket giả:

1. **Lọc theo header trước khi tải thân thư:** thư trả lời/chuyển tiếp thực tế thường đính kèm nhiều ảnh, tài liệu PDF hoặc video dung lượng lớn (căn cứ: CC-03, CC-19). Bước thu nhận đọc metadata/header trước (`From`, `Subject`, `In-Reply-To`, `References`, `Authentication-Results`); nếu bị loại ngay ở bước lọc nguồn thì ghi bản ghi `BO_QUA` mà **không cần tải toàn bộ thân thư và tệp đính kèm**.
2. **Loại thư trả lời/chuyển tiếp (Re/Fw) — kiểm tra TRƯỚC danh sách người gửi:** bỏ qua thư có header `In-Reply-To`/`References` hoặc tiêu đề bắt đầu bằng `Re:`/`Fw:`/`Fwd:`/`TL:`/`TR:` (không phân biệt hoa thường) → `BO_QUA` với lý do **`RE_FW`**, kể cả khi người gửi không thuộc danh sách cho phép hoặc thân thư có trích lại bảng HTML của TMS.
3. **Danh sách người gửi cho phép** (cấu hình theo khách hàng): ban đầu chỉ địa chỉ TMS của TPBank (`support.vhml@tpb.com.vn`). Thư từ địa chỉ khác → `BO_QUA` với lý do **`NGUOI_GUI_LA`** (tương ứng `NON_TMS_SENDER` trong `docs/test-emails/expected.json`). Riêng thư từ chính địa chỉ gửi của hệ thống VPM được kiểm **trước** danh sách này và ghi lý do `VONG_LAP` (mục 4), để thống kê vòng lặp không lẫn vào `NGUOI_GUI_LA`.
4. **Chống vòng lặp (áp dụng chung trên header cho toàn hộp thư, không phụ thuộc bước khớp thiết bị để đọc `equipment.distributor`):**
   - Bỏ qua thư từ chính địa chỉ gửi của hệ thống VPM (kiểm trước mục 3) và thư tự động trả lời (header `Auto-Submitted` khác `no`, có `X-Autoreply`) → `BO_QUA` (`VONG_LAP`).
   - Bỏ qua thư từ địa chỉ gửi của iService (`VN.iService@grgbanking.com`, không phân biệt hoa thường; → `BO_QUA`, lý do `NGUOI_GUI_LA` / `NON_TMS_SENDER`) và thư có tiêu đề chứa mẫu `In Progress T\d{12}` hoặc `Đang xử lý T\d{12}` (→ `BO_QUA`, lý do `VONG_LAP`; mục đích nghiệp vụ là bảo vệ nhóm máy GRG khi chạy song song, áp dụng trực tiếp ở tầng header cho toàn hộp thư vì tiêu đề thư gốc TMS không chứa mã `T\d{12}`; căn cứ: CC-03, CC-13).
5. **Xác thực người gửi:** đọc header `Authentication-Results` (SPF, DKIM, DMARC) và lưu lại. Thư gốc từ TMS đều đạt SPF, DKIM (`d=tpb.com.vn`) và DMARC (căn cứ: CC-03, CC-19). **Tạm theo mặc định cấu hình được (đặc tả 16.1 dòng 31):** **bật chặn thư không đạt DMARC** (kết quả `dmarc` khác `pass`, kể cả không có kết quả DMARC) bằng cách đưa vào hàng đợi tay với lý do `XAC_THUC_THAT_BAI` (không xóa thư); có cấu hình chuyển về chỉ ghi cảnh báo khi cần. *(Lưu ý: tên miền gửi thư riêng của VPM cần được IT VPM cấu hình đầy đủ SPF, DKIM, DMARC trước khi bật gửi thư báo trạng thái ra ngoài để tránh rơi vào Spam, xem §15 và §17; căn cứ: CC-13.)*
6. **Tệp đính kèm:** thư gốc TMS không có tệp đính kèm (căn cứ: CC-03); vẫn giữ quy tắc chỉ lưu, không mở hay chạy nếu phát sinh sau này.

---

## 6. Phân tích theo mẫu cấu hình

### 6.1 Cấu trúc một mẫu

```json
{
  "id": "tpbank-tms",
  "version": 1,
  "mode": "CHAY_THU",
  "condition": { "sender": ["support.vhml@tpb.com.vn"] },
  "subject_hint_regex": "\\bKPSC\\b",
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

Khóa JSON dùng cùng tên với cột của bảng `email_template` và bảng `ticket` ở đặc tả (`condition`, `fields`, `defaults`, `fault_start_time`, `reference_no`…). Danh sách loại lỗi cần điều phối viên duyệt (D10) **không** lưu trong `email_template` mà lưu duy nhất tại `customer_config.d10_review_rules` của khách hàng (mục 6.4 đặc tả) dạng mảng đối tượng `{ "match": "prefix" | "contains", "pattern": "..." }` không phân biệt hoa thường.
- **Trích theo ô bảng HTML (`html_table`):** toàn bộ trường chính trích từ bảng 9 cột trong thân thư; các thư cảnh báo thiết bị có `KPSC` trên tiêu đề nhưng không có bảng 9 cột đi vào hàng đợi tay `KHONG_KHOP_MAU` (căn cứ: CC-03). Tiêu đề thư chỉ dùng trong `condition` để chọn mẫu và đối chiếu, **không dùng đuôi tiêu đề làm trạng thái** và không dùng để bóc trường chính (căn cứ: CC-06, CC-14).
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
  - **Vai trò dự phòng:** `fault_name` là **tên lỗi chính thức** (dòng đầu ô `Problem`, khớp `expected.json` và FR-M5-04). Tên lỗi trích từ câu mở đầu lưu ở khóa riêng **`intro_fault_name`**, **chỉ dùng dự phòng cho `fault_name` khi dòng đầu ô `Problem` trống** (cùng `fault_category` tùy chọn lưu vào `email_message.parsed` để tra cứu). Các thư `EKYC`/`CRM` có câu mở đầu dạng khác (`Máy eKYC TPBank <chi nhánh>…`, `Máy CRM <nhãn> …`) **không bắt buộc khớp** — không chặn việc xử lý vì trường chính luôn lấy từ bảng trường 9 cột.
- **Chọn mẫu:** `condition` chỉ xét người gửi; `subject_hint_regex` chỉ ghi `subject_ok` vào `parsed` để đối chiếu, **không** loại thư. Thư không có bảng 9 cột vẫn vào hàng đợi tay `KHONG_KHOP_MAU` như trên.
- **Mã sự cố (`reference_no`):** giữ regex linh hoạt `\b([A-Z]{1,4}\d{10,16})\b` (hoặc `^[A-Z]{1,4}\d{10,16}$` trên ô bảng) để đọc trọn cả định dạng hiện hành `INC` + 14 chữ số (ví dụ giả lập `INC26120500000001`) lẫn định dạng cũ 13–16 chữ số (ví dụ giả lập `INC2026041400000001`; căn cứ: CC-03, CC-20).
- **Loại lỗi cần điều phối viên duyệt (quyết định D10):** lưu duy nhất tại **`customer_config.d10_review_rules`** theo từng khách hàng (quản trị trên `CU-02`, API `/customers/{id}/config`, không lưu trong `email_template`, không sửa mã; ghi chú *có thể điều chỉnh sau*) dạng mảng đối tượng `{ "match": "prefix" | "contains", "pattern": "..." }` so khớp **không phân biệt hoa thường** trên dòng đầu ô `Problem`. Cấu hình khởi tạo: `[{ "match": "prefix", "pattern": "Laser Printer" }, { "match": "contains", "pattern": "Open slow transaction" }]` (căn cứ: CC-08, CC-20). Khi thư giao mã INC mới khớp bất kỳ quy tắc nào trong danh sách này: ở chế độ `HO_TRO` và `TU_DONG` **không tự tạo ticket** mà đưa vào hàng đợi tay với lý do **`LOAI_LOI_CAN_DUYET`** để điều phối viên chọn tạo ticket hoặc bỏ qua; ở `CHAY_THU` giữ `DA_PHAN_TICH` và chỉ ghi nhánh dự kiến.
- **Ô `Tower` (bắt buộc cho cả 3 loại máy VTM, CDM, CRS):** đọc **từ đầu tiên** khớp `left|right` (không phân biệt hoa thường) → chuẩn hóa `LEFT`/`RIGHT`; **phần chữ ghi chú còn lại** trong ô (nếu có) đưa vào `tower_note` (**không bỏ**). Nếu ô trống hoặc từ đầu tiên không phải `LEFT`/`RIGHT` → áp dụng luật suy luận `tower_v1` và gắn cờ **`tower_inferred = true`** hiển thị trên ticket, đồng thời vẫn lưu phần chữ gốc vào `tower_note` (căn cứ: CC-04, CC-20).
- **Ô `Problem` và đoạn mở đầu:** ở thư tự động, ô `Problem` có thể chứa **nhật ký thiết bị chi tiết** sau ghi chú nên giữ nguyên văn (`keep_raw: true`). Khi ô `Problem` khác đoạn mở đầu, `fault_description` lấy ô `Problem` và lưu kèm đoạn mở đầu, `fault_name`, `intro_fault_name`, `fault_category` (tùy chọn) cùng toàn bộ `List Events` trong `email_message.parsed` (đặc tả D34).
- **Bảng hộc tiền và bảng thẻ:** đề xuất **bỏ qua không đưa vào ticket** (chỉ nằm trong thư thô `.eml` lưu mã hóa), vì dữ liệu tiền mặt trong máy là thông tin nhạy cảm (§14).
- **Mẫu chung cho VTM, CDM và CRS:** dùng chung mẫu `tpbank-tms` cho cả 3 dòng máy VTM, CDM, CRS và các thư cảnh báo thiết bị khác có cùng bảng 9 cột (căn cứ: CC-01, CC-03).

### 6.2 Quy tắc trích trường

| Trường | Quy tắc | Căn cứ |
|---|---|---|
| Thời điểm lỗi | Lấy từ ô `Start Date` trong bảng trường; định dạng `dd-Mmm-yyyy HH:mm:ss`, tháng viết tắt tiếng Anh, múi giờ `+07:00` | CC-03, CC-04, CC-05 |
| Trạng thái TMS (`step`) | Lấy từ ô `Step`, chuẩn hóa ô nhiều dòng → **dòng cuối khác rỗng**; 5 giá trị cho phép: `Assigned`, `In Progress`, `Arrived`, `Pending Arrival`, `Close`; lưu nguyên văn vào `tms_step_raw`. **Không dùng đuôi tiêu đề**. Giá trị ngoài 5 bước trên (ví dụ `Opening`) → hàng đợi tay (`BUOC_TMS_LA`). Các bước TMS không đổi trạng thái hay mốc xử lý của ticket (quyết định **D11**) | CC-06 |
| Mô tả lỗi | Lấy **nguyên văn** ô `Problem` cho `fault_description` (`keep_raw`, kể cả nhật ký thiết bị chi tiết ở thư tự động hoặc ghi chú tái diễn ở thư gửi lại); lưu kèm đoạn mở đầu, `fault_name`, `intro_fault_name`, `fault_category` (tùy chọn) và toàn bộ `List Events` trong `email_message.parsed` (đặc tả D34); `intro_fault_name` chỉ dùng **dự phòng** cho `fault_name` khi dòng đầu `Problem` trống (thư eKYC/CRM khác mẫu không bắt buộc khớp) | CC-03, CC-04, CC-20 |
| Thông điệp thiết bị và ghi chú | Tách nội dung ô `Problem` theo xuống dòng (`\r\n`, `\r`, `\n` hoặc thẻ ngắt dòng HTML). Dòng đầu là thông điệp thiết bị (thư tự động) hoặc tên lỗi người nhập (đồng thời là đầu vào lọc loại lỗi cần duyệt **D10**); các dòng sau là ghi chú. **Không tách theo dấu phẩy** | CC-03, CC-05 |
| Mã sự cố | Lấy từ ô `Reference number`; khớp regex linh hoạt `^[A-Z]{1,4}\d{10,16}$` (bao quát cả định dạng hiện hành `INC` + 14 chữ số và định dạng cũ 13–16 chữ số) | CC-03, CC-05, CC-20 |
| Terminal No. | Lấy từ ô `ATM ID`; chuỗi 8 chữ số, **giữ số 0 đứng đầu** (ví dụ giả lập `00000000`), không ép kiểu số | CC-03, CC-05 |
| Tower | **Bắt buộc cho cả VTM, CDM, CRS**. Đọc **từ đầu tiên** của ô `Tower` khớp `left\|right` (không phân biệt hoa thường) → `LEFT`/`RIGHT`; phần chữ còn lại đưa vào `tower_note` (không bỏ). Nếu ô trống hoặc không có `LEFT`/`RIGHT` → dùng luật dự phòng **`tower_v1`** và gắn cờ **`tower_inferred = true`**: (1) đoạn ghi chú cuối bắt đầu bằng `Left`/`Right` → lấy giá trị đó; (2) khớp bộ từ khóa module tiền và EPP/Encryptor (không phân biệt hoa thường; xét dòng đầu `Problem` và các dòng ghi chú): `dispenser`, `deposit`, `acceptor`, `cash`, `cdm`, `crm`, `shutter`, `tiền`, `kẹt tiền`, `kén tiền`, `note`, `epp`, `encryptor` → `RIGHT`, còn lại (Receipt Printer, Lost Communications, Cam Face ID, DVR, Card Reader…) → `LEFT` | CC-04, CC-05, CC-20 |
| Người liên hệ | Lấy từ ô `Contact` (**2–4 dòng**), tách từng dòng theo mẫu `Tên - SĐT - email` (SĐT có thể là `N/A`; có cả hộp thư nhóm DVKH, HUB). **Liên hệ chính** điền vào ticket là dòng đầu tiên có số điện thoại hợp lệ (bỏ qua dòng `N/A`; **tạm định nghĩa** SĐT hợp lệ là dãy 9–11 chữ số bắt đầu bằng `0`, khớp 70/70 thư mẫu; siết lại trước GĐ2: chỉ xét cột SĐT, chấp nhận dấu cách/chấm và `+84`); toàn bộ danh sách lưu trong `email_message.parsed` để hiển thị trên ticket. Dự phòng theo mục 8 khi ô trống hoặc không có SĐT hợp lệ | CC-03, CC-05 |
| Giờ gọi vào (Call-in) | **Giờ Gmail nhận thư** (`internalDate`), không phải `Start Date`. Lưu riêng cả `Start Date` và header `Date` | CC-03, CC-05, CC-20 |
| Mức lỗi | **Mức lỗi do ngân hàng quyết định:** mặc định `Normal` khi tạo tự động; KTV, `TEAM_LEAD`, `COORD` đổi được mức lỗi (nâng hoặc hạ) khi ngân hàng báo, mỗi lần đổi ghi nhật ký (đặc tả D24) | CC-05 |
| Loại dịch vụ | Mặc định `Corrective Maintenance` | CC-05 |

---

## 7. Chuẩn hóa và khớp thiết bị

1. **Khóa khớp:** Terminal No. so khớp **chuỗi chính xác** sau khi bỏ khoảng trắng. Không bỏ số 0 đứng đầu (ví dụ `00000000`). Hệ thống tra thiết bị theo cặp **(loại mã, mã)** với loại mã `1` = Equipment S/N, `2` = Terminal No. và lưu lại loại mã đã dùng để khớp (căn cứ: CC-05, CC-16, CC-17).
2. **Kết quả:**
   - Đúng 1 thiết bị → tiếp tục (căn cứ: CC-05).
   - 0 thiết bị → hàng đợi tay, lý do `KHONG_TIM_THAY_THIET_BI`.
   - Nhiều thiết bị → hàng đợi tay, lý do `NHIEU_THIET_BI` (căn cứ: CC-05, CC-17).
3. **Dự phòng S/N:** thư gốc TMS **không có số S/N thiết bị** (căn cứ: CC-03), nên không có đường khớp dự phòng theo S/N cho mẫu TPBank; giữ cơ chế khớp S/N trong thiết kế để dùng cho khách hàng khác nếu thư của họ có S/N.
4. **Loại máy** so sánh không phân biệt hoa thường (ví dụ `I60XL` và `I60Xl`; căn cứ: CC-05, CC-17).
5. **Thiết bị ngừng phục vụ** hoặc trống trạng thái vẫn tạo ticket nhưng gắn cờ cảnh báo để điều phối viên kiểm tra (căn cứ: CC-17).
6. **Chất lượng danh mục thiết bị:** kiểm tra định kỳ để cảnh báo Terminal No. trùng, trống hoặc sai định dạng chuẩn (căn cứ: CC-17).

---

## 8. Làm giàu dữ liệu ticket

| Trường ticket | Lấy từ | Căn cứ |
|---|---|---|
| Khách hàng, chi nhánh, địa chỉ, trạm dịch vụ, loại máy, bảo hành | Thiết bị đã khớp (chi nhánh còn trống thì điều phối viên bổ sung trên ticket theo đặc tả D56, không sửa danh mục máy) — **trạm dịch vụ luôn lấy từ danh mục thiết bị, không suy từ nhãn trong `ATM NAME`** (ví dụ nhãn `NTG` — Nha Trang thuộc trạm Miền Trung/Đà Nẵng, không tương ứng 1-1 với tên trạm) | CC-04, CC-05, CC-17 |
| SLA | Mức SLA (`sla_level_id`) **của thiết bị**; thiết bị chưa có mức SLA thì vẫn tạo ticket, không tự tính hạn, báo điều phối viên (đặc tả D56) | CC-05 |
| Giờ cam kết SLA | Theo mức SLA; **giờ xử lý và TAT đổi khi phải thay linh kiện** (ví dụ cùng một mức: 4/4/8 giờ nếu không thay, 4/14/18 giờ nếu thay) → bộ tính SLA phải biết ticket có dùng linh kiện; công thức ở mục 8.1; ánh xạ từng mức hợp đồng **[Cần xác nhận]** | CC-15 |
| Người liên hệ, số điện thoại | **Liên hệ chính** (`contact_name`, `contact_phone`) lấy **dòng đầu tiên có số điện thoại** trong ô `Contact` của thư gốc (bỏ qua dòng `N/A`); toàn bộ danh sách 2–4 dòng lưu trong `email_message.parsed` và hiển thị trên ticket. Nếu ô `Contact` trống hoặc mọi dòng đều `N/A` → người liên hệ của **ticket gần nhất cùng thiết bị** → danh bạ gắn theo thiết bị; nếu vẫn không có → vẫn tạo ticket, để trống và gắn cờ cảnh báo thiếu liên hệ. **Với máy CRS:** do chưa có lịch sử ticket cũ làm nguồn dự phòng khi ô `Contact` ghi `N/A`, cần **nhập danh bạ liên hệ chi nhánh gắn theo máy CRS trước khi bật tự động** | CC-05 |
| Chuẩn hóa chuỗi | Cắt khoảng trắng đầu/cuối, bỏ dấu `'` thừa đứng đầu tên | CC-13, CC-16 |
| Kỹ sư | Để trống; bản đầu điều phối viên/trưởng nhóm giao tay (đặc tả D21), luật tự gán theo trạm để GĐ5 | CC-01 |

---

### 8.1 Bộ tính SLA (tóm tắt)

Hệ thống tự tính các chỉ tiêu SLA từ các mốc thời gian hiệu lực của ticket và lưu kết quả kèm phiên bản quy tắc (chỉ tiêu chưa có mốc kết thúc lưu `NULL`, `qualified = NULL` khi chưa hoàn tất); báo cáo tháng chỉ cộng các kết quả đã lưu (nguồn chính ở mục 5.6 và 5.9 của [đặc tả hệ thống](../dac-ta-he-thong-vpm.md); căn cứ: CC-15).

| Chỉ tiêu | Công thức |
|---|---|
| Lịch làm việc | Mặc định thứ 2–6 08:30–18:00; thứ 7 08:30–12:00; Chủ nhật nghỉ; múi giờ `+07:00`; ngày lễ khai trên từng lịch và chỉ áp dụng cho lịch đó (đặc tả D55), danh sách ngày lễ theo hợp đồng **[Cần xác nhận]**; lịch được chọn theo thứ tự khách hàng + trạm → khách hàng → trạm → mặc định (D50) |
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
| Cùng thư được chuyển tiếp hoặc gửi lại cùng `Message-ID` | Bỏ qua theo **`Message-ID`** của thư gốc (khóa phụ `rfc_message_id`) | CC-19 |
| Thư `Assigned` (hoặc `In Progress`) với **mã INC mới**, dòng đầu `Problem` khớp **danh sách loại lỗi cần duyệt D10 (`customer_config.d10_review_rules`)** | **Không tự tạo ticket.** Đưa vào hàng đợi xử lý tay với lý do **`LOAI_LOI_CAN_DUYET`** (ở chế độ `HO_TRO`, `TU_DONG`; ở `CHAY_THU` chỉ ghi nhánh dự kiến); điều phối viên chọn tạo ticket hoặc bỏ qua. Cấu hình duy nhất tại `customer_config` theo khách hàng dạng `{ "match": "prefix" \| "contains", "pattern": "..." }` không phân biệt hoa thường (khởi tạo: `prefix` `"Laser Printer"` và `contains` `"Open slow transaction"`; có thể điều chỉnh sau không sửa mã) | Quyết định **D10**; CC-06, CC-08, CC-20 |
| Thư `Assigned` (hoặc `In Progress`) với **mã INC mới** (không thuộc D10) | Tạo ticket mới theo quy trình chuẩn | CC-06, CC-08 |
| Thư cùng **mã INC đã có ticket**, `Step` là `Assigned` hoặc `In Progress` (**TMS gửi lại / tái diễn**) | **Không tạo ticket mới.** **(1) Ticket đã khóa** (`APPROVAL`, `SUCCESS` hoặc `DISCARD`) → **không sửa dữ liệu ticket đã khóa**; vẫn gắn thư vào ticket, trạng thái thư `DA_CAP_NHAT_TICKET`, hiển thị nhãn **"TMS gửi lại sau khi đóng"** và **thông báo điều phối viên** tự quyết (tạo ticket mới tay nếu cần). **(2) Ticket đang mở** (kể cả `REJECTED`) → **so sánh `Problem` và `Tower` của thư mới với thư giao TMS gần nhất của cùng mã `INC`** (lấy từ `email_message.parsed`, không so với chuỗi đã ghép nối trên `ticket.fault_description` để tránh nối lặp khi lần gửi lại thứ 3 giống lần 2): **(a) Có thay đổi** (hoặc thư giao có `header_date` sau thư `Close` của ticket) → **cập nhật ticket**: nếu `Problem` đổi thì nối thêm đoạn `\n--- [TMS gửi lại lúc YYYY-MM-DD HH:mm] ---\n<nội dung Problem mới>` vào `ticket.fault_description` (giữ nguyên `fault_description_original`); nếu `Tower` đổi thì cập nhật `Tower`/`tower_note` (**trừ trường hợp thư gửi lại có ô `Tower` trống hoặc suy luận `tower_inferred = true` thì không ghi đè `tower` đã xác định rõ `tower_inferred = false` trước đó**); tăng `tms_resend_count`, cập nhật `tms_step_raw`, gắn dấu **"TMS gửi lại / lỗi tái diễn"** — riêng khi ticket đã có `tms_closed_at` và `header_date` của thư giao mới hơn thư `Close` thì đổi nhãn hiển thị trên ticket thành **"TMS gửi lại sau khi đóng"** (vẫn giữ nguyên `tms_closed_at` lần đầu trong dữ liệu/lịch sử; đồng thời đặt `tms_close_ignored = true`: không nhắc `Close`, bỏ khỏi danh sách chưa gọi, đặc tả D8; nhắc `Close` đã phát trước đó giữ nguyên, không phát thêm) — **thông báo kỹ thuật viên phụ trách** (và điều phối viên nếu chưa giao), trạng thái thư `DA_CAP_NHAT_TICKET`; nếu trường sẽ đổi thuộc nội dung đã ký (mô tả lỗi, `Tower`) và bản nội dung hiện tại đang có chữ ký còn hiệu lực thì **không tự ghi đè** (đặc tả D8): lưu thư (`DA_CAP_NHAT_TICKET`), gắn nhãn, báo `COORD` và đặt thư làm thư chờ (`ticket.tms_resend_pending_email_id`); thư gửi lại đổi trường đã ký đến lúc còn thư chờ mà bản hiện tại vẫn còn chữ ký hiệu lực thì **thư mới nhất thay thư chờ** (đã mất hết chữ ký thì thư mới tự cập nhật ticket, thư chờ cũ tự đóng vì đã bị thay, đặc tả D8), thư cũ vẫn lưu để tra, không áp dụng dồn; thư mới nhất có `Problem`, `Tower` không khác **mốc đã áp dụng** (đặc tả D8: giá trị nguồn TMS gần nhất đã thực sự ghi vào ticket, gồm cả lần tự cập nhật khi chưa ký) thì **tự đóng "không đổi"** cùng thư chờ trước đó, không báo `COORD` quyết, không tạo bản, thư vẫn lưu (`DA_CAP_NHAT_TICKET`); `COORD`/`ADMIN` đúng phạm vi trạm bấm áp dụng (kèm `email_id` đúng thư chờ hiện tại, thư cũ hoặc đã đóng bị từ chối) thì mới cập nhật theo **đủ nội dung thư chờ so với mốc đã áp dụng**, rồi xét chữ ký tại thời điểm quyết định: bản hiện tại còn chữ ký hiệu lực thì tạo đúng một bản mới theo D7 (vô hiệu các chữ ký của bản cũ, KTV ký lại), không còn (ví dụ sau `REJECTED → ASSIGN`) thì cập nhật như bình thường, không tạo bản; không áp dụng thì giữ bản hiện tại, thư vẫn lưu để tra; còn thư chờ thì ticket không gửi duyệt được; Áp dụng/Giữ chỉ trước `APPROVAL`, ticket sang `SUCCESS`/`DISCARD` thì thư chờ tự đóng "không áp dụng"; **(b) Không đổi cả `Problem` lẫn `Tower`** (và không sau thư `Close`) → chỉ ghi log, gắn vào ticket cũ, trạng thái thư `TRUNG` (bỏ trùng thật) | Quyết định **D8**; CC-03, CC-06, CC-20 |
| Thư `Arrived` với **mã INC đã có ticket** | Đi thẳng bước tra ticket theo `(customer_id, reference_no)` (không qua khớp thiết bị ⑤⑥). Gắn thư vào ticket (`DA_CAP_NHAT_TICKET`), ghi `ticket.tms_arrived_at = email_message.received_at` của thư `Arrived` đầu tiên, cập nhật `tms_step_raw`, hiển thị nhãn **"TMS báo Arrived lúc …"** trên ticket; **không gửi thông báo**; **không đổi trạng thái và không đổi `arrive_time`** của ticket (quyết định **D11**) | Quyết định **D11**; CC-06, CC-20 |
| Thư `Pending Arrival` với **mã INC đã có ticket** | Đi thẳng bước tra ticket theo `(customer_id, reference_no)`. Gắn thư vào ticket (`DA_CAP_NHAT_TICKET`), ghi `ticket.tms_pending_arrival_at = email_message.received_at` (lần đầu), cập nhật `tms_step_raw`, hiển thị nhãn **"Ngân hàng nhắc KTV chưa đến lúc …"**; **thông báo điều phối viên** (và KTV phụ trách nếu đã giao) *"Ngân hàng nhắc KTV chưa đến"* **trừ khi** ticket đã ở `ARRIVED` hoặc trạng thái sau đó (khi đó chỉ ghi nhật ký); **không đổi trạng thái ticket** (quyết định **D11**; độc lập với cảnh báo sớm nội bộ ở mốc 3 giờ của hệ thống VPM theo quyết định **D17** của đặc tả) | Quyết định **D11, D17**; CC-06, CC-20 |
| Thư `Close` với **mã INC đã có ticket** | Đi thẳng bước tra ticket theo `(customer_id, reference_no)`. **Không đổi trạng thái ticket, không tự đóng** (quyết định **D8, D11, D13**). Ghi `tms_closed_at = email_message.received_at` (`internalDate` Gmail của thư `Close` đầu tiên; thư `Close` sau của cùng mã chỉ ghi log), cập nhật `tms_step_raw`, gắn thư vào ticket (`DA_CAP_NHAT_TICKET`); hiện nhãn **"TMS đã đóng lúc …"** trên ticket (nếu chưa có thư giao gửi lại mới hơn). Nhắc xác nhận theo tình huống ticket lúc nhận `Close` (quyết định **D13** của đặc tả): **(1) Đã giao KTV, chưa `ARRIVED`** → thông báo **KTV phụ trách** kèm nút *"Gọi chi nhánh"* và yêu cầu ghi kết quả gọi (`MAY_DA_HOAT_DONG`, `VAN_LOI`, `KHONG_LIEN_LAC_DUOC` kèm ghi chú vào `close_call_result`, `close_call_at`, `close_call_by`); **(2) Chưa giao KTV (`NEW`)** → thông báo **Trưởng nhóm (`TEAM_LEAD`)** của trạm (nếu trạm chưa chia nhóm → `COORD`); **(3) Từ `ARRIVED` trở đi** → **không nhắc**, chỉ hiện nhãn *"TMS đã đóng lúc …"*. Không tự hủy chuyến hay đóng ticket (chờ TPBank trả lời ở đặc tả mục 16.2 dòng 14) | Quyết định **D8, D11, D13**; CC-06, CC-07, CC-20 |
| Thư `Arrived`, `Pending Arrival` hoặc `Close` nhưng **chưa có ticket** theo `(customer_id, reference_no)` | **Không tạo ticket**, không vào hàng đợi xử lý tay: trạng thái thư **`TMS_KHONG_KHOP`**, hiện trong danh sách **"Thư TMS không khớp ticket"** để điều phối viên xem (loại `TMS_KHONG_KHOP` khỏi cảnh báo lặp 24 giờ). Nếu thư giao (`Assigned`/`In Progress`) cùng mã INC đến sau (lệch thứ tự) → tạo ticket như thường, gắn sẵn các mốc tương ứng đã có (`tms_closed_at` / `tms_arrived_at` / `tms_pending_arrival_at`), đồng thời gán `ticket_id` và chuyển các thư `TMS_KHONG_KHOP` trước đó của mã INC này sang `DA_CAP_NHAT_TICKET` (nếu `header_date` của thư giao mới hơn thư `Close` thì hiện nhãn **"TMS gửi lại sau khi đóng"**) | Quyết định **D8, D11**; CC-03, CC-06, CC-07, CC-20 |
| **Ghép muộn:** thư `Close` (hoặc `Arrived`, `Pending Arrival`) đến trước thư giao rồi được ghép lúc tạo ticket; hoặc thư bước phụ gắn chờ đến sau thư giao đầu trong lúc thư giao đầu ở `CHO_XAC_NHAN`/`HANG_DOI_TAY` | Phạm vi gom gồm cả hai thứ tự đến. Giữ mốc `Close` nhận đầu tiên (`tms_closed_at`). **Sau khi gom hết các thư liên quan của mã INC**, nhắc **tối đa một lần cho mỗi ticket, mỗi lần gom** (không tách theo loại thư hay `Message-ID`), nội dung theo trạng thái hiện tại của ticket, đúng quy tắc nhắc có sẵn của từng bước (`Close` theo D13 như dòng `Close` ở trên; `Pending Arrival` theo D11; `Arrived` không nhắc). Chỉ loại **đủ tư cách nhắc** mới vào nội dung: `Close` phải **không có thư giao việc gửi mới hơn thư `Close` theo `header_date`** (có thì đặt `tms_close_ignored = true`, chỉ hiện nhãn, không nhắc, không vào danh sách chưa gọi; thư `Close` sau của cùng mã chỉ ghi log); `Pending Arrival` đủ tư cách khi ticket chưa `ARRIVED` (D11). Cả hai loại cùng đủ tư cách thì **gộp một lần nhắc**, người nhận là hợp người nhận của các loại đủ tư cách. Chống nhắc lặp: mỗi lần nhắc ghi `notification_log` kèm `source_email_ids` (các `email_message.id` thư nguồn); thư đã nằm trong một lần nhắc thì không nhắc lại, nên chạy lại cùng lô (cùng Gmail message id hoặc `Message-ID`) không phát thêm nhắc | Quyết định **D57**, **D8, D11, D13**; CC-06, CC-07 |
| Ô `Step` là `Opening` hoặc giá trị khác ngoài 5 bước chuẩn | Đưa vào hàng đợi xử lý tay với lý do **`BUOC_TMS_LA`** (cả khi đã có hoặc chưa có ticket cùng mã INC) | CC-06 |
| **Mã sự cố mới** nhưng cùng máy đang có ticket mở | Mặc định **tạo ticket mới** (để SLA tính đúng từng sự cố) và **gắn cờ "máy đang có ticket mở"** (`MAY_DANG_CO_TICKET_MO`) + liên kết hai ticket cho điều phối viên | Quyết định **D6**; CC-12 |
| **Cảnh báo lặp của cùng máy** (cùng thiết bị trong cửa sổ 24 giờ, mã sự cố khác nhau, bất kể cùng hay khác lỗi) | Kiểm tra cùng **thiết bị** có ticket mang mã sự cố `INC` khác trong cửa sổ thời gian cấu hình được (mặc định **24 giờ**, tham số cấu hình, quyết định D20 của đặc tả; **mốc so sánh là `fault_start_time`**, dự phòng `call_in_time` khi ticket tạo tay không có `fault_start_time`; loại trừ thư `TMS_KHONG_KHOP`), **bất kể cùng hay khác dòng đầu `Problem`** → **gắn cờ nghi trùng** (`CANH_BAO_LAP`) và để điều phối viên quyết định, không tự hủy. Việc trùng dòng đầu `Problem` chỉ là thông tin phụ hiển thị (tương ứng `repeat_24h_same_problem` trong `docs/test-emails/expected.json`); theo dõi máy hay hỏng dài hạn dùng báo cáo D16 | Quyết định **D6, D20**; CC-12, CC-21 |

Khóa duy nhất trong CSDL: `(customer_id, reference_no)` trên bảng ticket; `gmail_message_id` trên bảng thư. Hai khách khác nhau có thể trùng mã sự cố và có hai ticket riêng; cùng khách, cùng mã, khác `Message-ID` thì đi qua các dòng D8 ở trên (quyết định D57).

---

## 10. Chế độ vận hành và chạy thử

| Chế độ | Hành vi | Dùng khi |
|---|---|---|
| `OFF` | Chỉ thu nhận và lưu thư | Bảo trì |
| `CHAY_THU` | Thu nhận, phân tích, khớp thiết bị, ghi **kết quả dự kiến**; **không tạo ticket** | Giai đoạn chạy thử, đối chiếu trước khi vận hành thật |
| `HO_TRO` | Ghi **đề xuất ticket** để điều phối viên xác nhận một chạm; chỉ khi xác nhận mới tạo ticket thật | Sau chạy thử, trước tự động |
| `TU_DONG` | Tạo ticket thật; thư lỗi vào hàng đợi tay | Vận hành chính thức |

Chế độ đặt **theo từng mẫu** (theo khách hàng), không phải cho toàn hệ thống.

**Trạng thái cuối của thư theo chế độ** (cột `state` của `email_message`):

| Chế độ | Trạng thái cuối khi phân tích thành công | Ghi chú |
|---|---|---|
| `OFF` | `MOI` | Kiểm tra ngay sau bước chọn mẫu theo header (bước ④a, trước khi phân tích thân thư); thư chỉ được lưu, khi bật lại chế độ khác sẽ chạy xử lý lại theo khoảng thời gian |
| `CHAY_THU` | `DA_PHAN_TICH` | Kết quả dự kiến (kể cả nhánh vòng đời INC dự kiến, đối chiếu trên các thư đã phân tích mà không ghi bảng `ticket`) nằm trong `parsed`; dùng cho đối chiếu |
| `HO_TRO` | `CHO_XAC_NHAN` → `DA_TAO_TICKET` khi điều phối viên xác nhận, hoặc `BO_QUA` khi từ chối (bắt buộc ghi lý do) | **Không có ticket nháp trong bảng `ticket`**: đề xuất nằm trong `parsed` của thư, chưa sinh mã ticket, chưa tính SLA. Giờ gọi vào của ticket vẫn là giờ nhận thư, không phải giờ xác nhận |
| `TU_DONG` | `DA_TAO_TICKET` | — |

Thư ở `CHO_XAC_NHAN` hiển thị trong hàng đợi (§11) ở nhóm riêng "chờ xác nhận". Mọi thư cùng `(customer_id, reference_no)` (`Assigned`/`In Progress` gửi lại, `Arrived`, `Pending Arrival`, `Close`) đến trong lúc thư giao đầu đang ở **`CHO_XAC_NHAN` hoặc `HANG_DOI_TAY`** (ví dụ `LOAI_LOI_CAN_DUYET`, `KHONG_TIM_THAY_THIET_BI`…) được gắn liên kết chờ theo thư giao đầu và hiển thị cùng nhóm (không tạo bản ghi `CHO_XAC_NHAN`/`HANG_DOI_TAY` trùng thứ hai gây đụng khóa duy nhất khi duyệt). Khi điều phối viên bấm `POST /emails/{id}/create-ticket` (áp dụng cho **cả `CHO_XAC_NHAN` lẫn `HANG_DOI_TAY`**), hệ thống tự động gom và áp dụng đúng quy tắc vòng đời INC cho toàn bộ các thư liên quan cùng `(customer_id, reference_no)` — bao gồm cả các thư `Arrived`/`Pending Arrival`/`Close` đến trước đang ở `TMS_KHONG_KHOP` lẫn các thư đến sau gắn chờ theo thư đầu (`TRUNG` nếu không đổi; `DA_CAP_NHAT_TICKET` kèm cập nhật `Problem`/`Tower` hoặc ghi `tms_arrived_at` / `tms_pending_arrival_at` / `tms_closed_at`; nếu thư đầu bị từ chối `BO_QUA` thì các thư `Arrived`/`Pending Arrival`/`Close` đi kèm chuyển `TMS_KHONG_KHOP` — đặc tả FR-M5-10).

Ở chế độ `TU_DONG` và `HO_TRO` (sau khi xác nhận), thư bỏ trùng thật có trạng thái `TRUNG`, thư gửi lại có thay đổi hoặc thư `Arrived`/`Pending Arrival`/`Close` đã gắn với ticket có trạng thái `DA_CAP_NHAT_TICKET`, thư `Arrived`/`Pending Arrival`/`Close` không có ticket có `TMS_KHONG_KHOP`, thư bị lọc có `BO_QUA`, thư không xử lý được hoặc thuộc danh sách loại lỗi cần duyệt (D10: `LOAI_LOI_CAN_DUYET`) có `HANG_DOI_TAY` hoặc `LOI`. Riêng ở chế độ `OFF`, mọi thư giữ trạng thái `MOI` (chưa phân tích); ở chế độ `CHAY_THU`, thư khớp mẫu giữ trạng thái `DA_PHAN_TICH` và ghi nhánh vòng đời dự kiến (kể cả nhánh dự kiến `LOAI_LOI_CAN_DUYET`) trong `parsed` (không ghi bảng `ticket`).

**Thứ tự chạy thử và chuyển đổi (đặc tả D28):** vì máy **CRS do VPM phân phối** không có trên iService (không có nguy cơ tạo trùng ticket với iService), **chạy thử và bật `TU_DONG` cho nhóm máy CRS trước** (đối chiếu bằng kiểm tra tay của điều phối viên; căn cứ: CC-01, CC-03), rồi mới chuyển **VTM và CDM (máy GRG)** theo từng trạm, **Đà Nẵng đầu tiên** (xem đặc tả D28 và mục 12.2; căn cứ: CC-01).

**Đối chiếu khi chạy thử (cho VTM/CDM, quyết định D39):** trong thời gian chạy song song, **không** đọc thư thông báo của iService (luật lọc bỏ thư từ `VN.iService@grgbanking.com` ngay từ header ở §5 giữ nguyên). Việc đối chiếu (tùy chọn, khi tài khoản VPM trên iService xuất được tệp; nếu không, điều phối viên kiểm tra tay như nhóm CRS) thực hiện bằng cách **nhập tệp Excel/CSV danh sách ticket xuất từ iService** lên màn hình `EM-03` (`POST /emails/compare`). Hệ thống ghép kết quả chạy thử (`DA_PHAN_TICH`) với các dòng trong tệp theo khóa **(Terminal No., Start Date)**, rồi so từng trường có trong tệp: thiết bị, khách hàng, trạm, mức lỗi, loại dịch vụ, người liên hệ (và `tower` chỉ so khi tệp xuất có cột này; bỏ qua `tower` nếu tệp không có). Báo cáo hằng ngày gồm tỷ lệ đúng từng trường, số thư không khớp mẫu, số dòng/thư chỉ một bên có.

**Điều kiện chuyển sang `TU_DONG`** *(tạm theo mặc định cấu hình được, xem đặc tả 16.1 dòng 30)*:
- **Khớp 100%** các trường trên toàn bộ **70 thư mẫu đã ẩn danh** tại [`docs/test-emails/expected.json`](../test-emails/expected.json) (xem §16; căn cứ: CC-03).
- Chạy thử tối thiểu 2 tuần (nhóm VTM/CDM đối chiếu qua nhập tệp Excel/CSV xuất từ iService theo D39; nhóm CRS đối chiếu bằng kiểm tra tay của điều phối viên; căn cứ: CC-01, CC-19).
- Tỷ lệ đúng ≥ 97% cho các trường bắt buộc.
- 0 trùng mã sự cố, 100% thư có trạng thái cuối.

---

## 11. Hàng đợi xử lý tay

**Danh mục mã `reason` theo trạng thái** (mã cố định, tách riêng hai nhóm):
- **Lý do bỏ qua (`state = BO_QUA`):** `RE_FW` (thư trả lời/chuyển tiếp), `NGUOI_GUI_LA` (người gửi ngoài danh sách cho phép, gồm thư iService; tương ứng `NON_TMS_SENDER` trong `expected.json`), `VONG_LAP` (địa chỉ gửi của hệ thống VPM, header `Auto-Submitted`/`X-Autoreply` hoặc tiêu đề `In Progress T\d{12}`/`Đang xử lý T\d{12}`), `TU_CHOI_THU_CONG` (điều phối viên bỏ qua từ hàng đợi / `CHO_XAC_NHAN`).
- **Lý do đưa vào hàng đợi tay (`state = HANG_DOI_TAY`):** `KHONG_KHOP_MAU` (kể cả thư cảnh báo thiết bị có `KPSC` nhưng không có bảng 9 cột), `THIEU_TRUONG_BAT_BUOC` (tối thiểu: thiếu mã sự cố ở mọi bước, hoặc thiếu mã máy ở thư giao `Assigned`/`In Progress`; danh sách đầy đủ chốt ở GĐ2), `BUOC_TMS_LA` (ô `Step` ngoài `Assigned`/`In Progress`/`Arrived`/`Pending Arrival`/`Close`), `LOAI_LOI_CAN_DUYET` (dòng đầu `Problem` khớp `customer_config.d10_review_rules`, khởi tạo `prefix` `"Laser Printer"` và `contains` `"Open slow transaction"` — quyết định D10), `KHONG_TIM_THAY_THIET_BI`, `NHIEU_THIET_BI`, `XAC_THUC_THAT_BAI` (khi bật chặn, `dmarc` khác `pass`), `LOI_HE_THONG`.

Nghi trùng **không** đưa thư vào hàng đợi: ticket vẫn được tạo và chỉ gắn cờ nghi trùng để điều phối viên quyết định (mục 9; quyết định D6 của đặc tả).

**Màn hình**
- Danh sách: giờ nhận, người gửi, tiêu đề, lý do, các trường đã trích được, thời gian chờ.
- Chi tiết: xem thư gốc (văn bản và HTML), các trường gợi ý có thể sửa, chọn thiết bị từ danh sách gợi ý (theo Terminal No. gần đúng, chi nhánh).
- Thao tác: **Tạo ticket**, **Gắn vào ticket có sẵn**, **Bỏ qua** (bắt buộc ghi lý do), **Chạy lại phân tích** (sau khi sửa mẫu hoặc danh mục thiết bị).
- Mọi thao tác ghi nhật ký người làm và thời điểm.

**Cảnh báo:** thư chờ trong hàng đợi quá 15 phút trong giờ làm việc, hoặc hàng đợi vượt 10 thư → báo điều phối viên *(tạm theo mặc định cấu hình được, xem đặc tả 16.1 dòng 29)*.

---

## 12. Mô hình dữ liệu

Tên bảng và cột theo mục 6 của [đặc tả hệ thống](../dac-ta-he-thong-vpm.md); khi khác nhau, đặc tả là chuẩn.

**`email_message`** — mỗi thư một bản ghi
`id, gmail_message_id (duy nhất), rfc_message_id, gmail_thread_id, sender, recipients, subject, received_at (internalDate), header_date, auth_result (SPF/DKIM/DMARC), eml_path, has_attachment, state (MOI | BO_QUA | DA_PHAN_TICH | CHO_XAC_NHAN | HANG_DOI_TAY | TRUNG | DA_CAP_NHAT_TICKET | TMS_KHONG_KHOP | DA_TAO_TICKET | LOI), reason, template_id, template_version, parsed (JSON), ticket_id, retry_count, last_error, created_at, processed_at`

**`email_template`** — mẫu phân tích
`id, customer_id, version, mode (CHAY_THU | HO_TRO | TU_DONG | OFF), condition (JSON), fields (JSON), defaults (JSON), updated_by, updated_at`

**Bổ sung cho bảng `ticket`**
`source (EMAIL | MANUAL | APP | PHONE | SCHEDULED)`, `email_message_id`, `reference_no` (mã sự cố, duy nhất theo khách hàng), `fault_start_time` (ô `Start Date` trong thư gốc), `call_in_time`, `tower` (`LEFT` | `RIGHT`), `tower_note` (phần ghi chú dư từ ô `Tower`), `tower_inferred` (bool, `true` khi suy luận từ `tower_v1`), `tms_step_raw` (nguyên văn ô `Step` mới nhất từ TMS), `tms_arrived_at` (`email_message.received_at` — `internalDate` Gmail của thư `Arrived` đầu tiên từ TMS), `tms_pending_arrival_at` (`email_message.received_at` của thư `Pending Arrival` đầu tiên từ TMS), `tms_closed_at` (`email_message.received_at` của thư `Close` đầu tiên từ TMS, giống quy ước `call_in_time`), `tms_resend_count` (số lần TMS gửi lại cùng mã INC có thay đổi), `dup_flags` (tập hợp, có thể chứa `MAY_DANG_CO_TICKET_MO`, `CANH_BAO_LAP`; rỗng nếu không nghi trùng), `related_ticket_id`.

Một ticket có thể gắn nhiều thư: thư đã tạo ticket (`ticket.email_message_id`) và các thư theo vòng đời INC gắn vào sau (thư gửi lại cập nhật, thư `Arrived`, `Pending Arrival`, `Close`, hoặc thư bỏ trùng thật qua `email_message.ticket_id`, tạo thành chuỗi sự kiện TMS theo ticket mà không cần thêm bảng mới).

**Nhật ký thao tác trên hàng đợi và thay đổi mẫu** — dùng `audit_log`.

---

## 13. Giám sát và vận hành

| Chỉ số | Ngưỡng cảnh báo đề xuất |
|---|---|
| Độ trễ nhận thư → tạo ticket (p50, p99) | p99 > 60 giây hoặc bất kỳ thư nào > 5 phút (căn cứ: CC-01) |
| Không nhận được thư nào trong giờ có thư | > 120 phút trong khung 08h–21h (cảnh báo) và > 4 giờ (nghiêm trọng; căn cứ: CC-01) |
| Tỷ lệ thư vào hàng đợi tay theo mẫu | > 5% trong 1 ngày |
| Gia hạn watch / làm mới token thất bại | Bất kỳ lần nào |
| Thư ở trạng thái `LOI` | Bất kỳ thư nào |

Có công cụ **xử lý lại** theo khoảng thời gian (an toàn nhờ khóa idempotent) và bảng điều khiển theo dõi các chỉ số trên để phát hiện sớm sự cố nghẽn hoặc trễ nhận thư (căn cứ: CC-01).

---

## 14. Bảo mật và dữ liệu cá nhân

- Quyền Gmail tối thiểu (`gmail.modify`); khóa bí mật lưu trong kho bí mật, không trong mã.
- Thư thô chứa **dữ liệu cá nhân của nhân viên ngân hàng** (họ tên, số điện thoại, email trong ô `Contact` và `Cc`) và **thông tin số tiền mặt trong các hộc tiền của máy** (bảng hộc tiền) — cả hai đều là dữ liệu nhạy cảm: lưu **mã hóa**, giới hạn người xem, thời hạn lưu **24 tháng** (tham số cấu hình, đặc tả D29; căn cứ: CC-21), sau đó chỉ giữ metadata và trường đã trích.
- **Bảo vệ các tệp thư gốc (`.eml`, `.mbox`):** các bản xuất hộp thư thực tế chứa dữ liệu nhạy cảm **chưa ẩn danh** gồm họ tên, SĐT, email cá nhân trong cả thư cảnh báo lẫn thư trả lời, bảng tiền mặt và các tệp đính kèm từ luồng thư trả lời/chuyển tiếp (căn cứ: CC-03, CC-19). Tuyệt đối không đưa tệp hộp thư gốc chưa ẩn danh lên kho mã hoặc môi trường dùng chung; chỉ lưu cục bộ có kiểm soát truy cập và bắt buộc ẩn danh đầy đủ trước khi trích lập bộ mẫu kiểm thử.
- **Hạn chế hiển thị dữ liệu tiền mặt:** không đưa bảng hộc tiền vào ticket; khi xem thư gốc trên hàng đợi tay, ẩn mặc định hoặc chỉ cấp quyền xem cho vai trò cần thiết.
- Log hệ thống không ghi nội dung thư; che số điện thoại và email.
- Không mở hay chạy tệp đính kèm.
- Thư thông báo gửi ra chỉ tới danh sách người nhận (`To`, `Cc`) được cấu hình theo khách hàng sau khi VPM và TPBank xác nhận (đặc tả mục 5.7, quyết định D9 và mục 16.1 dòng 10); **không đính kèm** địa chỉ email cá nhân ngoài cấu hình (căn cứ: CC-13).

---

## 15. Thư thông báo gửi ra

Hệ thống VPM tự động gửi thư báo trạng thái cho ngân hàng ở **7 sự kiện vòng đời ticket** ngay từ **GĐ3** (quyết định **D9, D40**; đặc tả mục 5.7 và mục 16.1 dòng 10; căn cứ: CC-13): tạo mới, điều phối (kể cả gửi lại khi điều phối lại sang KTV khác), tạm dừng (chỉ khi bắt đầu, không gửi khi kết thúc tạm dừng), đến nơi, bắt đầu sửa, đã giải quyết và chờ duyệt (kể cả gửi duyệt lại sau `REJECTED`; ticket chưa có mức SLA hiện "Chưa có mức SLA" thay hạn và thời gian còn lại (D56); nội dung thư chờ duyệt chia ba nhánh theo trạng thái ký: đã ký tại chỗ → chờ VPM duyệt, không yêu cầu ký; chưa ký và có chi nhánh → đề nghị ký sau trên app; thiếu chi nhánh → chưa đề nghị ký, theo đặc tả mục 5.7, D7, D56); bảng ánh xạ chi tiết xem mục 5.7 đặc tả. Tiêu đề thư gồm tiêu đề thư cảnh báo gốc kèm trạng thái và mã ticket. Danh sách người nhận cụ thể (`To`, `Cc`) và bật/tắt sự kiện được cấu hình trong `customer_config` theo từng khách hàng và còn chờ TPBank xác nhận; tên miền gửi thư cần được cấu hình đầy đủ SPF, DKIM và DMARC trước khi bật gửi ra ngoài. Để tránh vòng lặp:
- Dùng địa chỉ gửi riêng.
- Gắn header `Auto-Submitted: auto-generated`.
- Bộ lọc nguồn của chính hệ thống luôn bỏ qua địa chỉ gửi này.

---

## 16. Kế hoạch triển khai và kiểm thử

| Giai đoạn | Nội dung | Điều kiện hoàn thành |
|---|---|---|
| 0. Chuẩn bị | Tạo hộp thư riêng, ứng dụng OAuth, bộ lọc Gmail chống Spam; đề nghị ngân hàng **thêm hộp thư này vào danh sách nhận cảnh báo TMS** (căn cứ: CC-03, CC-19) | Hộp thư nhận được thư TMS thật |
| 1. Thu nhận | Watch + quét dự phòng, lọc theo header trước khi tải thân thư nặng, lưu thư thô, nhãn, bảng điều khiển độ trễ | 100% thư được lưu, không trùng, loại trọn thư Re/Fw |
| 2. Phân tích | Mẫu `tpbank-tms` (đọc bảng HTML 9 cột, 5 bước `Step` chuẩn + `Step` nhiều dòng, `Tower` + `tower_note`/`tower_inferred`, mẫu câu mở đầu tổng quát + dạng c, lọc D10 từ `customer_config`), xử lý vòng đời INC, khớp thiết bị, làm giàu; kiểm định tự động trên bộ 70 thư mẫu đã ẩn danh tại `docs/test-emails/` (căn cứ: CC-03) | Khớp 100% toàn bộ 70 thư trong `docs/test-emails/expected.json` và xử lý đúng vòng đời INC |
| 3. Chạy thử | Chế độ `CHAY_THU`: **chạy thử cho máy CRS trước** (đặc tả D28; không xung đột iService, đối chiếu bằng kiểm tra tay của điều phối viên), song song chạy thử VTM/CDM và đối chiếu hằng ngày qua nhập tệp Excel/CSV xuất từ iService trên `EM-03` (D39) | Tiêu chí ở mục 10 |
| 4. Hỗ trợ | Chế độ `HO_TRO` (ưu tiên bật CRS trước, rồi VTM/CDM theo trạm) | Điều phối viên xác nhận ≥ 1 tuần không lỗi nghiêm trọng |
| 5. Tự động | Chế độ `TU_DONG` + hàng đợi tay (**bật CRS trước**, sau đó chuyển VTM/CDM theo từng trạm) | Tiêu chí ở mục 2 |

Các bước 0–5 ở bảng trên là bước triển khai riêng của bộ đọc email, không phải số giai đoạn dự án. Lõi phân tích thư (phần không cần CSDL của bước 2, đo bằng bộ 70 thư mẫu) làm sớm ở đợt mở đầu GĐ1; bước 0–3 thuộc GĐ2 (chưa ghi bảng ticket); bước 4–5 cần bảng ticket nên thuộc GĐ3 (đặc tả mục 5.5.2, phần phân kỳ).

**Kiểm thử**
- **Tiêu chí bàn giao bộ đọc email ([`docs/test-emails/`](../test-emails/README.md)):** cung cấp **70 thư `.eml` đã ẩn danh** (66 thư trích từ thư TMS thực tế đã ẩn danh hoàn toàn và 4 thư tự dựng cho lọc `Re/Fw`, chống vòng lặp iService và `DMARC fail`) cùng kết quả mong đợi [`docs/test-emails/expected.json`](../test-emails/expected.json) và bảng ánh xạ trường tại [`docs/test-emails/README.md`](../test-emails/README.md). Yêu cầu bộ đọc email mới **khớp 100% các trường** trên toàn bộ 70 thư này (căn cứ: CC-03).
- **Kiểm thử đơn vị khớp thiết bị, làm giàu và SLA:** viết kiểm thử đơn vị phủ tra cứu `Terminal No.` (giữ số 0 đầu), kế thừa thông tin thiết bị, luật `tower_v1`, dự phòng liên hệ từ ticket gần nhất/danh bạ thiết bị và bộ tính SLA theo mục 13.2 của đặc tả (căn cứ: CC-05, CC-15).
- Kiểm thử hồi quy: thư thật (gồm cả CRS và VTM/CDM) thu được trong giai đoạn chạy thử được lưu thành bộ mẫu mới sau khi đã ẩn danh đầy đủ.
- Kiểm thử lỗi và ca biên: thư lạ; thư cảnh báo thiết bị có `KPSC` nhưng không có bảng trường 9 cột (`KHONG_KHOP_MAU`); thư `Re:/Fw:/Fwd:/TL:/TR:` (kiểm trước danh sách người gửi → `RE_FW`) có trích bảng TMS (kèm đính kèm nặng — phải bị bỏ qua ở bước header); thư không đạt DMARC (`XAC_THUC_THAT_BAI`); thiếu ô `Start Date`; ô `Step` nhiều dòng (`Assigned`/`In Progress`, `Assigned`/`Pending Arrival`) → chuẩn hóa lấy dòng cuối; giá trị lạ như `Opening` → hàng đợi tay (`BUOC_TMS_LA`); dòng đầu `Problem` khớp quy tắc D10 trong `customer_config` (`prefix` `"Laser Printer"`, `contains` `"Open slow transaction"`) → hàng đợi tay `LOAI_LOI_CAN_DUYET` ở `HO_TRO`/`TU_DONG` (chỉ ghi nhánh dự kiến ở `CHAY_THU`); ô `Tower` trống hoặc lẫn ghi chú (`tower_note`, `tower_inferred = true`); thư gửi lại cùng INC khi ticket đang mở (so sánh với thư giao TMS gần nhất; có đổi và không đổi `Problem`/`Tower`; thư gửi lại có `Tower` trống/suy luận không ghi đè `tower` đã xác định rõ trước đó; gửi lại có `header_date` sau thư `Close` → đổi nhãn thành *"TMS gửi lại sau khi đóng"*, giữ `tms_closed_at` lần đầu) và khi ticket đã khóa ở `APPROVAL`/`SUCCESS`/`DISCARD` (không sửa ticket đã khóa, gắn thư `DA_CAP_NHAT_TICKET`, nhãn *"TMS gửi lại sau khi đóng"*, báo điều phối viên); thư cùng INC đến khi thư giao đầu đang `CHO_XAC_NHAN` hoặc `HANG_DOI_TAY` gắn chờ và tự gom (kể cả `TMS_KHONG_KHOP` đến trước) khi bấm `create-ticket`; thư `Arrived` có ticket (gắn `DA_CAP_NHAT_TICKET`, ghi `tms_arrived_at`, nhãn *"TMS báo Arrived lúc …"*, **không thông báo**, **không đổi trạng thái và không đổi `arrive_time`**) và không có ticket (`TMS_KHONG_KHOP`); thư `Pending Arrival` có ticket khi ticket còn `ASSIGN` (ghi `tms_pending_arrival_at`, nhãn *"Ngân hàng nhắc KTV chưa đến lúc …"*, **có thông báo** điều phối viên/KTV) và khi ticket đã `ARRIVED` hoặc sau đó (**không thông báo**, chỉ ghi mốc/nhật ký), cùng ca không có ticket (`TMS_KHONG_KHOP`); thư `Close` có ticket (ở mọi trạng thái ticket đều không đổi trạng thái; nhắc theo quyết định D13 của đặc tả: đã giao nhưng chưa `ARRIVED` → nhắc KTV phụ trách gọi chi nhánh và ghi `close_call_result`; đang `NEW` → nhắc `TEAM_LEAD`, hoặc `COORD` nếu trạm chưa chia nhóm; từ `ARRIVED` trở đi → không thông báo, chỉ hiện nhãn *"TMS đã đóng lúc …"*) và không có ticket (`TMS_KHONG_KHOP`, không tạo ticket, không vào `HANG_DOI_TAY` kể cả khi `ATM ID` chưa khớp thiết bị); thư `Close` lặp cùng mã; thư `Arrived`/`Pending Arrival`/`Close` đến trước thư giao (khi thư giao đến sau: tạo ticket gắn sẵn các mốc `tms_arrived_at`/`tms_pending_arrival_at`/`tms_closed_at`, gán `ticket_id` và đổi các thư `TMS_KHONG_KHOP` sang `DA_CAP_NHAT_TICKET`); **gửi lại sau `Close` trên ticket đã có (D8: `tms_close_ignored`; nếu đã phát một nhắc `Close` hợp lệ theo D13 thì tích lũy vẫn 1 và phát thêm 0, nếu thư giao mới hơn đã có đủ trước khi xét nhắc thì tích lũy 0; ca T3-09) và thư gửi lại đổi trường đã ký khi ticket có chữ ký (D8: không tự ghi đè; thư chờ mới nhất thay thư chờ trước; áp dụng so với mốc đã áp dụng; thư mới nhất không khác mốc đó thì tự đóng "không đổi"; chặn gửi duyệt khi còn thư chờ; đúng `email_id` và đúng quyền `COORD`/`ADMIN`; ca CK-02)**; **ghép muộn D57** theo các ca T3-01 đến T3-09 ở đặc tả mục 13.3 ví dụ 10, gồm lô dương có nhắc ở lần đầu rồi chạy lại không tăng (đếm theo loại sự kiện, ticket, người nhận trong `notification_log`), lô có `Close` bị loại đi cùng `Pending Arrival` vẫn phải nhắc đúng một lần, ca gộp hai loại thành một nhắc, và ca ghép muộn bị loại → giao KTV → mở app không phát nhắc `Close`; Terminal không có hoặc trùng; thư thông báo iService (phải bị bỏ qua chung trên header cho toàn hộp thư); mất kết nối Gmail; watch hết hạn.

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

Đã chốt (không còn cần quyết định):
- Cảnh báo mới khi máy đang có ticket mở thì **tạo ticket mới và liên kết, không gộp** (quyết định D6 của đặc tả; căn cứ: CC-12).
- `Tower` (`LEFT`/`RIGHT`) **bắt buộc cho cả 3 loại máy VTM, CDM, CRS** (căn cứ: CC-04).
- **Loại lỗi cần điều phối viên duyệt** (khởi tạo: `Laser Printer` và `Open slow transaction`, cấu hình được theo khách hàng) **không tự tạo ticket** mà vào hàng đợi tay `LOAI_LOI_CAN_DUYET` (quyết định D10 của đặc tả; căn cứ: CC-08).
- **Bước TMS không đổi trạng thái và mốc thời gian của ticket** (`arrive_time`, `start_time`, `completion_time`… chỉ do người dùng hệ thống VPM cập nhật; quyết định D11 của đặc tả; căn cứ: CC-06).

**Thông tin còn thiếu và việc cần bên ngoài**
1. **✔ Đã hoàn tất bộ 70 thư mẫu đã ẩn danh đủ 3 dòng máy VTM, CDM, CRS (09/12/2026; căn cứ: CC-03, CC-04, CC-06, CC-20):** sẵn sàng tại [`docs/test-emails/`](../test-emails/README.md) kèm `expected.json` (khớp đặc tả mục 16.2 dòng 13); chỉ cần ẩn danh bổ sung nếu trích thêm mẫu mới trong quá trình chạy thử.
2. **IT VPM cấu hình lại đầy đủ bản ghi SPF/DKIM/DMARC cho tên miền gửi thư riêng của VPM** để tránh thư VPM gửi đi và thư thông báo trạng thái gửi ngân hàng bị xếp vào Spam (không ảnh hưởng bộ đọc email; đặc tả mục 16.2 dòng 12; căn cứ: CC-13).
3. **Danh sách hộp thư nhận cảnh báo của VPM** và **danh bạ liên hệ chi nhánh gắn theo máy CRS** (phục vụ bật tự động cho CRS; đặc tả mục 16.2 dòng 11; VPM hiện chưa có công cụ xử lý ticket CRS nên chạy thử CRS đối chiếu bằng kiểm tra tay của điều phối viên, đặc tả mục 16.2 dòng 1; căn cứ: CC-03, CC-05, CC-19).
4. Ý nghĩa các mã phân loại cũ trong dữ liệu lịch sử nếu cần nhập dữ liệu cũ khi chuyển đổi (đặc tả mục 16.2 dòng 5; căn cứ: CC-16).
5. Giờ cam kết SLA theo hợp đồng cho từng mức SLA (giờ phản hồi / xử lý / TAT, kể cả khi có thay linh kiện), quy tắc ngoại lệ của chỉ tiêu Feedback trên 30 phút và danh sách ngày lễ để khai trên từng lịch làm việc (cách áp dụng đã chốt ở D55) (mục 8.1; đặc tả mục 16.2 dòng 2–4; căn cứ: CC-15).
