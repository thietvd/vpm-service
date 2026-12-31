# GĐ2 đợt 2.4 – Chạy thử bộ đọc thư: phần chung

> **Trạng thái:** bản trình chủ dự án duyệt, chưa làm mã. Theo dõi ở #405. Đối chiếu mã ở `dev` `e3861d6`. Chi tiết từng task viết sau, khi mã mà task đó cần đã vào `dev` ([ba tầng kế hoạch](../../README.md#ba-tầng-kế-hoạch)).

**Mục tiêu:** cho hệ thống đọc thư thật ít nhất 2 tuần ở chế độ `CHAY_THU` (không tạo ticket), đo được từng tiêu chí nghiệm thu bằng số, và kết luận bộ đọc thư đã đủ tin để GĐ3 bật tạo ticket hay chưa.

**Căn cứ:** đặc tả 12.2 (bước 1, 2), 13.4 dòng GĐ2, 16.1 dòng 21, 28, 30, mục 11, FR-M5-01, 03, 09, 12, D28, D39, D63; các câu Q3, Q5, Q6, Q10 đã chốt ở [đợt 2.3](../2-3-van-hanh-thu/README.md#câu-hỏi-chờ-chủ-dự-án); thiết kế [bo-doc-email.md](../../../thiet-ke/bo-doc-email.md) §2, §4.1, §10, §13.

## Xong đợt khi

Có một khoảng **14 ngày liền nhau** đạt đủ các dòng dưới, và chủ dự án ký kết luận ở biên bản chạy thử.

| # | Tiêu chí | Đo bằng |
|---|---|---|
| 1a | Từng trường bắt buộc đúng từ 97%, tính riêng CRS, VTM, CDM, mỗi dòng đủ số thư tối thiểu (câu Q3), **và đã kiểm hết**: số thư chưa kiểm, số thư phải kiểm lại (`STALE`), số thư có máy chưa gán dòng đều bằng 0 | Kiểm tay ở `EM-03` (đã có), người xem được mọi trạm; số thư có máy chưa gán dòng lấy ở báo cáo chạy thử (`unknown_line`). VTM, CDM thêm đối chiếu tệp iService nếu xuất được (Task 08 của đợt 2.3): dòng chỉ một bên có thì phải giải thích được từng dòng |
| 1b | **Từng dòng máy:** thư giao máy không đọc được không quá 3% tổng số thư giao của dòng đó (câu Q2). Tiêu chí 1a chỉ tính trên thư đã đọc được, nên thiếu dòng này thì máy đọc hỏng nhiều vẫn báo đạt | Danh sách chốt cuối kỳ, cách lập ở dưới |
| 2 | 0 mã sự cố bị dự kiến tạo hai ticket | Báo cáo chạy thử (Task 02) |
| 3 | 100% thư có trạng thái cuối: không còn thư `MOI`, `LOI` nào trong 14 ngày; và không sót thư nào so với hộp thư | Báo cáo chạy thử (Task 02); lệnh đối soát hộp thư (Task 03) |
| 4 | Độ trễ p99 từ lúc hộp thư nhận tới lúc có kết quả không quá 60 giây | Báo cáo chạy thử (Task 02) |
| 5 | 70/70 thư mẫu, CI xanh ở đúng bản đang chạy | CI |

**Cách tính 1b.** Lập một lần khi khép kỳ, theo trạng thái lúc đó, không cộng dồn từ sổ hằng ngày (chạy lại hay bỏ qua thư làm số từng ngày đổi):

1. Lấy mọi thư nhận trong 14 ngày đang ở hàng đợi tay hoặc đã bị người dùng bỏ qua, mỗi thư một dòng theo mã nội bộ (`email_message.id`). Tổng phải bằng `queued + ignored` của báo cáo chạy thử.
2. Người kiểm mở thư gốc, ghi: có phải thư giao không, thuộc dòng máy nào, và nguyên nhân.
3. Thư giao tính là **không đọc được** khi nguyên nhân là `KHONG_KHOP_MAU`, `THIEU_TRUONG_BAT_BUOC`, `BUOC_TMS_LA`, `LOI_HE_THONG`; đọc sai mã máy nên không khớp được máy; hoặc thư TMS thật bị loại oan vì `XAC_THUC_THAT_BAI`. Không tính: thư giả bị chặn đúng, máy thiếu trong danh mục (ghi riêng để bổ sung danh mục). Thư đã bỏ qua mất lý do cũ (`email-action.service.ts` ghi đè), nên phải xem lại thư gốc như trên.
4. Tỷ lệ của một dòng máy = thư không đọc được ÷ (thư đã kiểm ở `EM-03` + thư không đọc được). Không xác định được dòng máy thì tính vào cả ba dòng.

Thư không phải thư giao mà đọc hỏng thì ghi trong biên bản, không vào tỷ lệ.

Hai ngưỡng ở đặc tả 11.4 (bất kỳ thư nào chậm hơn 5 phút; hơn 5% thư vào hàng đợi trong một ngày) là **ngưỡng cảnh báo**, không có trong tiêu chí nghiệm thu ở 13.4 và 16.1 dòng 30. Vẫn ghi vào sổ mỗi ngày và nêu trong biên bản, kèm nguyên nhân khi vượt.

**Không làm:** chế độ `HO_TRO`, `TU_DONG`; bảng `ticket`; gửi thư cho ngân hàng; đẩy thông báo; cách bật chế độ theo dòng máy và trạm (R6 của thiết kế §17, chốt trước GĐ3); nối hộp thư, nhập tệp iService, máy chủ và sao lưu tự động (vẫn thuộc đợt 2.3).

## Quyền và dữ liệu thay đổi

- **Quyền:** không thêm hay bớt quyền của vai trò nào. Thêm một API chỉ đọc `GET /emails/trial-report`, dùng đúng quyền của màn giám sát `EM-05` hiện nay là `email_template.manage` (mặc định chỉ `ADMIN` có, `ADMIN` gán được cho vai trò khác theo D36; máy chủ kiểm theo quyền, không kiểm tên vai trò). Như `GET /emails/health`, số đếm là của toàn hệ thống, không lọc theo trạm.
- **Dữ liệu:** không thêm bảng, cột, migration. Báo cáo chỉ trả số đếm, không trả nội dung thư, địa chỉ thư hay tên người.
- **Dữ liệu thật:** từ ngày chạy thử, máy chủ chứa thư thật của ngân hàng. Thư thật, ảnh màn hình có nội dung thư và số liệu từng máy không đưa vào kho, issue hay PR. Biên bản trong kho chỉ có số tổng.

## Quyết định kỹ thuật

| # | Quyết định | Vì sao |
|---|---|---|
| K1 | Nghỉ giữa hai lượt quét giảm từ 60 xuống **20 giây**. Khi lỗi liên tiếp vẫn nghỉ 1, 2, 4, 5 phút như cũ. Chưa làm đẩy thông báo (câu Q6) | Thư đến ngay sau một lượt phải chờ trọn khoảng nghỉ. Nghỉ 60 giây thì riêng phần chờ đã tới sát 60 giây, cộng thời gian tải và xử lý là vượt, nên tiêu chí 4 gần như chắc chắn không đạt. Đây là tính từ mã, chưa đo trên hộp thư thật |
| K2 | Tiêu chí 4 tính trên mọi thư nhận trong khoảng ngày, trừ thư bị **lọc nguồn tự động**. Khác `EM-05` ở một điểm: thư người dùng bấm "Bỏ qua" vẫn nằm trong mẫu. Không loại thư đến lúc hệ thống ngừng | Loại tay thì con số mất nghĩa; bỏ qua một thư xử lý chậm mà làm đẹp con số cũng vậy |
| K3 | "Trùng" là có từ hai thư nhánh `TAO_MOI` cùng `(customer_id, reference_no)` | Đúng khóa ticket của GĐ3. Đọc sai mã sự cố thì tiêu chí này không bắt được, tiêu chí 1 bắt |
| K4 | Đối soát hộp thư là **lệnh chạy tay** trên máy chủ, không phải API hay lịch nền | Chỉ dùng trong chạy thử và sau khi phục hồi CSDL; không cần lưu kết quả vào bảng |
| K5 | Không thêm thư viện | Chỉ là truy vấn tổng hợp và một lệnh đọc nguồn thư đã có |
| K6 | Tỷ lệ đúng từng trường chỉ xem ở `EM-03`, không đưa sang `EM-05` | API kiểm tay cần quyền `email.handle` và lọc theo trạm của người xem, còn báo cáo chạy thử là số toàn hệ thống. Ghép chung một màn thì có người bị chặn, có người thấy hai số không cùng phạm vi |

**Ảnh hưởng đến hệ thống:** quét dày hơn làm tăng số lần hỏi hộp thư và số lần ghi bảng `mail_source_state` khoảng ba lần, từ 1 lên 3 lần mỗi phút. Hạn mức của dịch vụ hộp thư chưa kiểm vì chưa chốt dịch vụ; Task 07 của đợt 2.3 phải kiểm con số 20 giây với dịch vụ được chọn. Báo cáo quét tối đa 31 ngày thư mỗi lần gọi, dùng chỉ mục `(received_at, id)` đã có. Không thêm tiến trình hay kết nối CSDL.

## Hợp đồng dùng chung

### Báo cáo chạy thử (Task 02)

`GET /emails/trial-report?from=&to=`: ngày theo giờ `+07:00`, tính cả hai đầu, bắt buộc cả hai, tối đa 31 ngày. Sai thì `400 VALIDATION_FAILED` như các API cùng nhóm.

```ts
export interface EmailTrialNumbersDto {
  /** Mọi thư nhận trong khoảng. */
  received: number;
  /** Bị lọc nguồn tự động: BO_QUA, lý do khác TU_CHOI_THU_CONG. */
  skipped: number;
  /** Người dùng bấm "Bỏ qua": BO_QUA, lý do TU_CHOI_THU_CONG. */
  ignored: number;
  /** Đang HANG_DOI_TAY, kể cả thư đã sửa tay. */
  queued: number;
  /** `queued` chia theo lý do. Đủ mọi lý do, lý do không có thư là 0; tổng bằng `queued`. */
  queued_by_reason: Record<ManualQueueReason, number>;
  /** DA_PHAN_TICH. */
  analysed: number;
  /** MOI hoặc LOI. Không miễn thư nào, kể cả thư vừa tới hay mẫu đang OFF. */
  without_final_state: number;
  /** Mẫu: mọi thư có kết quả, trừ `skipped`. Âm thì tính là 0, như EM-05. */
  delay_ms: { sample: number; p50: number | null; p99: number | null; max: number | null };
}
export interface EmailTrialReportDto {
  generated_at: string;           // +07:00
  from: string; to: string;       // YYYY-MM-DD
  total: EmailTrialNumbersDto;
  days: ({ date: string } & EmailTrialNumbersDto)[];   // đủ mọi ngày, ngày không có thư là 0
  /** Thư giao DA_PHAN_TICH có máy chưa gán dòng, kể cả thư đã từng kiểm rồi chạy lại. */
  unknown_line: number;
  /** Số cặp (customer_id, reference_no) có từ hai thư TAO_MOI trong toàn bộ dữ liệu, ít nhất một thư nhận trong khoảng. */
  duplicate_incidents: number;
}
```

`received` luôn bằng `skipped + ignored + queued + analysed + without_final_state`; có ca kiểm cho đẳng thức này. `HO_TRO`, `TU_DONG` chưa bật nên các trạng thái của hai chế độ đó không xuất hiện; Task 02 đối chiếu lại danh sách trạng thái khi viết chi tiết.

Thư vừa tới vài giây trước lúc xem sẽ nằm trong `without_final_state` của ngày hôm nay. Màn hình ghi chú điều đó; số chốt nghiệm thu lấy sau khi ngày cuối đã qua.

`unknown_line` khác số cùng tên ở `GET /emails/reviews/summary`: số bên đó bỏ thư đã từng kiểm (thiết kế §10.2), nên thư chạy lại rồi khớp sang máy chưa gán dòng không được đếm ở đâu.

`total` tính trên toàn bộ thư của khoảng, không lấy trung bình các ngày. Tỷ lệ đúng từng trường không lặp lại ở đây, vẫn lấy từ `GET /emails/reviews/summary`.

### Đọc lại hộp thư theo khoảng thời gian (Task 07 của đợt 2.3 làm phần nguồn, Task 03 dùng)

```ts
export interface MailSource {
  // … list, settle như hiện nay
  /**
   * Mọi thư hộp thư nhận trong [from, to), kể cả thư đã đọc. Quét cùng các thư mục với `list`, gồm thư rác.
   * Tự lọc lại `from <= receivedAt < to` tới mili-giây, vì IMAP chỉ tìm được theo ngày và Gmail theo giây.
   * Không đổi trạng thái đã đọc hay nhãn.
   */
  listBetween?(from: Date, to: Date): AsyncIterable<SourceMail>;
}
```

Cùng một hàm dùng cho hai việc: đối soát ở đây, và đọc lại thư sau khi phục hồi CSDL (đợt 2.3, mục "Phần còn chờ"). Khi đọc lại để thu nhận thì vẫn gọi `settle` với kết quả của từng thư như vòng quét; thư `LOI`, `THAT_BAI` mà không gọi thì lần quét sau bỏ sót. Khi đối soát thì không gọi `settle`. `FileMailSource` cũng phải có hàm này để tập dượt được.

**Quy tắc đối soát** (theo `EmailIngestService`, viết chi tiết ở Task 03). Mỗi thư của hộp thư rơi vào đúng một nhóm, xét từ trên xuống:

| Nhóm | Điều kiện |
|---|---|
| Đã có | Có dòng thư theo `sourceId` đã chuẩn hóa (`storableId`), không phải dòng `LOI` chưa lưu được tệp |
| Chưa tải được | Có dòng `LOI` chưa lưu được tệp. Đếm riêng, không gọi là đã có |
| Trùng | Đủ cả: đọc được header; khớp mẫu của một khách hàng; không bị lọc nguồn tự động (`BO_QUA`), còn thư không đạt DMARC thì **vẫn xét** như lúc thu nhận; `Message-ID` đã chuẩn hóa khác rỗng; có dòng **khác** cùng khách hàng, cùng `Message-ID`, đạt DMARC, đã từng lưu tệp, không bị lọc nguồn tự động. Dòng khác đó bị người dùng bỏ qua (`TU_CHOI_THU_CONG`) vẫn tính, nếu không thì bấm "Bỏ qua" một thư sẽ làm lần đối soát sau báo sót oan |
| **Sót** | Còn lại |

Lệnh in số đếm từng nhóm và `sourceId` đã chuẩn hóa của thư sót, chưa tải được. Không in `Message-ID`, địa chỉ, tiêu đề, tên tệp. Có thư sót, chưa tải được, nguồn thư chưa cấu hình hoặc không có `listBetween` thì thoát khác 0.

## Mục lục task

| Task | Nội dung | Mức | Cần xong trước | Chờ bên ngoài |
|---|---|---|---|---|
| 01 | Nghỉ 20 giây giữa hai lượt quét; đo độ trễ khi 50 thư đến cùng lúc bằng nguồn giả. Tệp: `mail-sweep.service.ts`, hai ca T02-06 trong `mail-sweep.service.test.ts` và tiêu đề của chúng ở `scripts/traceability/m5.json`, `bo-doc-email.md` §3, §4, §4.1, đặc tả FR-M5-01 | Vừa | – | Không |
| 02 | Báo cáo chạy thử: API ở trên và phần "Chạy thử" trên màn `EM-05`. Đặt đường dẫn trước `/emails/:id`; khai báo quyền ở `route-policy.ts`. Thêm API vào đặc tả 9.2, `bo-doc-email.md` §13 | Vừa | – | Không |
| 03 | Lệnh đối soát `mail-reconcile --from --to` theo bảng nhóm ở trên, chỉ đọc. Chạy trên máy chủ bằng `node apps/api/dist/cli/mail-reconcile.js` trong container có cấu hình nguồn thư, không qua `pnpm` | Vừa | 2.3 Task 07 | Hộp thư |
| 04 | Hướng dẫn chạy thử và mẫu biên bản (`quy-trinh.md` trong thư mục này) | Tài liệu | 02 | Không |
| 05 | Tập dượt 1 ngày trên máy chủ thật với thư mẫu, rồi mới nối hộp thư thật | Việc vận hành | 01–04, bảng dưới | Máy chủ |
| 06 | Chạy thử, theo dõi hằng ngày, kết luận và báo cáo nghiệm thu | Việc vận hành | 05 | Người kiểm tay |

Task 01, 02, 04 không phải chờ bên ngoài nên làm ngay sau khi duyệt. Task 01, 02 viết mã song song được, nhưng có tệp chung nên gộp theo thứ tự:

| Tệp chung | Task | Thứ tự gộp |
|---|---|---|
| `docs/thiet-ke/bo-doc-email.md`, `docs/dac-ta-he-thong-vpm.md` | 01, 02 | 01 trước, 02 cập nhật theo |
| `scripts/traceability/m5.json` | 01, 02, và PR bù ca của #376 | PR nào gộp sau thì cập nhật theo bản mới |

**Bẫy phải có ca kiểm khi viết chi tiết:**
- Thư đến lúc 23:59:59 và 00:00:00 giờ `+07:00` rơi đúng ngày; giờ UTC lệch ngày là sai.
- `p99` của `total` khác trung bình `p99` các ngày.
- Thư `MOI`, `LOI` luôn tính là thiếu trạng thái cuối, kể cả khi mẫu đang `OFF` hoặc thư không có mẫu; thư `LOI_HE_THONG` ở hàng đợi thì có trạng thái cuối.
- Thư xử lý chậm rồi bị người dùng bỏ qua vẫn nằm trong mẫu độ trễ, đếm vào `ignored`, không vào `skipped`.
- Hai thư `TAO_MOI` cùng mã sự cố nằm hai bên mốc đầu khoảng vẫn đếm là trùng.
- 50 thư đến cùng lúc: tiến trình nền làm từng thư một, nên thư cuối chờ lâu nhất. Trường hợp xấu nhất là thư đến ngay sau khi một lượt vừa xong, nên thu nhận và xử lý cả 50 thư phải xong trong **40 giây**, cộng 20 giây nghỉ là 60. Nguồn giả không có mạng và kho tệp thật nên phải đo lại ở ngày tập dượt. Vượt thì Task 01 dừng và báo trưởng nhóm, không tự đổi số luồng.
- Đối soát: mỗi nhóm ở bảng trên một ca; dòng đã lưu mà không đạt DMARC, bị lọc nguồn hoặc `LOI` chưa có tệp không được che một thư thật cùng `Message-ID`; bản sao không đạt DMARC của một thư thật đã lưu là trùng; hai thư đều thiếu `Message-ID` không phải là trùng.
- Thư đã kiểm, chạy lại rồi khớp sang máy chưa gán dòng vẫn đếm vào `unknown_line`.

## Việc phải có trước ngày chạy thử

| Việc | Ở đâu | Ai |
|---|---|---|
| Hộp thư riêng của VPM; đầu mối TPBank thêm hộp này vào danh sách nhận cảnh báo TMS (đặc tả mục 14); bộ lọc để thư cảnh báo không vào thư rác (thiết kế §4); nối hộp thư | 2.3 Task 07 | VPM (IT, đầu mối với TPBank), rồi đội phát triển |
| Máy chủ, tên miền có HTTPS, giám sát ổ đĩa và tình trạng chạy, nhật ký chạy giữ 90 ngày (đặc tả 11.1, 11.4, 11.9) | 2.3 Task 09b | Chủ dự án quyết nơi đặt |
| Kho tệp S3 riêng tư, **tắt lưu phiên bản** | `deploy/README.md` | Đội phát triển |
| Sao lưu tự động có mã hóa, để ngoài máy chủ, gồm **cả CSDL lẫn kho thư gốc**, bản sao thư gốc giữ thêm tối đa 30 ngày (Q6 đợt 2.3) | 2.3 Task 09b | Chủ dự án quyết nơi để |
| Cất một bản khóa `DATA_KEYS` ngoài máy chủ. Mất khóa là mất toàn bộ thư đã lưu | `deploy/README.md` | Chủ dự án giữ |
| Hỏi pháp chế VPM và yêu cầu của TPBank về dữ liệu cá nhân: nơi đặt dữ liệu, dịch vụ hộp thư ở nước ngoài, cách xử lý khi lộ dữ liệu | Đặc tả 11.10, 16.1 dòng 21, 28 | Chủ dự án, làm cùng lúc chọn nơi đặt máy chủ |
| Danh mục máy thật **của cả ba dòng**, CRS trước. Thiếu máy nào thì thư của máy đó vào hàng đợi tay | #80 | Bộ phận phụ trách CRS; VTM, CDM lấy từ iService |
| Gán đúng dòng máy cho mọi mã model còn trống ở `AD-03`, theo năm dòng ở đặc tả mục 7 (`VTM`, `CDM`, `CRS`, `ATM`, `EKYC`), không đổi mã đã gán. Chưa gán thì thư không hiện ở `EM-03` để kiểm | Đặc tả mục 7 | `ADMIN` |
| Danh bạ liên hệ của máy CRS. Thiếu thì vẫn chạy, thư bị gắn cờ thiếu liên hệ | 2.1 | Bộ phận phụ trách CRS |
| Khách hàng TPBank, mẫu thư `tpbank-tms`, danh sách lỗi cần duyệt (D10), địa chỉ gửi của chính hệ thống. **Phải có trước khi nối hộp thư:** chưa có mẫu thì thư bị bỏ qua, không lưu bản gốc, không xử lý lại được | `deploy/README.md`, `init-email-template` | `ADMIN`, đội phát triển |
| Tài khoản cho người kiểm tay, được cấp đủ mọi trạm | GĐ1 | `ADMIN` |
| Hỏi iService có xuất được tệp danh sách ticket không. Xuất được thì làm phần nhập tệp trước ngày chạy thử; không được thì kiểm tay như đã chốt | 2.3 Task 08 | Chủ dự án, rồi đội phát triển |
| Dọn dữ liệu khi mất quyền, bắt bản web cũ tải lại (tách tài khoản CSDL #332 đã xong) | #367, #348 | Đội phát triển |
| Bù ca kiểm thử còn thiếu của phần thư (đối chiếu yêu cầu #390 đã xong) | #376 | Đội phát triển |
| Thư của iService luôn bị bỏ, dù mẫu cấu hình thiếu. Đặc tả FR-M5-03 và 12.2 bước 2 đã bắt buộc, hộp thư thật có các thư này, nên **làm trước chạy thử** thay vì trước GĐ3 | #402 | Đội phát triển |

## Cách chạy

| Lúc | Việc |
|---|---|
| Ngày tập dượt | Cài đúng bản trên `main`; nạp 70 thư mẫu bằng nguồn đọc tệp, so kết quả (độ trễ ở lần này không có nghĩa vì giờ nhận lấy từ thư mẫu); đo riêng 50 thư với giờ nhận là lúc nạp, trên kho tệp thật; chạy thử lệnh đối soát; thử tắt mạng, tắt tiến trình nền, xem cảnh báo; sao lưu và phục hồi một lần; xóa sạch dữ liệu thử |
| Ngày nối hộp thư | Bật `CHAY_THU`, nối hộp thư, chờ quét hết thư cũ. **Kỳ 14 ngày tính từ 00:00 giờ Việt Nam ngày kế tiếp**, nên thư cũ trong hộp không làm hỏng số độ trễ |
| Mỗi ngày | Người kiểm: kiểm hết thư giao ở `EM-03`, xử lý hàng đợi `EM-02`. `ADMIN`: xem `EM-05`, chạy đối soát của ngày hôm trước, ghi một dòng vào sổ theo dõi: các số của báo cáo, lý do bỏ qua của từng thư (theo mã nội bộ), ngưỡng nào vượt |
| Mỗi tuần | Trưởng nhóm phát triển gom các trường bị chấm sai và thư không đọc được theo nguyên nhân, sửa một đợt. Bản vá không kèm đổi cấu trúc CSDL |
| Kết thúc | Báo cáo 14 ngày, biên bản, kết luận ĐẠT hoặc CHƯA ĐẠT cho từng dòng máy |

**Thư thật đọc sai:** dựng lại thành thư mẫu ẩn danh hoàn toàn rồi mới viết ca kiểm và sửa (kế hoạch [GĐ2](../README.md) mục 2). Không dán thư thật vào issue. Không sửa `expected.json` đang có; thêm thư mẫu mới phải được chủ dự án đồng ý (`AGENTS.md` mục 6).

**Dừng chạy thử ngay** khi phát hiện sót thư ở lần đối soát, lộ thông tin ra nhật ký chạy, hoặc người dùng thấy thư ngoài phạm vi trạm của mình. Dừng bằng cách chuyển mẫu sang `OFF`: thư vẫn được nhận và lưu, bật lại thì chạy xử lý lại. Kỳ 14 ngày đếm lại từ đầu, vì thư trong lúc dừng không có độ trễ thật.

## Câu hỏi chờ chủ dự án

| # | Câu hỏi | Đề xuất |
|---|---|---|
| Q1 | Giữa chừng phải sửa cách đọc thư thì có đếm lại 14 ngày từ đầu không? Đặc tả chỉ ghi "chạy thử từ 2 tuần", không nói trường hợp này | Không đếm lại, với ba điều kiện: chạy lại toàn bộ thư trong kỳ; kiểm hết thư phải kiểm lại **và** thư mới đọc được sau khi sửa; sau lần sửa cuối còn ít nhất 5 ngày chạy không phải sửa. Tổng vẫn đủ 14 ngày chạy thật. Muốn chắc hơn thì đếm lại từ đầu, đổi lại có thể kéo dài thêm nhiều tuần |
| Q2 | Thư máy không đọc được (vào hàng đợi tay) có tính vào kết luận không? | Có, bằng tiêu chí 1b: mỗi dòng máy không quá 3% thư giao. Đặc tả chỉ nói 97% trường đúng, chưa nói thư không đọc được |
| Q3 | Bao nhiêu thư là đủ để kết luận một dòng máy? (với CRS, đặc tả để ngỏ "theo khối lượng thực tế") | Mỗi dòng ít nhất 30 thư giao đã kiểm. Dưới 34 thư thì chỉ cần sai một thư ở một trường là dưới 97%. Hết 14 ngày chưa đủ thì chạy tiếp, tối đa 4 tuần rồi anh quyết |
| Q4 | Chạy thử cả ba dòng máy cùng lúc? D28 ghi CRS trước, nhưng ba dòng dùng chung một mẫu thư nên bật `CHAY_THU` là cả ba cùng chạy | Có, vì chế độ này không tạo ticket nên không trùng với iService. Kết luận riêng từng dòng. Khi **bật tạo ticket** ở GĐ3 vẫn theo D28: CRS trước, rồi VTM/CDM từng trạm, Đà Nẵng đầu tiên |
| Q5 | Trong lúc chạy thử có làm mã GĐ3 không, và để ở đâu? Máy chạy thử lấy bản từ `main`, `main` chỉ nhận từ `dev`; mã GĐ3 vào `dev` là lên theo máy chạy thử. Lần nâng cấp nào có đổi cấu trúc CSDL cũng phải dừng dịch vụ, và quay lui thì mất thư nhận sau bản sao lưu | Có làm, để không mất 2–4 tuần, nhưng gộp vào **nhánh tích hợp riêng `gd3`**. Trong lúc chạy thử `dev` chỉ nhận bản vá của GĐ2, bản vá lên `main` vẫn do anh gộp. Kết luận chạy thử xong thì gộp `gd3` vào `dev`. Đồng ý thì phải thêm nhánh này vào `AGENTS.md` và CI (anh duyệt PR đó). Bật `HO_TRO`, `TU_DONG` còn phải chờ: kết luận chạy thử, cách bật riêng theo dòng máy và trạm, kiểm thử xâm nhập và bảng tự đánh giá bảo mật, thư trả lời khi trùng mã sự cố (D65) |
| Q6 | FR-M5-01 ghi "đẩy thông báo kèm quét dự phòng mỗi phút". Chỉ quét mỗi 20 giây, chưa làm đẩy thông báo, được không? | Được, cho chạy thử. Bớt một phần phải cài trên dịch vụ hộp thư mà vẫn có cơ sở đạt 60 giây. Đo không đạt thì mới làm đẩy thông báo |
| Q7 | Kỳ 14 ngày có ngày hỏng (mất mạng, máy chủ ngừng) thì làm sao? | Không loại riêng ngày đó. Chạy tiếp tới khi có 14 ngày **liền nhau** đạt đủ; ngày hỏng vẫn ghi trong biên bản |
| Q8 | Ai kiểm tay, bao lâu phải xong? Đã chốt kiểm mọi thư giao của cả ba dòng (Q3, Q5 đợt 2.3) | Một điều phối viên chính và một người thay; thư ngày nào kiểm xong trong ngày làm việc kế tiếp. Cần anh chỉ định người |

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
