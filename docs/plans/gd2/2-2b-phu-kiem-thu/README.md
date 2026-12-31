# GĐ2 đợt 2.2b – Phủ kiểm thử back-end và front-end

> **Trạng thái:** chủ dự án duyệt phương án 28/12/2026. Task 01, 02 làm trước đợt 2.3; Task 03–07 chạy song song với 2.3; Task 08 làm đầu GĐ3; Task 09, 10 là hai chốt nghiệp vụ. Theo dõi ở #269. Đối chiếu mã ở `22845bb`.

**Mục tiêu:** không yêu cầu, API, quyền, mã lỗi, màn hình, việc nền hay migration nào đã đến đợt mà thiếu ca kiểm trong im lặng.

**Căn cứ:** đặc tả mục 3.3, 5, 8, 9.2, 11, 13, Phụ lục B; `AGENTS.md` mục 6.

## Xong đợt khi

1. Mỗi API có đúng một dòng trong bảng quyền viết từ đặc tả; CI gọi thật từng API để kiểm 401, 403 và qua guard.
2. Mỗi route web cần đăng nhập có một hợp đồng trong bộ kiểm phân quyền trên trình duyệt, tiếng Việt và Anh.
3. 155 yêu cầu (144 `FR-M*`, 11 `FR-APP-*`) đều có trạng thái. Yêu cầu của phần đã xong được tách thành điều kiện, mỗi điều kiện trỏ tới ít nhất một ca kiểm có tên; điều kiện thiếu ca thì có issue. Trước GĐ3 không còn điều kiện nào thiếu.
4. Mọi mã lỗi, hàng đợi nền, migration có ca kiểm; thêm mới mà thiếu thì `pnpm lint` hoặc `pnpm test` đỏ.
5. Các ca về hàng đợi, quyền, khóa và đồng thời ở Task 03, 04 xanh trên PostgreSQL; ca biên 20.000 dòng Excel xanh ở kiểm thử đơn vị.
6. CI xanh; job `web` không quá 15 phút.

**Không làm:** đặt chỉ tiêu 100% dòng mã; viết lại ca đang xanh; reporter riêng cho e2e thật (`playwright.real.config.ts` cấm, tránh lộ mật khẩu tạm); chạy ba trình duyệt trên mỗi PR.

**Không bảo đảm được bằng đợt này:** nghiệp vụ chưa ghi hoặc ghi sai ở đặc tả, điện thoại và mạng thật, hộp thư thật. Vẫn cần chạy thử theo đặc tả 13.4.

## Quyết định chung

| Mã | Quyết định |
|---|---|
| P1 | Đáp án (quyền, kết quả mong đợi) viết từ đặc tả, không sinh từ mã. Người soát đối chiếu đáp án với đặc tả |
| P2 | Danh sách phải kiểm thì máy đọc từ mã và đặc tả. Phần viết tay chỉ là điều kiện và ca kiểm tương ứng |
| P3 | Dữ liệu truy vết ở `scripts/traceability/`, mỗi nhóm một tệp JSON, để nhiều người làm cùng lúc không đụng nhau. Báo cáo in ra khi chạy lệnh, không lưu Markdown |
| P4 | Ca khóa, đồng thời phải chạy trên PostgreSQL (job `api-postgres`); ca xanh chỉ trên PGlite không tính là bằng chứng |
| P5 | Ca gọi hàng trăm lần API dùng `fetch` tới `testApp.app.getUrl()` để giữ một kết nối. `supertest` mở kết nối mới mỗi lần, trên Windows treo ngẫu nhiên |
| P6 | Mỗi ca mới có một cách làm sai mã khiến nó đỏ, dán dòng `FAIL` thật vào PR |
| P7 | Thấy lỗi thật khi viết ca: mở issue, ghi vào PR, không sửa mã chạy thật trong cùng PR (trừ Task 04, 05, 09, 10) |

## Thư viện
Task 01–06, 09, 10 không thêm thư viện. So bảng với migration dùng `drizzle-kit/api` đã có trong kho; `drizzle-kit check` không dùng được vì chỉ so các migration với nhau. Task 07 cần `@vitest/coverage-v8` và `fast-check`: tra phiên bản, giấy phép, lỗ hổng, dung lượng lúc viết chi tiết task. Trợ năng không dùng `axe-core` (giấy phép MPL-2.0).

## Task

| Task | Việc | Issue | Phụ thuộc | Cỡ | Chủ dự án duyệt PR |
|---|---|---|---|---|---|
| [01](task-01-cong-quyen-api-migration.md) | Cổng quyền API và migration | #270 | – | Nhỏ | Không |
| [02](task-02-man-thu-phan-quyen.md) | Sáu màn thư vào bộ kiểm phân quyền | #271 | – | Nhỏ | Không |
| [03](task-03-ca-rui-ro-cao.md) | Ca kiểm cho các chỗ hở | mở khi giao | – | Vừa | Không |
| [04](task-04-nhap-lien-he-cung-luc.md) | Nhập Excel cùng lúc không tạo trùng | mở khi giao | – | Nhỏ | Không |
| [05](task-05-guard-mac-dinh-dong.md) | API quên khai quyền thì từ chối | mở khi giao | 01 | Nhỏ | **Có** (mã phân quyền) |
| [06](task-06-truy-vet.md) | Truy vết yêu cầu → ca kiểm | mở khi giao | 01, 02 | Lớn, 3 PR | Không |
| [07](task-07-do-phu-ma.md) | Đo độ phủ mã, kiểm theo tính chất | #393, #411 | – | Vừa, 2 PR | 07-1: Không; 07-2: **Có** (`.github/`) |
| [08](task-08-chay-dem.md) | Chạy đêm nhiều trình duyệt, trợ năng | mở khi giao | 02 | Vừa | **Có** (`.github/`) |
| [09](task-09-pham-vi-lich.md) | Lịch làm việc theo phạm vi trạm | mở khi giao | 01 | Vừa | **Có** (đặc tả, phân quyền) |
| [10](task-10-phien-ban-nhom-tram.md) | Kiểm phiên bản khi sửa nhóm và trạm | mở khi giao, #134 | 01 | Vừa | **Có** (đặc tả, migration) |

Phần 06b, 06c của Task 06 có tệp riêng: [06b](task-06b-truy-vet-m2-m4.md), [06c](task-06c-truy-vet-m5.md). Task 07 có kế hoạch chi tiết ở PR riêng (#393); Task 08 mới ở mức khung, viết chi tiết khi sắp giao, theo "Ba tầng kế hoạch".

**Gộp:** từng PR, chờ CI `dev` xanh. 01 trước 05 và 09 (cùng dựa vào bảng quyền). 03 và 04 cùng đụng `apps/api/test/m3/`: 03 chỉ sửa `record-version.e2e.test.ts`, 04 chỉ sửa `import-writer-verification.e2e.test.ts`.

## Giao việc

| Task | Viết | Soát |
|---|---|---|
| 01, 03, 04, 05, 09, 10 | Claude | Codex `gpt-6.3-astra`, `high` (phân quyền, đồng thời) |
| 02, 06, 07, 08 | Claude | Codex `gpt-6.2-sol`, `medium`; Task 02 dùng `high` |

Từ 04/01/2027 người viết theo bảng model của trưởng nhóm lúc đó.
