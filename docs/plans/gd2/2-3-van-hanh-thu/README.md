# GĐ2 đợt 2.3 – Quét hộp thư, giám sát, kiểm tay, triển khai: phần chung

> **Mới viết phần không phải chờ bên ngoài.** Mỗi task là một issue. Người làm đọc `AGENTS.md`, tệp này và tệp task của mình. Mã hiện có đối chiếu ở `dev` `12a99e5`. Phần dựa vào đợt 2.1 và 2.2 mới đối chiếu với kế hoạch của hai đợt đó. Mã cả hai đợt đã có trên `dev` (đợt 2.2 xong 28/12/2026); trưởng nhóm kiểm lại với mã đã gộp trước khi giao từng task.

**Mục tiêu:** hệ thống tự quét hộp thư, tự báo khi có trục trặc, tự xóa thư quá hạn; điều phối viên kiểm tay được kết quả đọc thư; có gói cài lên máy chủ. Xong đợt này thì nối hộp thư thật là chạy thử được.

**Căn cứ:** đặc tả FR-M1-10, FR-M5-01, 02, 09, 12, 5.7 (hai dòng về email), 9.2 (Email), 11.4, 11.5, 11.9, D28, D29, D35, D39; thiết kế [bo-doc-email.md](../../../thiet-ke/bo-doc-email.md) §4, §10, §11, §13, §14.

## Xong đợt khi

1. Nguồn thư giả lập chạy liên tục: mất kết nối rồi có lại thì không sót, không trùng thư.
2. `EM-02`, `EM-05` hiện đúng cảnh báo: chờ quá 15 phút làm việc, quá 10 thư, lâu không có thư, mất kết nối, tiến trình nền dừng.
3. Thư gốc quá hạn lưu bị xóa khỏi kho tệp; thông tin đã trích còn nguyên.
4. Điều phối viên bấm Đúng/Sai từng trường ở `EM-03`, hệ thống tự ra tỷ lệ.
5. Dựng được ảnh Docker trong CI; API, tiến trình nền, web chạy cùng nhau.
6. `pnpm lint && pnpm typecheck && pnpm build && pnpm test`, e2e và CI xanh.

**Chưa viết, chờ thông tin** (mục "Phần còn chờ"): nối hộp thư thật; nhập tệp iService ở `EM-03`; máy chủ, kho tệp, sao lưu.

**Không làm:** đẩy thông báo cảnh báo (GĐ3); chế độ `HO_TRO`, `TU_DONG`.

## Quyết định kỹ thuật

| # | Quyết định | Vì sao |
|---|---|---|
| K1 | Vòng quét chạy **trong tiến trình nền, nghỉ 60 giây sau mỗi lượt**, không dùng lịch pg-boss | Lượt quét dài không chồng lên lượt sau. Lỡ chạy hai tiến trình cũng không trùng thư, vì `ingest` gọi lại bao nhiêu lần cũng được |
| K2 | Nguồn thư báo lại kết quả từng thư qua `settle`; nguồn tự nhớ đã đọc tới đâu | Gmail nhớ bằng nhãn, IMAP nhớ bằng số thứ tự thư. Vòng quét không cần biết |
| K3 | Trạng thái kết nối lưu ở bảng `mail_source_state`, API chỉ đọc | API và tiến trình nền là hai tiến trình khác nhau |
| K4 | Xóa thư quá hạn: **xóa tệp trước, ghi CSDL sau** | Hỏng giữa chừng thì lần sau xóa lại được. Làm ngược lại thì tệp nằm mãi trong kho mà không ai biết |
| K5 | Việc xóa chạy theo lịch pg-boss, 02:00 hằng ngày | Mỗi ngày một lần, nhỡ giờ thì hôm sau làm bù. Biểu thức lịch là hằng số trong mã |
| K6 | Giờ chờ của hàng đợi tính từ **giờ nhận thư**, theo lịch của máy hiệu lực (K2 của đợt 2.2), chưa có máy thì theo lịch của khách hàng | Thiết kế M4 mục 4. Cùng một mốc với cột "Thời gian chờ" của `EM-02` |
| K7 | Hai ngưỡng hàng đợi đưa vào `SYSTEM_SETTINGS` | Đặc tả 16.1 dòng 29: cấu hình ở FR-M1-10 |
| K8 | Kết quả kiểm tay gắn với **dấu vân tay của bản máy đọc**. Bản máy đọc đổi thì phải kiểm lại, không tính vào tỷ lệ | Chạy lại thư sau khi sửa mẫu làm kết quả cũ mất nghĩa |
| K9 | Một ảnh Docker cho API và tiến trình nền, cài bằng `pnpm install --frozen-lockfile --prod --filter` | Đúng thiết kế kiến trúc mục 1. Không dùng `pnpm deploy`: với pnpm 10 của kho nó đòi đổi cách nối gói, hoặc chế độ cũ không theo hẳn tệp khóa |
| K10 | Không thêm thư viện npm | Lịch có sẵn trong `pg-boss`; giờ làm việc có `@vpm/sla-engine` |

**Thư viện:** `pg-boss` kéo theo `cron-parser` 5.10.7. Hai thông báo `GHSA-7jm7-f8vg-h8wf`, `GHSA-vh7f-3c46-hfp3` (kế hoạch 2.1) chỉ nguy hiểm khi biểu thức lịch do người lạ nhập; ở đây là hằng số. Tra lại 26/12/2026: không có trong CSDL thông báo chung của GitHub. Người làm Task 01 xem lại ở kho của gói.

**Ảnh hưởng đến hệ thống:** không thêm gói, không thêm kết nối CSDL. Ảnh Docker: phần `node_modules` của máy chủ 111 MB (đo 26/12/2026). Bộ nhớ của từng container chưa đo, Task 06 đo.

## Hợp đồng dùng chung

### Kiểu nguồn thư (Task 02, sửa `mail-source.ts` của đợt 2.1)

```ts
export type MailOutcome = IngestResult['outcome'] | 'THAT_BAI';   // THAT_BAI: ingest ném lỗi
export interface MailSource {
  list(): AsyncIterable<SourceMail>;
  /** Gọi sau mỗi thư. Nguồn chỉ được coi là đã đọc xong khi outcome khác 'LOI' và 'THAT_BAI'. */
  settle?(mail: SourceMail, outcome: MailOutcome): Promise<void>;
}
export const MAIL_SOURCE = Symbol('MAIL_SOURCE');                  // giá trị: { name: string; source: MailSource } | null
export const MAIL_SOURCE_ERRORS = ['MAILBOX_AUTH_FAILED', 'MAILBOX_UNREACHABLE', 'MAILBOX_LIST_FAILED', 'MAILBOX_SETTLE_FAILED', 'MAIL_INGEST_FAILED'] as const;
export type MailSourceErrorCode = (typeof MAIL_SOURCE_ERRORS)[number];
export class MailSourceError extends Error { constructor(readonly code: MailSourceErrorCode) }   // message = code, không cause
```

### Cột, bảng mới (đợt 2.2 dùng tới `0018`; lấy số kế tiếp khi làm)

| Task | Bảng | Nội dung |
|---|---|---|
| 01 | `email_message` | thêm `eml_deleted_at` timestamptz, null. Check: khác null thì `eml_path` phải null |
| 02 | `mail_source_state` | xem Task 02 |
| 04 | `email_review` | xem Task 04 |

### API mới

| API | Quyền | Task |
|---|---|---|
| `GET /emails/queue/alert` | `email.handle` | 03 |
| `GET /emails/health` (thêm trường) | `email_template.manage` | 03 |
| `GET /emails/reviews`, `GET /emails/reviews/summary`, `PUT /emails/{id}/review` | `email.handle` | 04 |

Đặc tả 9.2 chưa có `/queue/alert` và `/reviews`: Task 03, 04 bổ sung đúng dòng của mình, chủ dự án duyệt trong PR. `EmailReviewsController` đặt trước `EmailsController` trong `EmailApiModule` (ràng buộc chung đợt 2.2).

## Ràng buộc chung

- Giữ ràng buộc chung của [đợt 2.1](../2-1-duong-ong-xu-ly-thu/README.md#ràng-buộc-chung) và [đợt 2.2](../2-2-man-hinh-email/README.md#ràng-buộc-chung), gồm thứ tự khóa khi ghi.
- Mọi API theo thư dùng chung điều kiện phạm vi của `EmailVisibilityService` (đợt 2.2 Task 01), máy hiệu lực lấy bằng `effectiveEquipmentId`. Không viết lại.
- API ghi theo thư làm đúng khung chung của Task 03 đợt 2.2: lấy khóa xong thì tính lại phạm vi rồi mới `requireVisible` lần hai.
- Lỗi của nguồn thư chỉ còn mã. Không log địa chỉ hộp thư, tên máy chủ thư, tiêu đề.
- Kiểm thử thời gian dùng đồng hồ giả hoặc tham số `now`, không chờ thật.

## Mục lục task

| Task | Nội dung | Cần xong trước | Độ khó | Issue |
|---|---|---|---|---|
| [01](task-01-xoa-thu-qua-han.md) | Xóa thư gốc quá hạn lưu | 2.1 Task 08, 2.2 Task 03 và 05 | Vừa (xóa dữ liệu) | – |
| [02](task-02-vong-quet.md) | Vòng quét, trạng thái kết nối | 01 | Khó (bất đồng bộ) | – |
| [03](task-03-canh-bao.md) | Cảnh báo ở `EM-02`, `EM-05` | 02, 2.2 Task 06 và 08, 2.1 Task 06 | Vừa | – |
| [04](task-04-api-kiem-tay.md) | API kiểm tay | 01, 2.2 Task 02 | Khó (phạm vi, tính tỷ lệ) | – |
| [05](task-05-man-kiem-tay.md) | Màn `EM-03`, phần kiểm tay | 04, 2.2 Task 05 | Vừa | – |
| [06](task-06-goi-trien-khai.md) | Gói triển khai | 2.1 Task 06 và 08 | Vừa | – |
| [09a](task-09-sao-luu-csdl.md) | Sao lưu, phục hồi CSDL bằng tay. Trước lần nâng cấp có đổi cấu trúc CSDL | 06 | Khó (dữ liệu thật, quyền) | – |
| [10](task-10-don-tep-khong-co-dong-thu.md) | Dọn tệp thư gốc không có dòng thư. Trước khi nối hộp thư thật | 01 | Khó (xóa dữ liệu, đồng thời) | #286 |
| [11](task-11-dang-nhap-phien.md) | Đăng nhập và phiên: bốn lỗi, màn tự tải lại không giữ phiên. Đã duyệt 30/12/2026. Trước khi lên máy chủ thật | – | Khó (bảo mật, bất đồng bộ) | #112 |
| [12](task-12-tach-tai-khoan-csdl.md) | Tách tài khoản CSDL. Trước khi cài máy chủ thật. Đã duyệt 30/12/2026 | 09a | Khó (quyền, triển khai) | #332 |
| [13](task-13-canh-bao-ma-may.md) | Cảnh báo mã máy trống, trùng, sai định dạng. Trước khi chạy thử (2.4). **Chờ duyệt** | – | Vừa (cấu trúc CSDL, phạm vi) | #375 |

**Chạy song song được:** 01 và 06; rồi 02 và 04; rồi 03 và 05. Task 09a và 10 không đụng tệp mã nào của 02–05, chạy lúc nào cũng được. Task 01, 02, 04 đều có migration nên gộp lần lượt; PR sau sinh lại migration trên `dev` mới.

**Tệp nhiều task cùng sửa:**

| Tệp | Task, theo thứ tự gộp |
|---|---|
| `apps/api/src/worker.ts`, `email.module.ts` | 01, 02 |
| `apps/api/src/modules/m5-tickets/email/schema.ts`, `migrations/` | 01, 02, 04 |
| `apps/api/src/modules/m5-tickets/email/emails.controller.ts`, `email-api.module.ts` | 03, 04 |
| `apps/web/src/i18n/{vi,en}/mailbox.json`, `queries/mailbox.ts`, `endpoints/mailbox.ts` | 01 (chỉ chữ), 03, 05 |
| `apps/web/src/i18n/{vi,en}/settings.json`, `SettingsPage.test.tsx`, `e2e/real/settings.spec.ts` | 01, 03 |
| `audit.json`, `pages/audit/audit-entities.ts`, `AuditLogPage.test.tsx` | 01, 04 |
| `e2e/real/phan-quyen-gd1.spec.ts` | 03, 05 |
| `docs/thiet-ke/bo-doc-email.md` | 01 (§12.1, §14), 02 (§4, §12.1), 04 (§10, §12.1), 10 (§12.3, §14) |
| `email-health.service.ts`, `docs/dac-ta-he-thong-vpm.md` | 03, 11a. Lượt đọc mới của Task 03 cũng phải kiểm phiên như mục F của Task 11 |
| `deploy/README.md` | 06, 09a, 10 (một câu ở quyền S3) |

## Giao việc

| Task | Người viết | Người soát | Vì sao effort này |
|---|---|---|---|
| 02, 04 | Theo mốc 04/01/2027 của đợt 2.1, `high` | Codex `gpt-6.3-astra`, `high` | Bất đồng bộ; phạm vi dữ liệu |
| 01 | như trên, `high` | Codex `gpt-6.3-astra`, `high` | Xóa dữ liệu thật, không lấy lại được |
| 09a, 10 | như trên, `high` | Codex `gpt-6.3-astra`, `high`; 09a thêm một lượt soát bảo mật | Phục hồi sai là mất dữ liệu; xóa nhầm không lấy lại được |
| 11a, 11b | như trên, `high` | Codex `gpt-6.3-astra`, `high`, thêm một lượt soát bảo mật | Đăng nhập, phiên; bất đồng bộ |
| 03, 05 | như trên, `high` | Codex `gpt-6.2-sol`, `medium` | Giao diện và e2e |
| 06 | như trên, `high` | Codex `gpt-6.2-sol`, `medium`, thêm một lượt soát bảo mật | Máy làm việc không có Docker, chỉ kiểm được ở CI |

Chủ dự án duyệt PR 01, 02, 04 (migration, thiết kế, đặc tả), 03 (đặc tả), 06 (`.github/`), 10 (thiết kế).

## Câu hỏi chờ chủ dự án

Q4 (giờ đếm "lâu không có thư") đã chốt 26/12/2026: D67, chỉ đếm 08:00–21:00.

| # | Câu hỏi | Chủ dự án chốt 29/12/2026 |
|---|---|---|
| Q1 | Kiểm tay những trường nào, trường nào bắt buộc đạt 97%? | Bảy trường: mã sự cố, máy, giờ lỗi, mô tả lỗi, tháp, liên hệ, nhánh xử lý. Năm trường đầu bắt buộc |
| Q2 | Đạt 97% từng trường hay tính gộp? | Từng trường |
| Q3 | Kiểm mọi thư hay lấy mẫu? | Mọi thư giao; tỷ lệ tính trên thư đã kiểm, luôn hiện kèm số chưa kiểm |
| Q5 | Kiểm tay cả VTM, CDM? | Có, mặc định mở CRS |
| Q6 | Bản sao lưu giữ thư gốc bao lâu? | Phương án A ở [Task 09](task-09-sao-luu-csdl.md#thư-gốc-trong-bản-sao-lưu-d29-q6): thêm tối đa 30 ngày. Sửa D29, 11.5, 11.9 khi làm 09b |
| Q7 | Cách đạt "mất tối đa 1 giờ dữ liệu"? | Sao lưu đầy đủ mỗi 30 phút. Sửa 11.5 khi làm 09b |
| Q8 | Bản sao lưu để ở đâu, ngoài máy chủ chính? | **Còn chờ**, cùng chỗ đặt máy chủ. Chỉ ảnh hưởng 09b |
| Q9 | Phục hồi xong, tự khóa tài khoản khác với lúc trước sự cố? | Có, tới khi quản trị xem lại |
| Q10 | Thư đã kiểm, chạy lại thì không khớp máy nữa: đếm ở đâu? | Đếm vào số thư đọc chưa thành công. Mã hiện chưa đếm, làm cùng Task 05 |

## Phần còn chờ

| Việc | Chờ gì | Sẽ viết |
|---|---|---|
| Nối hộp thư | Anh hỏi IT: dùng hộp nào, có IMAP không, hay mua Google Workspace (D19) | Task 07: một lớp `MailSource` cho IMAP hoặc Gmail, biến môi trường, thử trên hộp thật, cách đọc lại thư từ một thời điểm (cần sau khi phục hồi CSDL, Task 09). Nếu dùng IMAP thì phải đổi D19 và tra thư viện |
| Nhập tệp iService ở `EM-03` | Một tệp xuất thật, đã ẩn danh | Task 08 |
| Máy chủ, kho tệp S3, sao lưu tự động | Nơi đặt máy chủ (đặc tả 16.1 dòng 21), Q8 | [Task 09](task-09-sao-luu-csdl.md) phần 09b: địa chỉ thật, chứng chỉ, sao lưu theo 11.5, thử khôi phục, Uptime Kuma |

Lưu ý cho việc chọn kho tệp: MinIO bản cộng đồng đã ngừng, kho mã lưu trữ từ 25/04/2026, không còn phát hành ảnh Docker. Nếu tự dựng thì phải tra phương án khác.

## Phần chưa chạy thử khi viết kế hoạch

- Đã chạy 26/12/2026: lịch pg-boss trên PGlite (gọi `schedule` hai lần vẫn một lịch, lấy biểu thức sau; dữ liệu việc là `null`; hàng đợi chưa tạo thì ném lỗi); cài gói theo K9 rồi chạy API, `GET /health` trả 200.
- Đã chạy 26/12/2026: lõi vòng quét (Task 02) và lõi kiểm tay (Task 04), kèm đối chứng cố ý làm sai; kết quả ở từng task.
- Chưa chạy: cảnh báo (Task 03), Docker (máy không có), lịch pg-boss trên PostgreSQL, nối vòng quét vào tiến trình nền thật.
