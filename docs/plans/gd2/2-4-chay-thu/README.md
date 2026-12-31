# GĐ2 đợt 2.4 – Chạy thử bộ đọc thư: phần chung

> **Trạng thái:** bản trình chủ dự án duyệt, chưa làm mã. Theo dõi ở #405. Đối chiếu mã ở `dev` `767d824`. Chi tiết từng task viết sau, khi mã mà task đó cần đã vào `dev` ([ba tầng kế hoạch](../../README.md#ba-tầng-kế-hoạch)).

**Mục tiêu:** cho hệ thống đọc thư thật ít nhất 2 tuần ở chế độ `CHAY_THU` (không tạo ticket), đo được từng tiêu chí nghiệm thu bằng số, và kết luận bộ đọc thư đã đủ tin để GĐ3 bật tạo ticket hay chưa.

**Căn cứ:** đặc tả 12.2 (bước 1, 2), 13.4 dòng GĐ2, 16.1 dòng 30, 11.4, FR-M5-09, 12, D28, D39, D63; thiết kế [bo-doc-email.md](../../../thiet-ke/bo-doc-email.md) §2, §4.1, §10, §13.

## Xong đợt khi

Có một khoảng **14 ngày liền nhau** đạt đủ các dòng dưới, và chủ dự án ký kết luận ở biên bản chạy thử.

| # | Tiêu chí | Đo bằng |
|---|---|---|
| 1 | Từng trường bắt buộc đúng từ 97%, tính riêng CRS, VTM, CDM | Kiểm tay ở `EM-03` (đã có). VTM, CDM thêm đối chiếu tệp iService nếu xuất được (Task 08 của đợt 2.3) |
| 2 | 0 mã sự cố bị dự kiến tạo hai ticket | Báo cáo chạy thử (Task 02) |
| 3 | Mọi thư có trạng thái cuối, và không sót thư nào so với hộp thư | Báo cáo chạy thử (Task 02); lệnh đối soát hộp thư (Task 03) |
| 4 | Độ trễ p99 từ lúc hộp thư nhận tới lúc có kết quả không quá 60 giây | Báo cáo chạy thử (Task 02) |
| 5 | 70/70 thư mẫu, CI xanh ở đúng bản đang chạy | CI |

**Không làm:** chế độ `HO_TRO`, `TU_DONG`; bảng `ticket`; gửi thư cho ngân hàng; đẩy thông báo; cách bật chế độ theo dòng máy và trạm (R6 của thiết kế §17, chốt trước GĐ3); nối hộp thư, nhập tệp iService, máy chủ và sao lưu tự động (vẫn thuộc đợt 2.3).

## Quyền và dữ liệu thay đổi

- **Quyền:** không thêm hay bớt quyền của vai trò nào. Thêm một API chỉ đọc `GET /emails/trial-report`, dùng đúng quyền của màn giám sát `EM-05` hiện nay (`email_template.manage`, chỉ `ADMIN`).
- **Dữ liệu:** không thêm bảng, cột, migration. Báo cáo chỉ trả số đếm, không trả nội dung thư, địa chỉ thư hay tên người.
- **Dữ liệu thật:** từ ngày chạy thử, máy chủ chứa thư thật của ngân hàng. Thư thật, ảnh màn hình có nội dung thư và số liệu từng máy không đưa vào kho, issue hay PR. Biên bản trong kho chỉ có số tổng.

## Quyết định kỹ thuật

| # | Quyết định | Vì sao |
|---|---|---|
| K1 | Nghỉ giữa hai lượt quét giảm từ 60 xuống **20 giây**. Khi lỗi liên tiếp vẫn nghỉ 1, 2, 4, 5 phút như cũ | Thư đến ngay sau một lượt phải chờ trọn khoảng nghỉ. Nghỉ 60 giây thì riêng phần chờ đã tới sát 60 giây, cộng thời gian tải và xử lý là vượt, nên tiêu chí 4 gần như chắc chắn không đạt. Đây là tính từ mã, chưa đo trên hộp thư thật |
| K2 | Tiêu chí 4 tính trên mọi thư nhận trong khoảng ngày, trừ thư `BO_QUA`, theo cách của `EM-05` (`first_processed_at` trừ `received_at`). Không loại thư đến lúc hệ thống ngừng | Loại tay thì con số mất nghĩa. Ngày có sự cố làm hỏng số thì chọn 14 ngày khác |
| K3 | "Trùng" là có từ hai thư nhánh `TAO_MOI` cùng `(customer_id, reference_no)` | Đúng khóa ticket của GĐ3. Đọc sai mã sự cố thì tiêu chí này không bắt được, tiêu chí 1 bắt |
| K4 | Đối soát hộp thư là **lệnh chạy tay** trên máy chủ, không phải API hay lịch nền | Chỉ dùng trong chạy thử và sau khi phục hồi CSDL; không cần lưu kết quả vào bảng |
| K5 | Không thêm thư viện | Chỉ là truy vấn tổng hợp và một lệnh đọc nguồn thư đã có |

**Ảnh hưởng đến hệ thống:** quét dày hơn làm tăng số lần hỏi hộp thư và số lần ghi bảng `mail_source_state` khoảng ba lần, từ 1 lên 3 lần mỗi phút. Hạn mức của dịch vụ hộp thư chưa kiểm vì chưa chốt dịch vụ; Task 07 của đợt 2.3 phải kiểm con số 20 giây với dịch vụ được chọn. Báo cáo quét tối đa 31 ngày thư mỗi lần gọi, dùng chỉ mục `(received_at, id)` đã có. Không thêm tiến trình hay kết nối CSDL.

## Hợp đồng dùng chung

### Báo cáo chạy thử (Task 02)

`GET /emails/trial-report?from=&to=`: ngày theo giờ `+07:00`, tính cả hai đầu, bắt buộc cả hai, tối đa 31 ngày. Sai thì `400 VALIDATION_FAILED` như các API cùng nhóm.

```ts
export interface EmailTrialNumbersDto {
  received: number;               // mọi thư nhận trong khoảng
  skipped: number;                // BO_QUA
  queued: number;                 // đang HANG_DOI_TAY
  /** MOI (mẫu không OFF) hoặc LOI, nhận trước lúc xem hơn 1 giờ. */
  without_final_state: number;
  delay_ms: { sample: number; p50: number | null; p99: number | null; max: number | null };
  /** Thư chưa từng có kết quả: không nằm trong mẫu tính độ trễ nên phải hiện cạnh p99. */
  never_processed: number;
}
export interface EmailTrialReportDto {
  generated_at: string;           // +07:00
  from: string; to: string;       // YYYY-MM-DD
  total: EmailTrialNumbersDto;
  days: ({ date: string } & EmailTrialNumbersDto)[];   // đủ mọi ngày, ngày không có thư là 0
  duplicate_incidents: number;    // số cặp (customer_id, reference_no) có từ hai thư TAO_MOI
}
```

`total` tính trên toàn bộ thư của khoảng, không lấy trung bình các ngày. Tỷ lệ đúng từng trường không lặp lại ở đây, vẫn lấy từ `GET /emails/reviews/summary`.

### Đọc lại hộp thư theo khoảng thời gian (Task 07 của đợt 2.3 làm phần nguồn, Task 03 dùng)

```ts
export interface MailSource {
  // … list, settle như hiện nay
  /** Mọi thư hộp thư nhận trong [from, to), kể cả thư đã đọc và thư rác. Không đổi trạng thái đã đọc. */
  listBetween?(from: Date, to: Date): AsyncIterable<SourceMail>;
}
```

Cùng một hàm dùng cho hai việc: đối soát ở đây, và đọc lại thư sau khi phục hồi CSDL (đợt 2.3, mục "Phần còn chờ").

## Mục lục task

| Task | Nội dung | Mức | Cần xong trước | Chờ bên ngoài |
|---|---|---|---|---|
| 01 | Nghỉ 20 giây giữa hai lượt quét; đo độ trễ khi 50 thư đến cùng lúc bằng nguồn giả. Tệp: `mail-sweep.service.ts`, ca T02-06 của đợt 2.3, `bo-doc-email.md` §4, §4.1 | Vừa | – | Không |
| 02 | Báo cáo chạy thử: API ở trên và phần "Chạy thử" trên màn `EM-05`; thêm dòng API vào đặc tả 9.2 | Vừa | – | Không |
| 03 | Lệnh `mail:reconcile --from --to`: đọc hộp thư, in số thư, số đã có, số trùng `Message-ID`, và mã nội bộ của thư thiếu. Không ghi gì, không in địa chỉ hay tiêu đề | Vừa | 2.3 Task 07 | Hộp thư |
| 04 | Hướng dẫn chạy thử và mẫu biên bản (`quy-trinh.md` trong thư mục này) | Tài liệu | 02 | Không |
| 05 | Tập dượt 1 ngày trên máy chủ thật với thư mẫu, rồi mới nối hộp thư thật | Việc vận hành | 01–04, bảng dưới | Máy chủ |
| 06 | Chạy thử, theo dõi hằng ngày, kết luận và báo cáo nghiệm thu | Việc vận hành | 05 | Người kiểm tay |

Task 01, 02 làm song song được, không đụng tệp chung. Task 01, 02, 04 không phải chờ ai nên làm ngay sau khi duyệt.

**Bẫy phải có ca kiểm khi viết chi tiết:**
- Thư đến lúc 23:59:59 và 00:00:00 giờ `+07:00` rơi đúng ngày; giờ UTC lệch ngày là sai.
- `p99` của `total` khác trung bình `p99` các ngày.
- Thư `MOI` của mẫu `OFF` không tính là thiếu trạng thái cuối; thư `LOI_HE_THONG` ở hàng đợi thì có trạng thái cuối.
- 50 thư đến cùng lúc: tiến trình nền làm từng thư một, nên thư cuối chờ lâu nhất. Vượt 60 giây thì Task 01 dừng và báo trưởng nhóm, không tự đổi số luồng.
- Đối soát: thư trùng `Message-ID` không có dòng thư (`TRUNG_RFC`, thiết kế §12.3), phải đếm riêng, không báo là sót.

## Việc phải có trước ngày chạy thử

| Việc | Ở đâu | Ai |
|---|---|---|
| Hộp thư nhận được thư TMS thật; nối hộp thư | 2.3 Task 07 | VPM (IT), rồi đội phát triển |
| Máy chủ, tên miền, kho tệp S3, sao lưu tự động | 2.3 Task 09b | Chủ dự án quyết nơi đặt |
| Danh mục máy thật, CRS trước. Thiếu máy nào thì thư của máy đó vào hàng đợi tay | #80 | Bộ phận phụ trách CRS; VTM, CDM lấy từ iService |
| Danh bạ liên hệ của máy CRS. Thiếu thì vẫn chạy, thư bị gắn cờ thiếu liên hệ | 2.1 | Bộ phận phụ trách CRS |
| Tài khoản, phạm vi trạm cho người kiểm tay | GĐ1 | `ADMIN` |
| Dọn dữ liệu khi mất quyền, tách tài khoản CSDL, bắt bản web cũ tải lại | #367, #332, #348 | Đội phát triển |
| Đối chiếu yêu cầu phần thư và bù ca thiếu | #390, #376 | Đội phát triển |
| Thư của iService luôn bị bỏ, dù mẫu cấu hình thiếu. Đang xếp trước GĐ3, **đề nghị đưa lên trước chạy thử** vì hộp thư thật có các thư này | #402 | Đội phát triển |

## Cách chạy

| Lúc | Việc |
|---|---|
| Ngày tập dượt | Cài đúng bản trên `main`; nạp 70 thư mẫu bằng nguồn đọc tệp, so kết quả; thử tắt mạng, tắt tiến trình nền, xem cảnh báo; sao lưu và phục hồi một lần; xóa sạch dữ liệu thử |
| Ngày bắt đầu | Nối hộp thư, bật `CHAY_THU`. Thư cũ trong hộp trước giờ này không tính vào kỳ |
| Mỗi ngày | Người kiểm: kiểm hết thư giao ở `EM-03`, xử lý hàng đợi `EM-02`. `ADMIN`: xem `EM-05`, chạy đối soát của ngày hôm trước, ghi một dòng vào sổ theo dõi |
| Mỗi tuần | Trưởng nhóm phát triển gom các trường bị chấm sai theo nguyên nhân, sửa một đợt |
| Kết thúc | Báo cáo 14 ngày, biên bản, kết luận ĐẠT hoặc CHƯA ĐẠT cho từng dòng máy |

**Thư thật đọc sai:** dựng lại thành thư mẫu ẩn danh hoàn toàn rồi mới viết ca kiểm và sửa (kế hoạch [GĐ2](../README.md) mục 2). Không dán thư thật vào issue. Không sửa `expected.json` đang có; thêm thư mẫu mới phải được chủ dự án đồng ý (`AGENTS.md` mục 6).

**Dừng chạy thử ngay** khi phát hiện sót thư ở lần đối soát, lộ thông tin ra nhật ký chạy, hoặc người dùng thấy thư ngoài phạm vi trạm của mình. Dừng bằng cách chuyển mẫu sang `OFF`: thư vẫn được nhận và lưu, bật lại thì chạy xử lý lại.

## Câu hỏi chờ chủ dự án

| # | Câu hỏi | Đề xuất |
|---|---|---|
| Q1 | Giữa chừng phải sửa cách đọc thư thì có đếm lại 14 ngày từ đầu không? | Không. Chạy lại toàn bộ thư trong kỳ, kiểm lại những thư có kết quả đổi (hệ thống tự đánh dấu), và sau lần sửa cuối phải còn ít nhất 5 ngày chạy sạch |
| Q2 | Máy CRS ít thư thì bao nhiêu là đủ để kết luận? (đặc tả để ngỏ, "theo khối lượng thực tế") | Ít nhất 30 thư giao CRS đã kiểm. Dưới 34 thư thì chỉ cần sai một thư ở một trường là dưới 97%. Hết 14 ngày chưa đủ thì chạy tiếp, tối đa 4 tuần rồi anh quyết |
| Q3 | CRS và VTM/CDM kết luận chung hay riêng? | Riêng. Chạy cùng lúc, dòng nào đạt trước thì chốt trước; GĐ2 chỉ khép khi cả ba dòng có kết luận |
| Q4 | Trong lúc chạy thử có làm mã GĐ3 không? | Có, để không mất 2–4 tuần. Chỉ việc **bật** `HO_TRO` phải chờ kết luận của Q3 |
| Q5 | Ai kiểm tay, bao lâu phải xong? | Một điều phối viên chính và một người thay; thư ngày nào kiểm xong trong ngày làm việc kế tiếp. Cần anh chỉ định người |
| Q6 | Đưa #402 lên trước chạy thử như bảng trên? | Có, việc nhỏ |

## Giao việc

| Task | Mức | Người viết | Người soát |
|---|---|---|---|
| 01, 02, 03 | Vừa | Worker theo bảng chọn model lúc giao, `high` | Khác họ model với người viết |
| 04 | Tài liệu | Trưởng nhóm | Một lượt đối chiếu với màn hình và lệnh thật |
| 05, 06 | Vận hành | Trưởng nhóm soạn, người của VPM làm trên máy chủ | Chủ dự án ký biên bản |

## Phần chưa kiểm khi viết

- Chưa đo độ trễ thật; con số ở K1 là tính từ khoảng nghỉ trong `mail-sweep.service.ts`.
- Chưa có số thư mỗi ngày của từng dòng máy, nên chưa biết 14 ngày có đủ 30 thư CRS không và người kiểm tốn bao nhiêu thời gian. Biết sau vài ngày đầu.
- Chưa biết hộp thư dùng dịch vụ nào, nên `listBetween` và hạn mức hỏi hộp thư chưa đối chiếu với dịch vụ thật.
