# Task 04 – API mẫu, chế độ, chạy lại theo khoảng ngày

**Đọc trước:** [phần chung](README.md) K6, K8, "Thứ tự khóa khi ghi"; thiết kế bộ đọc email §6.1, §10; [Task 01](../2-1-duong-ong-xu-ly-thu/task-01-bang-va-ma.md) và [Task 02](../2-1-duong-ong-xu-ly-thu/task-02-tien-trinh-nen.md) đợt 2.1; Context7 `/timgit/pg-boss` (`migrate`, `supervise`, `schedule`, `start`).

## Phạm vi

| Tệp | Việc |
|---|---|
| `apps/api/src/modules/m5-tickets/email/email-template.service.ts` | Thêm `list`, `getDto`, `update`, `setModeByUser`; `create` lấy thêm khóa `5002` |
| `email-templates.controller.ts` (mới), `email-api.module.ts` | Năm API. Controller mới đặt trước `EmailsController` |
| `apps/api/src/jobs/job-sender.service.ts`, `job-sender.module.ts` (mới) | `JOB_QUEUE` cho API |
| `apps/api/src/db/client.ts` | `bossSenderOptions()` |
| `apps/api/test/helpers/test-app.ts`, `test-db.ts` và các tệp kiểm thử tự dựng `DbHandle` giả (tìm bằng `rg "bossOptions" apps/api/test`) | Thêm `bossSenderOptions`. `TestDb` thêm `handle?: DbHandle` để T04-01, T04-11 nối được bộ gửi vào CSDL thử riêng; `createTestDb` luôn điền. Để tùy chọn vì `web-server.ts` tự dựng `TestDb` và không cần tới; `createTestApp` nhận `options.useRealHandle` để dùng nó (thiếu `handle` thì ném lỗi), mặc định vẫn là bản giả ném lỗi |
| `apps/api/src/db/pg-utils.ts` | `M5_EMAIL_TEMPLATE_SENDERS: [5002, 0]` |
| `docs/dac-ta-he-thong-vpm.md` 9.2 | Thêm `GET/PUT /emails/templates/{id}`, `POST /emails/templates/{id}/reprocess` |

Không làm: API tạo mẫu. Mẫu tạo bằng lệnh `email-template:init` của đợt 2.1; hiện chỉ có một mẫu.

## Hợp đồng riêng

```ts
// jobs/job-sender.service.ts – chỉ gửi, không nhận việc
class JobSenderService implements JobQueue, OnModuleDestroy {
  /** Gọi được nhiều lần. Chưa sẵn sàng → ApiError 503 'JOB_QUEUE_UNAVAILABLE'. */
  ensureStarted(): Promise<void>;
  enqueueEmail(tx: Db, emailId: number): Promise<void>;
}

// EmailTemplateService
list(): Promise<EmailTemplateDto[]>;                                 // xếp theo id
getDto(id: number): Promise<EmailTemplateDto>;                       // 404
update(id: number, input: UpdateEmailTemplateInput, caller: WriteCaller): Promise<EmailTemplateDto>;
setModeByUser(id: number, input: { base_version: number; mode: EmailMode }, caller: WriteCaller): Promise<EmailTemplateDto>;
```

**Gửi việc từ API** (đã chạy nháp trên PGlite, bản 12.43.0):

- `bossSenderOptions()`: như `bossOptions()` cộng `{ migrate: false, createSchema: false, supervise: false, schedule: false }`; PostgreSQL thêm `max: 2`, `application_name: 'vpm-api-jobs'`.
- **Không khởi động cùng API**: `start()` ném lỗi khi tiến trình nền chưa tạo schema `pgboss`, và API không được chết vì việc đó. `ensureStarted` khởi động ở lần cần đầu tiên, các lần gọi đồng thời dùng chung một promise, lỗi thì **dừng bản đang mở** (`stop({ graceful: false })`, nuốt lỗi) rồi mới bỏ promise để lần sau thử lại; không dừng thì mỗi lần bấm lại rò thêm kết nối. Khởi động xong thì hỏi `getQueue('email.process')`; chưa có cũng coi là chưa sẵn sàng. Lỗi khởi động và lỗi gửi (kể cả hàng đợi `email.process` chưa được tạo) đều thành 503 `JOB_QUEUE_UNAVAILABLE`, log chỉ có mã.
- `enqueueEmail` gửi bằng `fromDrizzle(tx, sql)` như `BossService`. Tắt API: `stop({ graceful: false })` trước khi đóng kho CSDL.
- `EmailApiModule` nhập `JobSenderModule`, không nhập `JobsModule`; khai thêm `EmailMatchService`, `EmailProcessService` để có `reprocess` theo khoảng ngày.

**`updateEmailTemplateSchema`** (`strictObject`): `base_version`; `name` 1–100 ký tự; `senders` 1–20 email, chữ thường, không trùng; `columns` gồm đủ 9 khóa của `EMAIL_TEMPLATE_COLUMN_KEYS`, mỗi giá trị 1–60 ký tự, khác nhau không phân biệt hoa thường; `require_dmarc_pass`; `repeat_window_hours` 1–168. Khóa lạ, kể cả `regex`, → 400.

**`update`**, trong `runAdminTx`: `verifyWriterInTx(…, 'email_template.manage')` → khóa `[5002, 0]` → đọc mẫu, 404 → khóa `[5001, customer_id]` → đọc lại → phiên bản → người gửi đã thuộc mẫu khác: 422 `EMAIL_SENDER_TAKEN`, `details.field = 'senders'` → dựng `definition` mới từ bản cũ, chỉ thay các phần trên, kiểm lại bằng `emailTemplateDefinitionSchema` → không đổi thì trả bản hiện tại, không tăng `version`, không nhật ký → ghi, `version + 1`, nhật ký.

So "không đổi" và đưa vào `auditDiff`: cho **cả bản cũ lẫn bản mới** qua `emailTemplateDefinitionSchema.parse` trước, rồi so bằng `isDeepStrictEqual`. PostgreSQL đổi thứ tự khóa của `jsonb`, mà `auditDiff` so chuỗi JSON, nên để nguyên thì chỉ sửa tên cũng sinh dòng nhật ký giả cho `fields`, `condition`.

**`setModeByUser`**: thêm kiểm quyền và `base_version`, còn lại dùng chung thân với `setMode` của đợt 2.1 (tách hàm `setModeInTx`). Đổi sang chế độ khác `OFF` **không** tự chạy lại thư cũ; người dùng bấm chạy lại theo khoảng ngày.

**`POST /emails/templates/{id}/reprocess`** `{ from, to }` → `{ queued: number }`:

1. Một giao dịch: `verifyWriterInTx`; mẫu không có → 404; khóa `[5001, customer_id]`, đọc lại; `OFF` → 422 `EMAIL_TEMPLATE_OFF`.
2. `ensureStarted()`.
3. `emailProcessService.reprocess({ templateId, from, to })` của đợt 2.1, với `from` là 00:00 `+07:00` của ngày đầu, `to` là 00:00 `+07:00` của ngày **sau** ngày cuối.
4. Một giao dịch ghi nhật ký `entity = 'email_template'`, `field = 'reprocess'`, `new_value` là `{ from, to, queued }`. Bước 3 lỗi giữa chừng thì vẫn ghi nhật ký với `queued: null`, rồi **ném mới** `ApiError(503, 'JOB_QUEUE_UNAVAILABLE')`: `EmailProcessService.reprocess` đổi mọi lỗi thành `Error('PROCESS_FAILED')`, để nguyên thì ra 500; các lô đã gửi giữ nguyên vì chạy lại không gây trùng.

## Tiêu chí đạt

| ID | Ca | Khẳng định | Bỏ gì để đỏ |
|---|---|---|---|
| T04-01 | **Làm đầu tiên**, PGlite và PostgreSQL. `ensureStarted` khi chưa có schema `pgboss`; `BossService.start()`; `ensureStarted` lại; gửi trong giao dịch bị hủy rồi giao dịch thành công | 503; được; 0 việc; một việc, `BossService` nhận được | Giữ promise lỗi; gửi không truyền `db` |
| T04-14 | PostgreSQL: ba lần `ensureStarted` lỗi liên tiếp (chưa có schema), rồi được | `pg_stat_activity` có tối đa 2 kết nối `vpm-api-jobs` | Không dừng bản lỗi |
| T04-15 | `PUT` nguyên nội dung đang lưu; rồi chỉ đổi `name`. Đọc mẫu từ CSDL, không dùng đối tượng trong bộ nhớ | 200, `version` giữ, 0 dòng nhật ký; sau đó đúng hai dòng nhật ký `name` và `version` (`email_template` có ghi `version`, T01-08 đợt 2.1) | Bỏ nhánh không đổi; so chuỗi JSON |
| T04-16 | `POST …/reprocess` khi lô thứ hai gửi lỗi | 503 `JOB_QUEUE_UNAVAILABLE`, nhật ký có `queued: null` | Để lỗi gốc thoát |
| T04-02 | API khởi động khi chưa có schema `pgboss` | `GET /health` 200, các API đọc thư chạy | Khởi động pg-boss cùng API |
| T04-03 | Mười lần gọi `ensureStarted` cùng lúc | `start()` chạy một lần | Bỏ dùng chung promise |
| T04-04 | `update` đổi một tên cột và người gửi | Đúng hai phần đó đổi; mọi `regex`, `defaults`, `step.allowed` giữ nguyên; `version + 1`; đúng một lần tăng | Dựng `definition` từ đầu |
| T04-05 | Thân có `regex`, `customer_id` hoặc `mode` | 400 | Bỏ `strictObject` |
| T04-06 | Người gửi thuộc mẫu khác, khác hoa thường; người gửi của chính mẫu này | 422, `details.field = 'senders'`; được | Bỏ loại trừ chính mẫu |
| T04-07 | PostgreSQL: hai mẫu của **hai khách hàng** cùng đổi sang một người gửi, đồng thời | Một 200, một 422 | Bỏ khóa `5002` |
| T04-08 | `base_version` cũ: `update` và `mode` | 409, không ghi | Bỏ kiểm |
| T04-09 | `mode`: `HO_TRO` → 422 `EMAIL_MODE_NOT_AVAILABLE`; cùng chế độ hiện tại → 200, không tăng `version` | Như bên | – |
| T04-10 | Bật từ `OFF` sang `CHAY_THU` | 0 việc | Tự chạy lại |
| T04-11 | Chạy lại `2026-12-21` đến `2026-12-21`; thư ở 20/12 23:59:59, 21/12 00:00:00, 21/12 23:59:59, 22/12 00:00:00 (`+07:00`) | Đúng hai thư giữa; `queued` 2; có nhật ký | Dùng giờ UTC; bỏ ngày cuối |
| T04-12 | `COORD` gọi cả năm API; vai trò có `email_template.manage` mà không có `email.handle` | 403 hết; dùng được cả năm, `GET /emails` là 403 | Đặt controller sau `EmailsController` |
| T04-13 | Tắt API trong lúc bộ gửi đang mở | Không còn kết nối treo, tiến trình thoát | Bỏ `stop` |

## Bẫy

- `create` của đợt 2.1 chỉ khóa `[5001, …]`: thêm `[5002, 0]` **trước** khóa đó, nếu không sẽ khóa chéo với `update`.
- Kiểm thử đợt 2.1 T02-08 cấm `AppModule` tạo `BossService`; `JobSenderService` là lớp khác, giữ ca đó xanh.
- `max` của kho pg-boss và kho Drizzle là hai kho riêng; ghi tổng kết nối vào PR.

## Bằng chứng trong PR

Dòng `FAIL` của T04-01, 03 đến 08, 10, 11, 13 đến 16; job `api-postgres`; số kết nối của API trước và sau lần gửi đầu trên PostgreSQL.

Kết quả nháp 26/12/2026 trên PGlite: chưa có schema thì `start()` ném lỗi, gọi lại sau khi có schema thì được; giao dịch hủy ra 0 việc; gửi 500 việc trong một giao dịch được. Chưa chạy trên PostgreSQL.
