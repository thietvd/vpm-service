# Kế hoạch theo giai đoạn

Mỗi giai đoạn một thư mục `gd<N>/`. Đợt xong vẫn giữ nguyên chỗ, chỉ đổi trạng thái trong bảng dưới. Mỗi task là một issue GitHub (nhãn giai đoạn + độ khó). Tiến độ theo dõi trên issue, không đánh dấu trong tệp. Đặc tả là nguồn sự thật: khi đặc tả đổi, viết lại kế hoạch.

## Cách chia tệp

**Từ GĐ2** (chủ dự án chốt 25/12/2026), mỗi đợt một thư mục để người làm và người soát chỉ đọc phần chung cùng task của mình:

```
gd<N>/<N>-<đợt>-<mô-tả>/
  README.md              phần chung của đợt
  task-01-<mô-tả>.md     mỗi task một tệp, số hai chữ số để tự xếp thứ tự
  task-02-<mô-tả>.md
```

| Tệp | Nội dung |
|---|---|
| `README.md` | Mục tiêu và "Xong đợt khi"; quyết định kỹ thuật và ràng buộc chung; hợp đồng dùng từ hai task trở lên (kiểu, mã lỗi, bảng); kết quả tra thư viện; mục lục task kèm số issue, phụ thuộc, tệp dùng chung và thứ tự gộp; bảng giao việc |
| `task-NN-<mô-tả>.md` | **Đọc trước** (đúng các mục đặc tả, thiết kế, phần chung cần đọc); **Phạm vi** (tệp được sửa, việc không làm); **Hợp đồng riêng** (chữ ký, kiểu, API, bảng trạng thái); **Tiêu chí đạt** có ID (ví dụ `T03-05`); **Bẫy**; **Bằng chứng** phải dán vào PR |

- Tệp task **trỏ tới** đặc tả, thiết kế và quyết định chung bằng mã hoặc tên mục, không chép lại. Nội dung hai task cùng cần thì đưa lên `README.md`.
- Thiết kế còn dùng sau khi đợt kết thúc (bảng, hợp đồng service, máy trạng thái) viết ở `docs/thiet-ke/`, kế hoạch chỉ trỏ tới.
- Issue của task trỏ tới tệp task và phần chung, không chép nội dung kế hoạch.
- Mỗi đợt chỉ thêm một dòng vào bảng dưới, trỏ tới `README.md` của đợt.

**GĐ1** giữ nguyên mỗi đợt một tệp `<N>-<đợt>-<mô-tả>.md`, không tách lại.

## Ba tầng kế hoạch

Chủ dự án chốt 27/12/2026, sau khi kế hoạch đợt 2.2 viết trước mã đợt 2.1 nên lệch 12 chỗ. Áp dụng từ phần còn lại của GĐ2.

| Tầng | Viết lúc nào | Nội dung | Ai duyệt |
|---|---|---|---|
| Khung giai đoạn (`gd<N>/README.md`) | Đầu giai đoạn | Phạm vi, nghiệp vụ, thứ tự đợt, điều kiện nghiệm thu, câu hỏi, việc chờ bên ngoài và lúc cần có | Chủ dự án |
| Phần chung của đợt (`README.md` của đợt) | Đầu đợt, khi mã đợt trước đã vào `dev` | Danh sách task, việc không làm và phụ thuộc, danh sách API, hợp đồng dùng chung, quyền, dữ liệu, thứ tự khóa, thư viện, thứ tự gộp | Chủ dự án |
| Chi tiết task (`task-NN`) | Theo cụm 2–3 task, khi mã mà cụm đó cần đã vào `dev` | Như bảng ở trên | Người soát khác họ model soát đạt, rồi trưởng nhóm; chủ dự án duyệt phần đụng nghiệp vụ, phạm vi, việc không làm, quyền, dữ liệu, API hay hợp đồng chung (`AGENTS.md` mục 6) |

- Kế hoạch đã viết sớm thì coi là bản nháp: đối chiếu với mã, vá, qua cổng "đủ để giao" rồi mới giao. Ghi commit đã đối chiếu.
- Đối chiếu cả phần không mới: chiều phụ thuộc giữa các gói, kiểm thử khóa cứng danh sách, quy tắc nhật ký, helper có sẵn, giao dịch và khóa. Viết sát lúc làm không tự bắt được các lỗi này.
- **Không quy định trước** tên hàm nội bộ, cách tách hàm, số dòng, câu SQL cụ thể, cách làm đỏ của ca đơn giản. **Giữ** hợp đồng công khai, bảng trạng thái, thứ tự kiểm lỗi, ca biên, bẫy, và cách làm đỏ của ca phân quyền, đồng thời, lộ dữ liệu. Yêu cầu TDD và dòng `FAIL` thật ở `AGENTS.md` mục 6 không đổi.
- Chỉ viết mã nháp khi kết quả có thể đổi thiết kế, hoặc để chứng minh cách kiểm thử ở chỗ rủi ro cao.
- Cuối đợt ghi vào báo cáo nghiệm thu: số chỗ kế hoạch lệch bắt được trước khi giao và lọt sang PR, công lập và soát kế hoạch, số lần và thời gian chờ chủ dự án duyệt.

## Báo cáo nghiệm thu

Cuối mỗi đợt, PR `dev → main` kèm báo cáo gồm:

- Kết luận ĐẠT / CHƯA ĐẠT theo mục "Xong đợt khi" của kế hoạch, kèm kết quả lint, typecheck, kiểm thử.
- Hạn mức đã dùng: `agy usage` và hạn mức Codex lúc đầu và cuối đợt; tổng token các lượt soát chạy trên Claude.
- Độ chính xác người soát: theo từng người soát (reviewer, Codex, công cụ soát bảo mật), số lỗi báo ra chia thành đúng và đã sửa / sai / bỏ qua có lý do.
- Lỗi lọt: lỗi phát hiện sau khi PR đã gộp, PR nào, lẽ ra lớp soát nào phải bắt.

## Khép đợt

Task cuối vào `dev` thì **soát toàn bộ tài liệu một lượt**, sửa hết các chỗ còn ghi trạng thái cũ trong một PR, rồi mới mở PR `dev → main` (chủ dự án chốt 26/12/2026). Không chỉ tìm theo từ khóa: phải đối chiếu với mã đã gộp.

- **Mã với tài liệu:** bảng dữ liệu, quy tắc, mã lý do, mã lỗi, biến môi trường của đợt so với đặc tả và thiết kế. Quy tắc đổi giữa chừng (xem nhật ký ở issue theo dõi) đã ghi vào thiết kế chưa.
- **Kế hoạch:** mục lục ở tệp này; `README.md` của giai đoạn; kế hoạch đợt sau có câu dựa vào đợt vừa xong.
- **`docs/thiet-ke/`:** đoạn "chưa có mã", ngày rà với mã, bảng trạng thái ở `README.md`; sơ đồ và bản đồ mã ở `kien-truc.md`.
- **Đặc tả:** dòng "Cập nhật" và lịch sử sửa đổi.
- **Hướng dẫn:** `README.md` ở gốc kho, `apps/*/README.md`, `AGENTS.md` mục 8, tệp mẫu biến môi trường (chủ dự án sửa).
- **GitHub:** issue theo dõi của đợt, issue đang ghim, #147.
- Kiểm liên kết giữa các tài liệu. Chỗ nào chưa kiểm thì ghi rõ trong PR.

## Mục lục

| Giai đoạn | Kế hoạch | Trạng thái | Issue |
|---|---|---|---|
| GĐ1 đợt 1.1 – Lõi phân tích thư (monorepo, CI, 70/70 thư mẫu) | [gd1/1-1-loi-phan-tich-thu.md](gd1/1-1-loi-phan-tich-thu.md) | Xong (12/12/2026) | #15–#20 |
| GĐ1 đợt 1.2 – Máy chủ API và nền tảng M1–M4 | [gd1/1-2-nen-tang-api.md](gd1/1-2-nen-tang-api.md) | Xong 8/8 task (18/12/2026), nghiệm thu ở PR `dev → main` | #36–#43 |
| GĐ1 đợt 1.3 – Khung web và bản mẫu luồng ticket (dữ liệu tự dựng) | [gd1/1-3-khung-web-ban-mau.md](gd1/1-3-khung-web-ban-mau.md) | Xong (gộp `main` 15/12/2026, PR #70) | #55–#61 |
| GĐ1 đợt 1.4 – Giao diện quản trị GĐ1 nối API thật | [gd1/1-4-giao-dien-quan-tri.md](gd1/1-4-giao-dien-quan-tri.md) | Xong 19/19 task (25/12/2026), nghiệm thu ở PR `dev → main` | #88–#102, #124, #139, #146, #153 |
| GĐ2 đợt 2.1 – Đường ống xử lý thư | [gd2/2-1-duong-ong-xu-ly-thu/README.md](gd2/2-1-duong-ong-xu-ly-thu/README.md) | Xong 8/8 task (26/12/2026), nghiệm thu ở PR `dev → main` | #203–#205, #210–#214 |
| GĐ2 đợt 2.2 – API và màn hình email | [gd2/2-2-man-hinh-email/README.md](gd2/2-2-man-hinh-email/README.md) | Xong 8/8 task (28/12/2026), nghiệm thu ở PR `dev → main` | #228, #229, #235, #236, #246, #247, #252, #253; theo dõi #230 |
| GĐ2 đợt 2.2b – Phủ kiểm thử back-end và front-end | [gd2/2-2b-phu-kiem-thu/README.md](gd2/2-2b-phu-kiem-thu/README.md) | Phương án duyệt 28/12/2026; Task 01, 02 trước đợt 2.3 | #270, #271; theo dõi #269 |
| GĐ2 đợt 2.3 – quét hộp thư, giám sát, kiểm tay, triển khai | [gd2/2-3-van-hanh-thu/README.md](gd2/2-3-van-hanh-thu/README.md) | Đã duyệt phần không chờ bên ngoài (26/12/2026), đã trả lời Q1–Q10 (29/12/2026), trừ Q8 (nơi để bản sao lưu, chỉ chặn 09b) | – |
| GĐ2 đợt 2.4 – Chạy thử bộ đọc thư | [gd2/2-4-chay-thu/README.md](gd2/2-4-chay-thu/README.md) | Phần chung chờ chủ dự án duyệt (31/12/2026) | theo dõi #405 |
