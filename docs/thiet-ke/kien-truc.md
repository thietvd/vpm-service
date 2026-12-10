# Kiến trúc hệ thống VPM Service

Tài liệu này là bản đồ chung cho mọi module: hệ thống gồm những thành phần nào, dữ liệu đi qua đâu, mã đặt ở đâu và những luật không được phá. Chi tiết từng module ở các file thiết kế riêng trong thư mục này; yêu cầu gốc ở [đặc tả](../dac-ta-he-thong-vpm.md) (khi khác nhau, đặc tả là chuẩn).

## 1. Thành phần

Công nghệ theo quyết định **D35** (không đổi khi chưa được duyệt): TypeScript strict toàn bộ, Node.js LTS, pnpm workspace; kiến trúc **một khối (monolith) chia module**.

| Thành phần | Công nghệ | Vai trò |
|---|---|---|
| Máy chủ API | NestJS | REST API cho web và app (đặc tả mục 9), phân quyền, nghiệp vụ M1–M11 |
| Tiến trình nền | NestJS (cùng mã, chạy riêng tiến trình) + pg-boss | Thu thư Gmail, phân tích thư, tính lại SLA, tạo PDF, gửi thông báo, xuất dữ liệu định kỳ |
| CSDL | PostgreSQL | Dữ liệu nghiệp vụ, hàng đợi pg-boss, nhật ký |
| Lưu tệp | Dịch vụ tương thích S3 | Thư thô `.eml` (mã hóa), ảnh, chữ ký, PDF, tài liệu |
| Giao diện | React, PWA "VPM Service" | Một ứng dụng cho mọi vai trò: giao diện máy tính cho điều phối/quản trị, giao diện điện thoại cho KTV (sau này đóng gói Capacitor) |
| Cổng vào | Caddy | HTTPS, chuyển tiếp tới API và tệp tĩnh của web |
| Giám sát | Uptime Kuma | Kiểm tra sống còn, cảnh báo khi dừng |
| Nguồn thư | Gmail API (Google Workspace, D19), dự phòng IMAP | Hộp thư nhận cảnh báo TMS |

Triển khai bằng Docker (mỗi thành phần một container: `caddy`, `api`, `worker`, `postgres`, lưu tệp S3). `api` và `worker` dùng chung một ảnh, khác lệnh khởi động. Nơi đặt máy chủ còn mở (đặc tả 16.1 dòng 21).

## 2. Luồng chính

```mermaid
flowchart LR
  G[Gmail TMS] -->|watch + quét 1 phút| W[worker: thu thư]
  W -->|.eml mã hóa| S3[(Lưu tệp S3)]
  W --> EM[(email_message)]
  W --> P[lõi phân tích thư<br/>packages/email-parser]
  P --> K[khớp thiết bị M3<br/>làm giàu M2, M4]
  K --> V[vòng đời INC<br/>chế độ chạy]
  V -->|HO_TRO / TU_DONG| T[(ticket M5)]
  V -->|lỗi, D10, không khớp| Q[hàng đợi tay EM-02]
  Q --> T
  T --> D[điều phối M5] --> A[app KTV] --> K2[ký xác nhận] --> R[duyệt]
  T --> SLA[bộ tính SLA M6] --> RP[báo cáo M9]
  T --> N[thông báo M7]
```

Theo giai đoạn (đặc tả mục 2.4): GĐ1 có lõi phân tích thư và nền tảng M1–M4; GĐ2 nối Gmail, lưu thư, khớp thiết bị, hàng đợi tay ở chế độ `OFF`/`CHAY_THU` (chưa ghi bảng ticket); GĐ3 bật tạo ticket thật và toàn bộ vòng đời.

## 3. Bản đồ mã

```
apps/api/src/
  main.ts              khởi động API
  worker.ts            khởi động tiến trình nền (pg-boss)
  common/              phân quyền (guard), che dữ liệu nhạy cảm trong log, cấu hình, lỗi chuẩn
  modules/
    m1-platform/       M1: đăng nhập, người dùng, vai trò động, trạm, nhóm KTV, danh mục, cấu hình, nhật ký
    m2-customers/      M2: khách hàng, chi nhánh, liên hệ, customer_config
    m3-equipment/      M3: thiết bị, module, liên hệ thiết bị, tra cứu theo Terminal No.
    m4-sla-config/     M4: mức SLA, giờ cam kết, lịch làm việc, ngày lễ
    m5-tickets/        M5: ticket, vòng đời, điều phối, tạm dừng, linh kiện, đính kèm, chữ ký
      email/           M5 mục 5.5.2: thu thư, lưu thư, hàng đợi tay (gọi packages/email-parser)
    m6-sla-engine/     M6: gọi packages/sla-engine, lưu ticket_sla_result
    m7-notifications/  M7
    m8-dashboard/      M8
    m9-reports/        M9
    m10-inventory/     M10
    m11-documents/     M11
  migrations/          thay đổi cấu trúc CSDL có phiên bản (cần chủ dự án duyệt)
apps/web/src/
  i18n/vi.json, en.json   chữ hiển thị song ngữ
  features/<mã màn hình>  theo mã màn hình đặc tả mục 8, 10 (ví dụ em-02, tk-01, app-02)
packages/
  shared/              mã trạng thái, cờ, lý do (giữ nguyên tên đặc tả), kiểu dữ liệu dùng chung web–API
  email-parser/        lõi phân tích thư thuần: lọc header, phân tích HTML mẫu tpbank-tms, vòng đời INC, cờ lặp
  sla-engine/          (GĐ3) bộ tính SLA thuần theo FR-M6-01
```

Mỗi thư mục `mN-...` tương ứng đúng một module đặc tả; tên bảng, cột, mã theo đặc tả mục 6–7. Khi một thư mục có luật riêng, đặt `AGENTS.md` ngay trong thư mục đó.

## 4. Ranh giới và bất biến

1. **Không gọi chéo CSDL:** module chỉ đọc/ghi bảng của mình; cần dữ liệu module khác thì gọi service mà module đó xuất ra (ví dụ M5 khớp thiết bị qua service của M3).
2. **Lõi thuần:** `packages/email-parser` và `packages/sla-engine` không nhập NestJS, CSDL, mạng hay hệ thống tệp; mọi cấu hình (danh sách người gửi, quy tắc D10, lịch làm việc…) truyền qua tham số. Nhờ vậy kiểm thử được bằng dữ liệu mẫu và tính lại được bất kỳ lúc nào.
3. **Phân quyền ở máy chủ cho mọi API:** guard chung kiểm bộ quyền động (D36), phạm vi trạm kế thừa trạm con (D37) và nhóm KTV (D38) theo ma trận đặc tả mục 3.3; giao diện ẩn nút chỉ là phụ.
4. **Thời gian:** lưu `timestamptz` (UTC); tính và hiển thị theo `+07:00` khi đặc tả yêu cầu (mã ticket, lịch làm việc, giờ trong thư TMS).
5. **Việc nền chạy lại an toàn:** mỗi việc có khóa chống trùng (`gmail_message_id`, `rfc_message_id`, `(customer_id, reference_no)`); chạy lại không tạo bản ghi thứ hai.
6. **Mã nghiệp vụ một chỗ:** mã trạng thái, cờ, lý do của đặc tả (mục 6–7) định nghĩa ở `packages/shared`, giữ nguyên tên (`CHO_XAC_NHAN`, `CANH_BAO_LAP`, `RE_FW`…); mã nội bộ của một gói lõi (ví dụ nhánh vòng đời INC `TAO_MOI`, `BO_TRUNG` của bộ đọc thư) đặt trong gói đó.
7. **Chữ hiển thị** qua tệp ngôn ngữ vi/en, không viết cứng.
8. **An toàn (OWASP ASVS L2):** truy vấn tham số hóa; kiểm đầu vào ở API; bí mật trong `.env`; log che SĐT, email, không ghi nội dung thư; `.eml` lưu mã hóa, giữ 24 tháng.

## 5. Kiểm thử và CI

- Vitest cho mọi gói; kiểm thử viết trước (TDD).
- GitHub Actions chạy cho mọi PR: cài đặt, lint, typecheck, toàn bộ kiểm thử. Bộ đọc email phải khớp **100% bộ 70 thư mẫu** (`docs/test-emails/expected.json`).
- Kiểm thử chỉ dùng dữ liệu ẩn danh trong `docs/test-emails/` và dữ liệu tự dựng (`example.com`, số `0900000…`).

## 6. Điểm còn mở

| # | Điểm | Đề xuất | Chốt khi |
|---|---|---|---|
| 1 | Thư viện truy cập CSDL và migration | Drizzle ORM + drizzle-kit (viết bằng TypeScript, truy vấn tham số hóa, migration là tệp SQL đọc được) | Kế hoạch GĐ1 đợt 1.2 |
| 2 | Nơi đặt máy chủ và dịch vụ lưu tệp S3 | Theo đánh giá pháp lý dữ liệu (đặc tả 16.1 dòng 21) | Trước khi triển khai thử |
| 3 | Bảo vệ nhánh trên GitHub (gói Pro) | Bật khi có nhiều người/agent cùng đẩy mã | Khi CI chạy ổn định |
| 4 | TypeScript 7 với NestJS và typescript-eslint | Dùng bản TypeScript mới nhất mà cả hai hỗ trợ; ghi rõ trong PR dựng monorepo | Task 1 kế hoạch GĐ1 đợt 1.1 |
