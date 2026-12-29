# Hướng dẫn soát PR – dự án VPM Service

Dành cho mọi người soát, người hay agent (reviewer Claude, Codex, agy, công cụ soát bảo mật). Đọc sau `AGENTS.md`. Người soát **chỉ đọc**: không sửa tệp, không commit, không gộp PR.

## 1. Đọc gì trước
- Issue của PR, đúng các mục đặc tả và task kế hoạch mà issue trỏ tới.
- Diff của PR so với `dev`. Chỉ đọc thêm tệp khác khi cần để hiểu diff.
- Bỏ qua: thư mục `reference/` (không đọc), thư mẫu `docs/test-emails/emails/`, `pnpm-lock.yaml`, snapshot migration sinh tự động (`migrations/meta/`). Vẫn soát tệp SQL migration.

## 2. Lỗi nguy hiểm riêng của dự án (soát trước tiên)
1. **Quyền lệch đặc tả:** API thiếu kiểm quyền, hoặc quyền khác cột Quyền ở đặc tả mục 9.2 và ma trận mục 3.3 mà kế hoạch không ghi lý do.
2. **Lộ dữ liệu ngoài phạm vi:** đọc, ghi hay đếm được dữ liệu ngoài phạm vi trạm (D37) hoặc nhóm (D38). Mọi đường vào cùng một dữ liệu (API, nhập/xuất Excel, nhật ký, danh sách gợi ý) phải kiểm phạm vi như nhau.
3. **Lộ trường nhạy cảm:** giá, mật khẩu BIOS (D3), cấu hình khách hàng, qua phản hồi API, nhật ký, tệp xuất hay thông báo lỗi.
4. **Log và lỗi chứa dữ liệu cá nhân:** số điện thoại, email, nội dung thư, mật khẩu, token, khóa.
5. **Đánh lừa kiểm thử:** sửa `docs/test-emails/expected.json`, sửa migration đã gộp, xóa, tắt hay nới kiểm thử để CI xanh.
6. **Tự bịa nghiệp vụ:** quy tắc, mã trạng thái, cờ, giá trị mặc định không có trong đặc tả hay kế hoạch.
7. **Thời gian:** lưu không theo UTC, tính hoặc hiển thị sai giờ `+07:00` ở chỗ đặc tả yêu cầu.
8. **Dữ liệu thật trong kho:** tên người, số điện thoại, email thật, số liệu nội bộ.

## 3. Cách báo lỗi
Mở đầu báo cáo bằng dòng đếm `Phải sửa: N · Nên sửa: M · Có từ trước: K`, rồi kết luận **ĐẠT** (N = 0) hoặc **CẦN SỬA**.

Chốt ngưỡng từ lượt 1. Xét những gì PR gây ra hoặc làm nặng thêm.

| Nhãn | Khi nào | Chặn gộp? |
|---|---|---|
| **Phải sửa** | Sai hành vi theo đặc tả, quyết định đã chốt hoặc hợp đồng task. Vi phạm bảo mật, quyền, phạm vi hoặc lộ dữ liệu, kể cả qua lỗi, log, kiểm thử. Thiếu ca, khẳng định hoặc bằng chứng đối chứng bắt buộc trong bảng tiêu chí đạt của kế hoạch. Ca bắt buộc/ca kiểm của mục Phải sửa vẫn xanh khi bỏ riêng phần sửa, hoặc khi mã sai theo **kiểu dễ gặp** (dưới bảng). | Có |
| **Nên sửa** | Kiểm thử chỉ lọt **kiểu sai hiếm** (dưới bảng), mở rộng tổ hợp kiểm thử, tăng độ bền hoặc đề xuất cách làm khác khi chưa chứng minh được vi phạm tiêu chí bắt buộc. Tối đa 5 mục, không tính các kiểu sai hiếm. | Không |
| **Có từ trước** | Lỗi có sẵn trên `dev` mà PR không làm nặng thêm. Trưởng nhóm ghi issue riêng. | Không |

- **Kiểm thử chưa đủ chặt** là khi mã được giả định viết sai mà ca bắt buộc/ca kiểm của mục Phải sửa vẫn xanh. Người soát nêu mã sai cụ thể thế nào và căn cứ xếp dễ gặp hay hiếm. Xét cách viết sai **đơn giản nhất** làm ca vẫn xanh: có một cách dễ gặp là Phải sửa, mọi cách tìm được đều hiếm mới là Nên sửa.
  - **Kiểu dễ gặp:** bỏ, đảo hoặc thiếu một vế điều kiện; quên hoặc ghi sai giá trị một trường; quên một bước kiểm quyền, phạm vi hay phiên bản; lệch biên; gọi thừa hoặc thiếu một lần; quên chờ thao tác bất đồng bộ.
  - **Kiểu hiếm:** chỉ lọt khi dùng cú pháp chưa có trong mã thực thi của kho (không tính kiểm thử), khi có từ hai lỗi độc lập bù trừ nhau, hoặc khi công cụ bên ngoài dự án trả kết quả sai mà vẫn báo thành công. Gộp theo ca, liệt kê ở cuối báo cáo; trưởng nhóm ghi tất cả vào issue.
  - **Không dùng ngưỡng này cho lỗi thật:** vi phạm mục 2 do PR gây ra hoặc làm nặng thêm (gồm nới kiểm thử đang có) và lỗi trong mã sản phẩm, script, hướng dẫn vận hành vẫn xét theo bảng trên, dù hiếm.
- **Assertion hoặc log có thể in bí mật hoặc dữ liệu cá nhân khi kiểm thử đỏ luôn là Phải sửa ở mọi lượt** (mục 2.3–2.4). Không chép dữ liệu đó vào báo cáo.
- Nếu PR đã dùng cơ chế chung chống lộ dữ liệu trong kiểm thử (`PLAYWRIGHT_NO_COPY_PROMPT` trong `playwright.real.config.ts`, `sessionFetch`/`apiCall`, `safely`, `expectEventually` trong `apps/web/e2e/real/`), người soát chỉ chặn đường lộ cụ thể còn sót, kèm cách tái hiện. Không yêu cầu chứng minh từng điểm gọi.
- Mỗi lỗi ghi nhãn, `tệp:dòng`, căn cứ (mục đặc tả, quyết định D, task, dòng tiêu chí), đầu vào → kết quả sai, đề xuất sửa và điều kiện đóng.
- Báo một lần cho cả loại. Ngay lượt 1 liệt kê **mọi vị trí** cùng loại trong các tệp của PR. Với mỗi loại có mẫu cú pháp, kèm một lệnh `rg` kiểm chứng, tìm được lỗi trước khi sửa và ra 0 dòng khi sửa hết.
- Không chắc thì ghi thành **câu hỏi**. Không báo lỗi định dạng (Prettier, ESLint đã lo) hay sở thích cá nhân.

## 4. Lượt soát
- Tối đa **3 lượt**, thêm một lượt hẹp (lượt 4) theo điều kiện ở cuối mục này. Lượt 1 soát toàn diff so với `dev`, ưu tiên mục 2 và từng dòng trong bảng tiêu chí đạt.
- Từ lượt 2 chỉ kiểm mục chưa đóng và diff mới từ lượt trước. Mục chưa sửa đúng giữ nguyên nhãn. Không nâng **Nên sửa** lên **Phải sửa**, kể cả khi đã giao làm thêm.
- Chỉ mở **Phải sửa** mới khi phần sửa gây lỗi mới đạt ngưỡng mục 3, hoặc sót lỗi nguy hiểm thuộc mục 2 từ lượt 1. Trường hợp sót ghi `[Sót từ L1 – mục 2.x]` (thay x bằng số tương ứng) và lý do bỏ sót.
- Hết lượt 3 còn **Phải sửa** thì trưởng nhóm xét theo bảng dưới. Không tự hạ nhãn. Còn **Phải sửa** thì không gộp.

| Tình huống | Xử lý |
|---|---|
| Lỗi ít hơn lượt trước, gọn một chỗ, cách sửa rõ, không đụng nghiệp vụ | Sửa rồi soát **lượt 4 hẹp**: chỉ kiểm các lỗi còn lại và diff mới. Ghi vào PR |
| Lỗi không giảm, hoặc một lỗi sửa hai lần vẫn sai | Dừng, tìm nguyên nhân gốc, đề xuất cách làm khác, hỏi chủ dự án |
| Phải đổi thiết kế, nghiệp vụ, phạm vi, hoặc muốn hạ nhãn | Hỏi chủ dự án |
| Hết lượt 4 còn **Phải sửa** | Dừng, hỏi chủ dự án |

## 5. Soát bảo mật
- PR đụng đăng nhập, phiên, quyền, phạm vi, dữ liệu nhạy cảm, tệp tải lên, mã hóa hay log có thêm một lượt soát bảo mật, chạy song song với lượt soát code. Trưởng nhóm gộp hai danh sách lỗi, bỏ trùng và bỏ lỗi sai trước khi giao sửa.
- Công cụ soát bảo mật nạp tệp này làm luật dự án (ví dụ `--context REVIEW.md`).
- CI tự quét khóa bí mật (gitleaks) và thư viện có lỗ hổng (osv-scanner); người soát không cần làm lại phần này.

## 6. Mẫu lời giao soát

**Lượt 1**

> Soát PR `#<số>` tại `<SHA>`, chỉ đọc. Đọc `AGENTS.md`, `REVIEW.md`, issue, mục đặc tả và task liên quan theo mục 1. Soát toàn diff so với `dev`. Kiểm mục 2 trước, rồi đối chiếu từng ca, khẳng định bắt buộc và bằng chứng đối chứng trong bảng tiêu chí đạt với mã và kiểm thử.
>
> Chốt nhãn theo mục 3. Assertion/log có thể in bí mật hoặc dữ liệu cá nhân khi đỏ luôn là Phải sửa. Ghi dòng đếm, kết luận, rồi từng lỗi theo mục 3. Đánh số, gộp cùng loại, liệt kê đủ `tệp:dòng` và kèm lệnh `rg` cho từng mẫu cú pháp.

**Lượt 2–4**

> Soát lượt <2|3|4> PR #<số>, chỉ đọc. Đọc `AGENTS.md`, `REVIEW.md`, báo cáo và danh sách sửa lượt trước. Chỉ kiểm mục chưa đóng theo căn cứ và bảng tiêu chí đã chốt, cùng diff từ `<SHA trước>` đến `<SHA mới>`. Giữ ngưỡng mục 3, không nâng Nên sửa. Chỉ mở Phải sửa mới theo hai trường hợp ở mục 4, ghi nhãn và lý do nếu sót.
>
> Ghi dòng đếm và kết luận như lượt 1, tiếp theo là bảng dưới đây rồi các lỗi mới theo mục 3. Từ lượt 3 còn Phải sửa thì ghi rõ từng lỗi có cách sửa gọn, rõ hay phải đổi thiết kế, nghiệp vụ.
>
> | Mục lượt trước | Đã sửa / chưa | Bằng chứng (`tệp:dòng`, ca kiểm hoặc kết quả `rg`) |
> |---|---|---|
> | `<số, nhãn>` | `<kết quả>` | `<căn cứ>` |
