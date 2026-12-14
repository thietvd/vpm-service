# Ứng dụng web VPM Service

Thiết kế chung của ứng dụng web `apps/web`, dùng cho mọi giai đoạn: máy tính cho điều phối và quản trị, điện thoại cho KTV (PWA, sau đóng gói Capacitor). Phần A là quy ước chung, sống cùng ứng dụng. Phần B là bản mẫu dữ liệu tự dựng làm ở đợt 1.3 để ban giám đốc chốt quy trình và giao diện.

Trạng thái: chủ dự án duyệt hướng 14/12/2026; sửa theo soát chéo cùng ngày. Người viết: trưởng nhóm (phiên Claude). Người quyết: anh Thiết.

# Phần A. Quy ước chung

## A1. Ràng buộc

- `AGENTS.md`:
  - TypeScript strict, React, pnpm workspace.
  - Chữ hiển thị đặt trong tệp ngôn ngữ, không viết cứng.
  - Tên trường theo đặc tả mục 6; mã trạng thái giữ nguyên (`NEW`, `ASSIGN`…).
  - Thêm thư viện thì ghi lý do trong PR, ưu tiên giấy phép MIT/Apache/BSD.
- Kiến trúc `docs/thiet-ke/kien-truc.md` mục 3.1 và 9: một bộ mã React cho máy tính và điện thoại. Gọi API và quy tắc nghiệp vụ phía máy viết bằng TypeScript thuần trong `packages/`, không đặt trong component.
- `docs/thiet-ke/giao-dien/README.md`: hệ thống giao diện ghi ở `DESIGN.md`. Cấu hình giao diện trong mã sinh từ file này, không ghi giá trị ở hai nơi.
- Quy trình, chuyển trạng thái, nút theo trạng thái, các khối chi tiết ticket theo đặc tả mục 5.5.1, 5.5.12, 10.3. Giao diện không tự đặt quy tắc nghiệp vụ mới.
- **Web làm trước, điện thoại sau** (chủ dự án chốt 14/12/2026). Màn của KTV vẫn thiết kế theo khổ điện thoại trước, vì sau này chính các màn đó chạy trong ứng dụng điện thoại.

## A2. Công nghệ

- **Vị trí:** `apps/web` trong monorepo.
- **Nền:** Vite, React, TypeScript strict.
- **Thành phần giao diện:** Mantine (MIT), bản mới nhất lúc dựng (hiện 9.x). Có sẵn bảng, biểu mẫu, lịch, hộp thoại; hợp giao diện quản trị và thu về khổ điện thoại được.
- **Điều hướng và dữ liệu:** React Router; TanStack Query để gọi API.
- **Ngôn ngữ:** i18next và react-i18next. Tệp `vi` trước, `en` thêm sau không phải sửa màn hình.
- **Lớp gọi API:**
  - Gói `packages/api-client`, TypeScript thuần (kiến trúc mục 3.1): gọi HTTP, lỗi, token CSRF, hàm gọi từng endpoint và kiểu trả về. Ứng dụng điện thoại sau này dùng lại gói này.
  - `apps/web` chỉ giữ phần gắn với React: phiên đăng nhập và hook TanStack Query.
  - Theo cơ chế phiên của máy chủ (kế hoạch đợt 1.2, K3 và K4): `POST /auth/login` trả `user.csrf_token`, yêu cầu ghi khác gửi `X-CSRF-Token`, `GET /me` trả quyền và phạm vi.
- **Quyền vào trang:** trang quản trị (M1) xét theo danh sách quyền trong `GET /me`, để vai trò tự tạo (D36) vẫn đúng. Trang ticket xét theo mã vai trò, vì M5 chưa có bộ quyền riêng.
- **Giả lập API:**
  - MSW (Mock Service Worker) chặn `/api/v1/*` khi bật biến `VITE_MOCK_API`.
  - Handler, dữ liệu và giao diện giả lập đặt riêng trong `apps/web/src/mock/`, gồm cả các nút chỉ có ở bản mẫu (tài khoản mẫu, đổi vai trò, làm lại từ đầu, mô phỏng thư). Hàm gọi endpoint chỉ cho bản mẫu nằm ở `@vpm/api-client/demo`, chỉ mã giả lập nhập. Màn hình thật chỉ chừa chỗ cắm, không nhập trực tiếp.
  - Bản build thật không chứa mã giả lập, tệp `mockServiceWorker.js` hay ảnh mẫu.
  - Phần đã có ở máy chủ mà bản mẫu dùng (auth, me, stations, teams/candidates, users, catalog) giả lập đúng hợp đồng của `apps/api`, dùng chung schema zod trong `packages/shared` để kiểm dữ liệu giả. Không giả lập roles, settings, audit ở đợt 1.3.
- **Kiểu dữ liệu chưa có máy chủ:** khách hàng, chi nhánh, thiết bị, SLA (Task 5–7 đợt 1.2), ticket, thư, chữ ký (M5, GĐ3).
  - Kiểu tạm theo đặc tả mục 6, đặt trong `packages/api-client/src/tam/`, mỗi tệp ghi rõ "TẠM".
  - Không đưa vào `packages/shared` để máy chủ không dùng nhầm.
  - Ở đợt nối API thật, khi phần máy chủ tương ứng đã gộp thì đổi sang schema thật và xóa kiểu tạm.
- **Quy tắc ticket phía máy:**
  - Gói mới `packages/ticket-rules`, TypeScript thuần, dự kiến GĐ3 máy chủ dùng lại.
  - Bảng chuyển trạng thái 5.5.1 và bảng nút 10.3 viết đủ cho mọi vai trò và mọi `signature_stage`.
  - Kiểm thử Vitest viết trước, theo từng dòng bảng.
  - Màn hình và lớp giả lập cùng dùng gói này.
- **Khổ màn hình:**
  - Màn điều phối, duyệt, quản trị dùng tốt từ 1280px.
  - Màn KTV dùng tốt ở 360px và 390px. Trên máy tính, màn KTV là một cột rộng tối đa khoảng 720px căn giữa. Không làm bố cục thứ hai.
- **Kiểm thử:**
  - Vitest cho gói quy tắc, lớp gọi API và lớp giả lập.
  - Playwright cho luồng chính, có viewport 390px cho phần KTV.
  - CI thêm job build và kiểm thử web.

## A3. Nhận diện và `DESIGN.md`

- **Logo:** logo VPM màu đỏ cùng bộ biểu tượng PWA, trưởng nhóm chép từ dự án maloivpm (`web/public/`) vào `apps/web/public/` cùng lúc viết `DESIGN.md` (worker không với tới thư mục ngoài kho). Chủ dự án đồng ý đưa logo vào kho công khai ngày 14/12/2026.
- **Màu trạng thái ticket:** 11 trạng thái mỗi trạng thái một màu nhãn, phân biệt rõ các cặp dễ lẫn (Đã xử lý và Hoàn thành, Đã giao và Đã nhận). Chữ trên nền nhạt đạt tương phản 4,5:1. "Quá hạn" có biểu tượng và chữ riêng, không chỉ dựa vào màu.
- **Màu và kích thước:** theo biến CSS bản sáng của maloivpm (`web/src/styles.css`): màu chủ đạo `#2563eb`, nền `#f6f7f9`, bo góc 14px và 10px.
- **Phối đỏ và xanh:**
  - Đỏ chỉ dùng cho logo. Logo luôn đặt trên nền trắng hoặc xám rất nhạt: thanh đầu trang và menu trái nền sáng, không đặt logo trên nền xanh đậm.
  - Xanh `#2563eb` là màu thao tác: nút chính, link, mục menu đang chọn, tiêu điểm.
  - Phần lớn giao diện là trắng và xám trung tính.
  - Màu báo lỗi, quá hạn SLA chỉ dùng trên huy hiệu và chữ nhỏ, không tô mảng lớn.
- **Mượn nguyên tắc của Material Design:**
  - Đặt tên màu theo vai trò: chính, nền, lỗi, cảnh báo.
  - Vùng bấm trên điện thoại tối thiểu 48px.
  - Thang cỡ chữ cố định.
  - Có trạng thái khi rê chuột và khi bấm.
  - Không dùng nguyên bộ Material hay MUI.
- **`DESIGN.md`:**
  - Trưởng nhóm viết trước khi giao worker, theo [định dạng DESIGN.md](https://github.com/google-labs-code/design.md) của Google (bản alpha).
  - Token máy đọc ở phần đầu tệp dạng YAML: `colors`, `typography`, `rounded`, `spacing`, `motion`, `components`.
  - Phần thân viết đúng thứ tự mục của định dạng: Overview, Colors, Typography, Layout, Elevation & Depth, Shapes, Motion, Voice & Content Strategy, Components, Do's and Don'ts.
  - Nguồn: token maloivpm; skill `ui-ux-pro-max` cho quy tắc UX (mật độ bảng, cỡ chữ, vùng bấm, độ tương phản, trạng thái rỗng, đang tải, lỗi); skill `dataviz` cho màu biểu đồ và màu trạng thái ticket.
- **Kiểm tra và sinh theme:**
  - CI chạy `lint` của CLI `@google/design.md` (Apache-2.0, ghim cứng phiên bản) để bắt tham chiếu token hỏng và độ tương phản dưới WCAG AA. CLI báo độ tương phản ở mức cảnh báo, nên lệnh kiểm trong CI phải đỏ cả khi có cảnh báo.
  - CLI không xuất ra Mantine, nên theme Mantine sinh bằng một script nhỏ trong `apps/web`: đọc YAML token, xuất tệp TS, chạy trong bước build.
- **Worker agy:**
  - Dùng skill `ui-ux-pro-max` nếu có trong danh sách skill của phiên (máy trưởng nhóm cài ở `~/.gemini/config/skills`, chưa kiểm agy có nạp từ đó không). Chỗ nào gợi ý khác `DESIGN.md` thì theo `DESIGN.md`.
  - agy không có `dataviz` (skill có sẵn của Claude), nên màu biểu đồ chốt sẵn trong `DESIGN.md`.

## A4. Tham khảo (tra 14/12/2026)

- Chỉ học cách bố trí, không làm giống hệt sản phẩm nào.
- Mã MIT được chép một phần, ghi nguồn trong PR và ở đầu tệp.
- Mã AGPL hoặc giấy phép không rõ thì chỉ xem, không chép dòng nào.

| Nguồn | Giấy phép, độ sôi động | Mượn gì | Không mượn |
|---|---|---|---|
| [mantinedev/ui.mantine.dev](https://github.com/mantinedev/ui.mantine.dev): bộ khối giao diện chính thức của Mantine | MIT; ~4k sao; cập nhật 12/2026 | Mã khối có sẵn: menu trái, thanh đầu trang, trang đăng nhập, ô thống kê, bảng. **Nguồn chép mã chính** vì cùng thư viện | – |
| [design-sparx/mantine-analytics-dashboard](https://github.com/design-sparx/mantine-analytics-dashboard): mẫu trang quản trị | MIT; ~400 sao; cập nhật 12/2026; Mantine 9 | Bố cục khung trang quản trị, cách xếp widget và biểu đồ trang chủ | Phần Next.js (mình dùng Vite); màu và kiểu dáng của mẫu |
| [frappe/helpdesk](https://github.com/frappe/helpdesk): hệ thống helpdesk | AGPL-3.0; ~3,5k sao; Vue | Chỉ xem: danh sách ticket có bộ lọc lưu được, trang chi tiết chia khối, dòng thời gian nhật ký | Không chép mã |
| [zammad/zammad](https://github.com/zammad/zammad): hệ thống helpdesk | AGPL-3.0; ~6k sao | Chỉ xem: chi tiết ticket có cột thông tin bên phải, giao việc ngay trên ticket | Không chép mã |
| Ứng dụng quản lý dịch vụ hiện trường (sản phẩm thương mại, ảnh công khai) | – | Mẫu chung của loại ứng dụng: danh sách việc dạng thẻ, một nút lớn cho bước tiếp theo, danh mục việc cần làm, ký tay toàn màn hình | Không lấy giao diện của sản phẩm cụ thể |

Đã loại:
- `@refinedev/mantine`: chỉ hỗ trợ Mantine 5.
- Peppermint, Chatwoot: giấy phép không theo chuẩn.
- Các kho quản lý dịch vụ hiện trường mã nguồn mở: quá nhỏ.

## A5. Để người làm tự quyết

- Bố cục từng màn trong khuôn khổ đặc tả và `DESIGN.md`.
- Cấu trúc thư mục bên trong `apps/web` ở những chỗ kế hoạch chưa quy định, miễn giữ ranh giới giả lập, kiểu tạm và gói quy tắc ở A2.
- Ghi các quyết định này vào PR.

# Phần B. Bản mẫu cho ban giám đốc (đợt 1.3)

## B1. Mục đích

- **Người xem chính: ban giám đốc VPM.** Họ tự mở một đường link, đăng nhập bằng tài khoản mẫu và dùng thử như hệ thống thật: trang chủ, hộp thư cảnh báo, danh sách ticket, giao việc, KTV xử lý, duyệt, ngân hàng ký. Không có ai thuyết minh bên cạnh.
- **Mục tiêu:** chốt quy trình và giao diện cơ bản (màu, bố cục, cách trình bày danh sách, biểu mẫu, nhãn trạng thái) trước khi làm thật.
- **Mã không bỏ đi:** bản mẫu là `apps/web` thật chạy với lớp giả lập API. Tắt giả lập là màn hình chạy với máy chủ thật.

## B2. Cách làm đã cân nhắc

| Cách | Được | Mất |
|---|---|---|
| 1. Trang HTML tự chứa như mockup cũ, nhiều màn hơn | Nhanh, rẻ, có link sớm nhất | Không dùng lại được mã, làm web thật phải viết lại; chỉ giữ được thiết kế |
| **2. React đúng công nghệ web thật, dữ liệu qua lớp giả lập API** (đã chọn) | Bản cho ban giám đốc xem là phần đầu của web thật; góp ý xong sửa trên mã thật | Phải chốt sớm bộ thành phần giao diện và cấu trúc; link đầu chậm hơn; mã phải theo chuẩn dự án |

Chủ dự án chọn cách 2 ngày 14/12/2026 vì muốn dùng lại được. Mockup HTML cũ (6 bước, một trang) không đưa vào kho.

## B3. Mục tiêu, không làm, điều phải tránh

**Mục tiêu**
- Một luồng ticket trọn vẹn bấm được từ đầu đến cuối. Thao tác ở vai trò này thì vai trò khác thấy ngay: điều phối viên giao việc thì ticket hiện trong "Việc của tôi" của KTV.
- Trông như sản phẩm thật: đủ dữ liệu, có biểu đồ, có trạng thái rỗng và đang tải, không có khung xám hay chữ "lorem".

**Không làm trong bản mẫu**
- Máy chủ thật, đăng nhập thật, phân quyền thật phía máy chủ.
- Camera thật, định vị, thông báo đẩy, hàng chờ khi mất sóng (GĐ3).
- Tiếng Anh, chế độ tối.

**Phải tránh (làm sai là hỏng, dù chạy được)**
- Dữ liệu thật: tên ngân hàng thật, tên người thật, số điện thoại hay email thật, số liệu nội bộ. Ngân hàng dùng tên "Ngân hàng A/B/C". Số điện thoại che dạng `09xx xxx 102`. Email chỉ dùng đuôi `@example.com`, vì hook `pre-commit` chặn đuôi khác.
- Quy tắc nghiệp vụ viết trong component React.
- Mã giả lập lẫn vào mã thật.
- Trang bị máy tìm kiếm đánh chỉ mục, hoặc người ngoài mở được link.

## B4. Màn hình

Mã màn theo đặc tả mục 8 và 10.2. "Thật": bấm được, dữ liệu đổi theo thao tác. "Mẫu": chỉ có trang danh sách dữ liệu mẫu.

| Mã | Màn | Vai trò xem | Mức | Ghi chú |
|---|---|---|---|---|
| AUTH-01 | Đăng nhập | Tất cả | Thật | Danh sách tài khoản mẫu, bấm một dòng là đăng nhập; vẫn có ô tên đăng nhập và mật khẩu, mật khẩu mẫu ghi sẵn trên trang. Một dòng gợi ý: "Nên bắt đầu với Điều phối viên Miền Bắc: mở Hộp thư, bấm Mô phỏng thư mới đến" (chủ dự án chốt 14/12/2026, thay cho nút "Bắt đầu") |
| HOME-01 | Trang chủ | Theo vai trò | Thật | Điều phối viên và quản trị: một phần widget mục 5.8 (Hôm nay, Việc cần làm, ticket theo trạm × trạng thái, hàng đợi email, máy hay hỏng). KTV vào thẳng "Việc của tôi". Người ký ngân hàng vào thẳng danh sách chờ ký. Bấm số liệu mở danh sách ticket đã lọc, riêng hàng đợi email mở hộp thư theo trạng thái (FR-M8-03) |
| EM-01 | Hộp thư cảnh báo | Điều phối viên, quản trị | Thật | Danh sách thư; thư đã tạo ticket có link tới ticket. Nút "Mô phỏng thư mới đến" tạo ngay một ticket `NEW` từ thư mẫu |
| TK-01 | Danh sách ticket | Điều phối viên, quản trị | Thật | Tìm, lọc theo trạng thái, trạm, khách hàng, quá hạn; phân trang; chọn cột. Ở 1280px mặc định hiện mã, trạng thái, máy, chi nhánh, KTV, giờ gọi vào, hạn, thao tác; ghim dòng tiêu đề; quay lại từ chi tiết giữ bộ lọc, trang, vị trí cuộn |
| TK-02 | Tạo ticket tay | Điều phối viên, quản trị | Thật | Biểu mẫu ngắn theo 5.5.3 và FR-M5-22 (`tower` bắt buộc khi sửa chữa VTM/CDM/CRS) |
| TK-03 | Chi tiết ticket | Theo quyền | Thật | Đủ 10 khối theo 5.5.12; khối chưa có dữ liệu hiện trạng thái rỗng |
| TK-04 | Giao việc | Điều phối viên, quản trị | Thật | Chọn KTV trong trạm của ticket, thấy số việc đang làm của từng KTV. Chỉ giao từ `NEW`; điều phối lại hiện nút, báo "Có ở bản chính thức" |
| TK-06 | Việc của tôi | KTV | Thật, khổ điện thoại trước | Thẻ việc sắp theo giờ hẹn rồi giờ gọi vào; mỗi thẻ có giờ hẹn, chi nhánh, máy, trạng thái, cờ quá hạn, bước tiếp theo (10.2 APP-02) |
| TK-07 | Xử lý ticket | KTV | Thật, khổ điện thoại trước | Nút đúng bảng 10.3, nút chính ghim ở đáy màn hình; nhập mô tả, nguyên nhân, cách xử lý, linh kiện; "Chụp ảnh" gắn ảnh mẫu. Sau "Hoàn tất" mới ký: ô ký tay vẽ được thật (KTV và cán bộ chi nhánh), danh sách "ai đã ký, ai chưa ký" theo kiểu ký của ngân hàng; gửi duyệt (chặn khi thiếu chữ ký) |
| TK-08, TK-09 | Chờ duyệt, chi tiết duyệt | Điều phối viên | Thật | Trả lại (lý do không bắt buộc, D2); "Duyệt" chỉ với khách hàng `BEFORE_SUBMIT`, còn `AT_APPROVAL`/`BOTH` chỉ ghi nhận xét nội bộ (FR-M5-91) |
| TK-10 | Ký xác nhận của ngân hàng | Người ký ngân hàng | Thật, khổ điện thoại trước | Xem biên bản, ảnh, chữ ký hiện trường; nhập tên, chức vụ, chọn mức hài lòng, ký là hoàn tất; hoặc trả lại |
| CU-01, EQ-01, RP-01, AD-01, SLA-01 | Khách hàng, thiết bị, báo cáo, người dùng, mức SLA | Theo đặc tả | Mẫu | Một trang danh sách dữ liệu mẫu để menu không trống |

- Không có trong bản mẫu: TK-05 (hủy), TK-11, EM-02 đến EM-05, kho, tài liệu kỹ thuật.
- Thao tác có nút trong bảng 10.3 nhưng chưa làm (tạm dừng, sửa giờ hẹn, sửa giờ hiệu lực, gọi chi nhánh, điều phối lại): vẫn hiện nút, bấm thì báo "Có ở bản chính thức".
- **Người làm bước tiếp theo:** sau mô phỏng thư, giao việc, gửi duyệt, lưu nhận xét nội bộ hoặc trả lại, hiện mã ticket và người làm tiếp. Có tài khoản mẫu phù hợp thì hiện nút "Chuyển sang <tài khoản>" mở đúng chi tiết. Đang đúng người thì hiện link. Sau duyệt hoặc ký hoàn tất chỉ báo "Đã hoàn thành".
- **Mọi màn có trạng thái** đang tải (khung xương theo bố cục thật), rỗng (chữ hướng dẫn; rỗng do lọc có nút "Xóa bộ lọc"), lỗi (nút "Thử lại", giữ dữ liệu đã nhập), đang lưu (khóa nút gửi).

## B5. Vai trò và tài khoản mẫu

| Tài khoản mẫu | Vai trò | Phạm vi |
|---|---|---|
| Quản trị | `ADMIN` | Tất cả trạm |
| Điều phối viên Miền Bắc | `COORD` | Trạm Miền Bắc |
| KTV Miền Bắc (2 người) | `ENG` | Trạm Miền Bắc |
| Người ký Ngân hàng A | `CUSTOMER_SIGNER` | Ngân hàng A |

- Đổi vai trò: nút "Đổi vai trò" trên thanh đầu trang, không phải đăng xuất và gõ lại. Đổi xong xóa sạch dữ liệu đã tải của người trước.
- Phạm vi vẫn thực thi trong giả lập. Điều phối viên Miền Bắc chỉ thấy ticket, KTV, thư của Miền Bắc; quản trị thấy cả 3 trạm; người ký Ngân hàng A chỉ thấy ticket chờ ký của Ngân hàng A và không thấy nhận xét nội bộ. Không có tài khoản `TEAM_LEAD`.
- Luồng ký theo D7 và FR-M5-91:
  - Ngân hàng A cấu hình `signature_stage = BOTH`: KTV và cán bộ chi nhánh ký tại hiện trường; điều phối viên kiểm biên bản, ghi nhận xét nội bộ hoặc trả lại (không có nút "Duyệt"); người ký ngân hàng ký là hoàn tất. Chủ dự án giữ luồng này ngày 14/12/2026; ý "điều phối viên duyệt trước rồi ngân hàng ký" để xem xét sau.
  - Ngân hàng B là `BEFORE_SUBMIT`: điều phối viên bấm "Duyệt" (ghi mức hài lòng, nhận xét) để hoàn tất.
  - Ngân hàng C là `AT_APPROVAL`: không ký tại hiện trường. Bản mẫu không có tài khoản người ký Ngân hàng C, nên ticket của C dừng ở chờ ký; điều phối viên vẫn nhận xét, trả lại được.
  - Bị trả lại thì chữ ký hiện trường còn hiệu lực được giữ: KTV sửa, hoàn tất lại, gửi lại không phải quay lại chi nhánh ký.
  - Thứ tự và điều kiện chuyển trạng thái theo đúng bảng 5.5.1.

## B6. Dữ liệu tự dựng

- **Tổ chức:** 3 trạm Miền Bắc, Miền Trung, Miền Nam, đúng cơ cấu thật của VPM; 3 ngân hàng giả A, B, C (trang khách hàng vì thế chỉ có 3 dòng), mỗi ngân hàng vài chục chi nhánh; khoảng 60 máy ATM, CDM, VTM, CRS; khoảng 15 KTV chia theo trạm.
- **Ticket:** khoảng 40 ticket rải đều mọi trạng thái trong 30 ngày gần nhất. Tính mốc theo giờ Việt Nam khi khởi tạo hoặc làm lại. Qua ngày vẫn giữ dữ liệu đã lưu, tính lại bộ lọc "Hôm nay" và cờ quá hạn khi đọc. Ở Miền Bắc luôn có sẵn: ticket chờ duyệt của cả 3 ngân hàng, mỗi KTV mẫu có việc, vài ticket quá hạn, một ticket bị trả lại.
- **Thư cảnh báo:** khoảng 20 thư, theo dạng thư trong `docs/test-emails/` đã ẩn danh, đổi tên ngân hàng và máy cho khớp dữ liệu mẫu.
- **Ảnh và chữ ký:** 4 ảnh mẫu là tệp tĩnh chỉ có trong bản mẫu, dữ liệu chỉ lưu tên ảnh. Chữ ký chỉ lưu chuỗi đường nét đã kiểm, hiển thị bằng thẻ SVG của React, không chèn HTML. Ô ký ghi "Dữ liệu mẫu, chỉ vẽ nét thử".
- **Dữ liệu người thử nhập:** ô số điện thoại, email điền sẵn giá trị mẫu; giả lập từ chối số chưa che và email khác `@example.com`.
- **Lưu và làm lại:**
  - Thao tác của người xem lưu `localStorage` trong trình duyệt của họ, có kiểm dung lượng, không ảnh hưởng người khác.
  - Nút "Làm lại từ đầu" đưa về dữ liệu ban đầu.
- **Người làm tự quyết:** cách trình bày biểu đồ và phần dữ liệu chưa quy định trong kế hoạch đợt 1.3.

## B7. Kiểm thử riêng của bản mẫu

Playwright chạy một luồng từ đầu đến cuối trên bản build mẫu: thư mới đến, giao việc, KTV xử lý và ký, gửi duyệt, điều phối viên ghi nhận xét nội bộ, ngân hàng ký, ticket thành `SUCCESS`. Đổi người bằng nút "Chuyển sang" của thông báo bước tiếp theo. Có thêm ca bị trả lại rồi gửi lại không ký lại, và ảnh chụp các trạng thái đông dữ liệu, rỗng, lỗi.

## B8. Đưa lên mạng

- Cloudflare Pages, một project riêng cho bản mẫu, build với `VITE_MOCK_API` bật.
- Có thẻ `noindex` và header `X-Robots-Tag: noindex` qua `_headers`; `_redirects` đưa mọi đường dẫn về `index.html` để tải lại trang con không lỗi.
- Khóa bằng Cloudflare Access, chỉ email trong danh sách chủ dự án đưa mới mở được.
- Kế hoạch chỉ chuẩn bị cấu hình và hướng dẫn. Việc tạo project, triển khai, nhập danh sách email do trưởng nhóm làm khi chủ dự án đồng ý và đưa danh sách.

## B9. Vị trí trong lộ trình

- Theo đặc tả, màn ticket thuộc GĐ3, trang chủ thuộc GĐ5. Bản mẫu dựng trước với dữ liệu giả. Đến GĐ3 và GĐ5, các màn này nối API thật và chỉnh theo kiểu dữ liệu chốt lúc đó.
- Đợt 1.3 gồm khung web dùng chung (phần A) và bản mẫu này. Các màn quản trị GĐ1 nối API thật (người dùng, trạm, nhóm, danh mục, khách hàng, thiết bị, SLA) dùng lại khung đó ở đợt sau. Kế hoạch chi tiết: [`docs/plans/gd1/1-3-khung-web-ban-mau.md`](../../plans/gd1/1-3-khung-web-ban-mau.md).

## B10. Bản mẫu làm gọn

Đề xuất của trưởng nhóm 14/12/2026, để bản mẫu không nặng thêm ở chỗ người xem không thấy. Gói `packages/ticket-rules` vẫn làm đủ theo đặc tả; GĐ3 làm đủ các phần dưới trên máy chủ thật.
- Mỗi mốc giờ chỉ ghi một giờ; không tách giờ bấm thật và giờ hiệu lực, không tính cờ bấm dồn `BAM_DON` (D14).
- Chỉ giao việc từ `NEW`. Giao lại từ `REJECTED` (xóa mốc giờ, vô hiệu chữ ký) và điều phối lại chỉ hiện nút.
- Không ký hàng loạt, không hủy ticket, không tạm dừng, không sửa giờ hẹn hay giờ hiệu lực, không gọi chi nhánh.
- `GET /tickets/{id}` trả gộp các khối chi tiết thay vì gọi từng bảng con.
- Hạn xử lý tính đơn giản: chỉ tính cho ticket sửa chữa, lấy giờ hẹn SLM (hoặc giờ nhận) cộng số giờ cam kết TAT. Thiếu cả hai giờ thì chưa có hạn, không gắn cờ quá hạn. Không xét lịch làm việc, ngày lễ, tạm dừng. Không đổi giờ cam kết khi có linh kiện thay. KTV chọn trạng thái giải pháp, không tự suy từ linh kiện.
- Số việc đang làm của KTV ở hộp giao việc đếm tạm từ danh sách ticket.
- Không có tài khoản `TEAM_LEAD` hay người ký Ngân hàng C.
