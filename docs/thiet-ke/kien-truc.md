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

CSDL có hai tài khoản. `vpm` là chủ mọi bảng: lệnh `migrate` dùng để đổi cấu trúc CSDL và cấp quyền, hai script sao lưu, phục hồi cũng dùng. `vpm_app` là tài khoản của `api` và `worker`: đọc, ghi dữ liệu, không đổi được cấu trúc; với `audit_log` chỉ đọc và thêm dòng. `migrate` là lệnh riêng, chạy trước `api`; khi triển khai, `api` không tự đổi cấu trúc CSDL mà dừng nếu còn thiếu migration. Danh sách quyền ở `apps/api/src/db/app-grants.ts`, cách chạy ở `deploy/README.md`.

### 1.1 Ngữ cảnh (C4 mức 1)

Ai dùng hệ thống và hệ thống nối với bên ngoài nào. Giai đoạn ghi theo đặc tả mục 2.4.

```mermaid
flowchart LR
  subgraph ND[Người dùng nội bộ VPM]
    AD[Quản trị<br/>ADMIN, TECH_DOC]
    CO[Điều phối<br/>COORD]
    KT[KTV, trưởng nhóm<br/>ENG, TEAM_LEAD]
    KH[Kho<br/>WH_MGR, WH_KEEPER – GĐ6]
  end
  TMS[TMS ngân hàng<br/>gửi thư cảnh báo]
  GM[Gmail – Google Workspace<br/>hộp thư nhận cảnh báo]
  VPM[[Hệ thống VPM Service]]
  KY[Phía ngân hàng<br/>CUSTOMER_SIGNER, CUSTOMER_MGR – GĐ3]
  NB[Người nhận phía ngân hàng<br/>thư báo trạng thái – GĐ3]
  IS[iService<br/>hệ thống cũ]
  TMS -->|thư cảnh báo| GM
  GM -->|Gmail API, dự phòng IMAP – GĐ2| VPM
  ND --> VPM
  KY -->|xem, ký xác nhận| VPM
  VPM -->|thư 7 sự kiện vòng đời – GĐ3| NB
  IS -.->|nhập dữ liệu cũ bằng Excel, chạy song song khi chuyển đổi – mục 12| VPM
```

### 1.2 Thành phần (C4 mức 2)

Request đi qua đâu và mỗi khối làm một việc gì. **Nét liền = đã có mã; nét đứt = chưa có mã**, kèm giai đoạn hoặc đợt dự kiến. Đóng mỗi đợt thì cập nhật nét của khối vừa xong.

```mermaid
flowchart TB
  subgraph DEV[Trình duyệt máy tính và điện thoại]
    WEB[PWA VPM Service<br/>React – apps/web – GĐ1 đợt 1.3]
  end
  CADDY[Caddy<br/>HTTPS, phục vụ bản build web<br/>khi triển khai thử]
  API[api – NestJS<br/>REST /api/v1, phân quyền<br/>GĐ1 đợt 1.2, thư – GĐ2 đợt 2.2]
  WK[worker – NestJS + pg-boss<br/>xử lý thư – GĐ2 đợt 2.1<br/>quét hộp thư – đợt 2.3<br/>SLA, PDF, thông báo – sau]
  EP[packages/email-parser<br/>lõi phân tích thư thuần]
  PG[(PostgreSQL<br/>dữ liệu, hàng đợi pg-boss, nhật ký<br/>GĐ1 đợt 1.2)]
  S3[(Lưu tệp S3<br/>.eml mã hóa – GĐ2 đợt 2.1<br/>ảnh, chữ ký, PDF – sau)]
  GM[Gmail API / IMAP<br/>GĐ2 đợt 2.3]
  SMTP[Máy chủ gửi thư<br/>tên miền riêng, SPF/DKIM/DMARC – GĐ3]
  UK[Uptime Kuma<br/>khi triển khai thử]
  WEB -->|HTTPS: trang web và /api/v1| CADDY
  CADDY -->|/api/v1| API
  API --> PG
  API -->|đọc .eml| S3
  API -.->|ảnh, chữ ký, PDF| S3
  WK --> PG
  WK -->|lưu .eml| S3
  WK -.->|đọc thư| GM
  WK -->|phân tích| EP
  WK -.->|thư báo trạng thái| SMTP
  UK -.->|kiểm tra sống còn| CADDY
  classDef chuaco stroke-dasharray: 5 5
  class CADDY,GM,SMTP,UK chuaco
```

## 2. Luồng chính

```mermaid
flowchart LR
  G[Gmail TMS] -->|watch + quét 1 phút| W[worker: thu thư]
  W -->|.eml mã hóa| S3[(Lưu tệp S3)]
  W --> EM[(email_message)]
  W --> P[lõi phân tích thư<br/>packages/email-parser]
  P --> K[khớp thiết bị M3<br/>làm giàu M2, M4]
  K --> V[vòng đời INC<br/>chế độ chạy]
  V -->|TU_DONG| T[(ticket M5)]
  V -->|HO_TRO: chờ xác nhận| Q[hàng đợi EM-02]
  V -->|lỗi, D10, không khớp| Q
  Q -->|điều phối viên xác nhận| T
  T --> D[điều phối M5] --> A[app KTV] --> K2[ký xác nhận] --> R[duyệt]
  T --> SLA[bộ tính SLA M6] --> RP[báo cáo M9]
  T --> N[thông báo M7]
```

Ở chế độ `HO_TRO` không có ticket nháp trong bảng `ticket`: đề xuất nằm trong `email_message.parsed` đến khi điều phối viên xác nhận (thiết kế bộ đọc email §10).

Theo giai đoạn (đặc tả mục 2.4): GĐ1 có lõi phân tích thư và nền tảng M1–M4; GĐ2 nối Gmail, lưu thư, khớp thiết bị, hàng đợi tay ở chế độ `OFF`/`CHAY_THU` (chưa ghi bảng ticket); GĐ3 bật tạo ticket thật và toàn bộ vòng đời.

## 3. Bản đồ mã

```
apps/api/src/
  main.ts              khởi động API
  worker.ts            khởi động tiến trình nền (pg-boss); không chạy migration, chờ API chạy xong
  jobs/                hàng đợi nền
  storage/             lưu tệp chuẩn S3, tự mã hóa
  common/              lỗi chuẩn, kiểm đầu vào, che dữ liệu nhạy cảm trong log, mã hóa, nhập/xuất Excel (không phụ thuộc module nghiệp vụ)
  modules/
    m1-platform/       M1: đăng nhập, người dùng, vai trò động, trạm, nhóm KTV, danh mục, cấu hình, nhật ký
      core/            dịch vụ nền dùng chung toàn API (module @Global): phiên, phân quyền (guard), phạm vi, nhật ký, cấu hình, danh mục – không nhập module nghiệp vụ (kế hoạch đợt 1.2, K10)
    m2-customers/      M2: khách hàng, chi nhánh, liên hệ, customer_config
    m3-equipment/      M3: thiết bị, module, liên hệ thiết bị, tra cứu theo Terminal No.
    m4-sla-config/     M4: mức SLA, giờ cam kết, lịch làm việc, ngày lễ
    m5-tickets/        M5: ticket, vòng đời, điều phối, tạm dừng, linh kiện, đính kèm, chữ ký
      email/           M5 mục 5.5.2: thu nhận thư qua cổng MailSource (đợt 2.1 mới có nguồn đọc tệp cho kiểm thử; Gmail, dự phòng IMAP – D35 ở đợt 2.3), lưu và xử lý thư (gọi packages/email-parser); API xem, xử lý thư, mẫu và giám sát (đợt 2.2)
    m6-sla-engine/     M6: gọi packages/sla-engine, lưu ticket_sla_result
    m7-notifications/  M7
    m8-dashboard/      M8
    m9-reports/        M9
    m10-inventory/     M10
    m11-documents/     M11
  migrations/          thay đổi cấu trúc CSDL có phiên bản (cần chủ dự án duyệt)
apps/web/src/
  i18n/{vi,en}/*.json     chữ hiển thị song ngữ, mỗi nhóm một tệp
  pages/<nhóm>/           màn hình theo nhóm chức năng (ví dụ mailbox: EM-01, EM-02; email-templates: EM-04)
packages/
  shared/              mã trạng thái, cờ, lý do (giữ nguyên tên đặc tả), kiểu dữ liệu dùng chung web–API
  email-parser/        lõi phân tích thư thuần: lọc header, phân tích HTML mẫu tpbank-tms, vòng đời INC, cờ lặp
  sla-engine/          đếm giờ làm việc (GĐ2), bộ tính SLA thuần theo FR-M6-01 (GĐ3)
  api-client/          hàm gọi API dùng chung cho web và ứng dụng di động
  ticket-rules/        quy tắc ticket phía máy: nút nào hiện ở trạng thái nào
```

Mỗi thư mục `mN-...` tương ứng đúng một module đặc tả; tên bảng, cột, mã theo đặc tả mục 6–7. Khi một thư mục có luật riêng, đặt `AGENTS.md` ngay trong thư mục đó.

### 3.1 Ứng dụng di động và đa nền tảng

Lộ trình theo quyết định D35 và đặc tả mục 10; chưa tạo thư mục cho bước chưa chốt thời điểm.

| Bước | Khi nào | Mã nằm ở đâu |
|---|---|---|
| 1. PWA | Bản đầu (GĐ1–GĐ3) | `apps/web`: một bộ mã React cho máy tính và điện thoại |
| 2. Capacitor (app Android/iOS) | Khi cần thông báo đẩy ổn định hơn, gửi ngầm khi có sóng lại hoặc tính năng máy | Vẫn là mã `apps/web`; Capacitor bọc bản build, thêm `android/`, `ios/` (hoặc một `apps/mobile` mỏng) |
| 3. React Native | Chỉ khi nhu cầu vượt quá bước 2 | `apps/mobile` mới; viết lại giao diện, dùng lại `packages/*` và toàn bộ API |

Để đổi nền tảng chỉ phải viết lại giao diện: gọi API (hàm và kiểu trả về), hàng chờ lệnh khi mất sóng (FR-APP-02) và quy tắc nghiệp vụ phía máy (nút nào hiện ở trạng thái nào, nén ảnh) viết bằng TypeScript thuần trong `packages/`, không gắn vào component React hay service worker. Tên và ranh giới các gói này chốt ở kế hoạch đợt 1.3.

## 4. Ranh giới và bất biến

1. **Không gọi chéo CSDL:** module chỉ đọc/ghi bảng của mình; cần dữ liệu module khác thì gọi service mà module đó xuất ra (ví dụ M5 khớp thiết bị qua service của M3). Phụ thuộc giữa module đi **một chiều**: M5 không gọi ngược M6/M7 – M5 phát sự kiện (việc pg-boss hoặc sự kiện nội bộ) để M6 tính SLA, M7 gửi thông báo. Ngoại lệ đọc: M8/M9 chỉ đọc, được dùng truy vấn tổng hợp hoặc view SQL trên bảng của module khác để đạt yêu cầu tốc độ (đặc tả 11.3); không ghi.
2. **Lõi thuần:** `packages/email-parser` và `packages/sla-engine` không nhập NestJS, CSDL, mạng hay hệ thống tệp; mọi cấu hình (danh sách người gửi, quy tắc D10, lịch làm việc…) truyền qua tham số. Nhờ vậy kiểm thử được bằng dữ liệu mẫu và tính lại được bất kỳ lúc nào.
3. **Phân quyền ở máy chủ cho mọi API:** guard chung kiểm bộ quyền động (D36), phạm vi trạm kế thừa trạm con (D37) và nhóm KTV (D38) theo ma trận đặc tả mục 3.3; riêng `CUSTOMER_SIGNER` lọc cứng theo `customer_id` + `user_branch` và chỉ ticket ở `APPROVAL` (đặc tả 3.2–3.3, D7, D31), không theo trạm; `CUSTOMER_MGR` cũng lọc cứng theo `customer_id` + `user_branch` nhưng ở mọi trạng thái, và chỉ gọi được nhóm API riêng `/bank/*` trả theo danh sách trường được phép (D66); giao diện ẩn nút chỉ là phụ. Cây trạm không đổi trong lúc một lệnh ghi đang chạy (#250): lệnh ghi thường (`verifyWriterInTx`) giữ khóa cây trạm (`M1_STATION_TREE`) ở chế độ chia sẻ từ lúc tính phạm vi đến hết giao dịch; lệnh ghi về người dùng, quyền, nhóm (`verifyInTx`) giữ một mình khóa `RBAC_ADMIN`; tạo trạm hoặc đổi trạm cha giữ một mình cả hai khóa. API ghi mới phải đi qua một trong hai hàm này.
4. **Thời gian:** lưu `timestamptz` (UTC); tính và hiển thị theo `+07:00` khi đặc tả yêu cầu (mã ticket, lịch làm việc, giờ trong thư TMS).
5. **Việc nền chạy lại an toàn:** mỗi việc có khóa chống trùng (`gmail_message_id`, `rfc_message_id` có điều kiện theo thiết kế bộ đọc email §12.3, `(customer_id, reference_no)` cho ticket từ GĐ3); chạy lại không tạo bản ghi thứ hai.
6. **Mã nghiệp vụ một chỗ:** mã trạng thái, cờ, lý do của đặc tả (mục 6–7) định nghĩa ở `packages/shared`, giữ nguyên tên (`CHO_XAC_NHAN`, `CANH_BAO_LAP`, `RE_FW`…); mã nội bộ của một gói lõi (ví dụ nhánh vòng đời INC `TAO_MOI`, `BO_TRUNG` của bộ đọc thư) đặt trong gói đó.
7. **Chữ hiển thị** qua tệp ngôn ngữ vi/en, không viết cứng.
8. **An toàn (OWASP ASVS L2):** truy vấn tham số hóa; kiểm đầu vào ở API; bí mật trong `.env`; log che SĐT, email, không ghi nội dung thư; `.eml` lưu mã hóa, giữ 24 tháng.
9. **Logic không nằm trong giao diện:** component React chỉ hiển thị và nhận thao tác; gọi API, hàng chờ mất sóng và quy tắc nghiệp vụ phía máy ở `packages/` (mục 3.1).

## 5. Kiểm thử và CI

- Vitest cho mọi gói; kiểm thử viết trước (TDD).
- GitHub Actions chạy cho mọi PR: cài đặt, lint, typecheck, toàn bộ kiểm thử. Bộ đọc email phải khớp **100% bộ 70 thư mẫu** (`docs/test-emails/expected.json`).
- Kiểm thử chỉ dùng dữ liệu ẩn danh trong `docs/test-emails/` và dữ liệu tự dựng (`example.com`, số `0900000…`).

## 6. Điểm còn mở

| # | Điểm | Đề xuất | Chốt khi |
|---|---|---|---|
| 1 | Thư viện truy cập CSDL và migration | Drizzle ORM + drizzle-kit (viết bằng TypeScript, truy vấn tham số hóa, migration là tệp SQL đọc được) | **Chốt** ở [kế hoạch đợt 1.2](../plans/gd1/1-2-nen-tang-api.md) K1–K2 (kiểm thử bằng PGlite, CI thêm PostgreSQL thật) |
| 2 | Nơi đặt máy chủ và dịch vụ lưu tệp S3 | Theo đánh giá pháp lý dữ liệu (đặc tả 16.1 dòng 21) | Trước khi triển khai thử |
| 3 | Bảo vệ nhánh trên GitHub (gói Pro) | Bật khi có nhiều người/agent cùng đẩy mã | Khi CI chạy ổn định |
| 4 | TypeScript 7 với NestJS và typescript-eslint | Dùng bản TypeScript mới nhất mà cả hai hỗ trợ; ghi rõ trong PR dựng monorepo | Task 1 kế hoạch GĐ1 đợt 1.1 |
| 5 | Phiên đăng nhập và chống CSRF | Cookie phiên `HttpOnly` + `SameSite`, kèm khóa chống CSRF (đặc tả 11.1–11.2) | **Chốt** ở kế hoạch đợt 1.2 K3–K5 |
| 6 | Thư viện kiểm đầu vào dùng chung web–API | Một thư viện schema (ví dụ `zod`) đặt trong `packages/shared` | **Chốt** zod 4 ở kế hoạch đợt 1.2 K6 |
| 7 | Đóng gói ESM giữa NestJS và `packages/*` | Đợt 1.1 cho `exports` trỏ thẳng mã TypeScript; chốt cách build khi dựng API | **Chốt** ở kế hoạch đợt 1.2 K7 (mỗi gói build ra `dist/`) |
| 8 | Mã hóa tầng ứng dụng cho `.eml` và `bios_password_enc` | Khóa ngoài CSDL (`.env`), AES-GCM, có cách xoay khóa | **Chốt** ở kế hoạch đợt 1.2 K8 (`bios_password_enc` từ đợt 1.2, `.eml` từ GĐ2 đợt 2.1) |
