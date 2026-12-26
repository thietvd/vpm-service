# GĐ2 đợt 2.1 – Đường ống xử lý thư: phần chung

> Mỗi task là một issue. Người làm đọc `AGENTS.md`, tệp này và tệp task của mình. Đặc tả và thiết kế là nguồn sự thật; kế hoạch chỉ trỏ tới. Mã được đối chiếu ở commit `8ef51e2` (mã app giống `68a96d4`).

**Mục tiêu:** một thư TMS đi từ nguồn thư tới kết quả dự kiến trong CSDL, ở chế độ `OFF`/`CHAY_THU`, chưa có màn hình và chưa nối hộp thư thật.

**Căn cứ:** đặc tả 5.5.2, 6.6, D10, D47, D57–D62; thiết kế [bo-doc-email.md](../../../thiet-ke/bo-doc-email.md) §3, §5–§8, §10, **§12.1–12.3**.

## Xong đợt khi

1. 70/70 thư mẫu đi qua đường ống trên PostgreSQL thật (job `api-postgres`), kết quả khớp `expected.json` theo bảng chấm ở Task 08.
2. Chạy lại cả bộ, hoặc xử lý theo thứ tự đảo ngược, cho cùng kết quả và không thêm dòng nào.
3. `.eml` lưu ở dạng mã hóa; log không có nội dung thư, SĐT, email.
4. Bộ 70 thư của `packages/email-parser` vẫn khớp 34 trường.
5. `pnpm lint && pnpm typecheck && pnpm build && pnpm test` xanh, CI 4/4 xanh.

**Không làm trong đợt này:** API, màn hình và quyền mới (đợt 2.2); Gmail/IMAP, giám sát, xóa thư quá hạn, gói triển khai (đợt 2.3); bảng `ticket`, chế độ `HO_TRO`/`TU_DONG` (GĐ3).

## Quyết định kỹ thuật

| # | Quyết định | Vì sao |
|---|---|---|
| K1 | **Chỉ API chạy migration.** Tiến trình nền chờ tới khi không còn migration nào thiếu, quá 60 giây thì thoát mã 1 | API đang tự migrate lúc khởi động; hai tiến trình cùng migrate có thể đụng nhau |
| K2 | **pg-boss chỉ chạy ở tiến trình nền**, dùng kho riêng tối đa 3 kết nối; kho Drizzle của tiến trình nền tối đa 5. API giữ mặc định 10. Tổng tối đa 18 | PostgreSQL mặc định cho 100 kết nối |
| K3 | **Ghi thư và tạo việc trong cùng giao dịch**, bằng `boss.send(…, { db: fromDrizzle(tx, sql) })` | Không có thư nào nằm lại mà không có việc |
| K4 | **Một khóa cho mỗi khách hàng** khi thu nhận và xử lý: `ADVISORY_LOCKS.M5_EMAIL_CUSTOMER_NS = 5001`, khóa `[5001, customer_id]`. Không lấy khóa tư vấn nào khác trong giao dịch này | Thư cùng INC và cùng máy không xử lý chồng nhau; chỉ một khóa nên không khóa chết |
| K5 | **Chạy lại cả chuỗi INC** mỗi khi có thư mới, xếp theo `received_at` rồi `gmail_message_id` | Thứ tự xử lý không ảnh hưởng kết quả |
| K6 | **Đọc S3 và phân tích HTML ở ngoài giao dịch** | Không giữ khóa khi chờ mạng |
| K7 | Địa chỉ gửi của hệ thống VPM lấy từ biến môi trường `EMAIL_SYSTEM_SENDERS`, không đưa vào mã hay `SYSTEM_SETTINGS` | Là địa chỉ thật; thêm vào `SYSTEM_SETTINGS` kéo theo sửa màn Cấu hình |
| K8 | Không ghi `audit_log` cho thay đổi do máy tự làm trên thư; có ghi cho `email_template` | Mốc đã nằm trên dòng thư; `audit_log` dành cho thao tác của người và cấu hình |
| K9 | `EmailModule` chỉ nằm trong `WorkerModule`, chưa nhập vào `AppModule` | Đợt này API chưa dùng |
| K10 | Lõi `packages/email-parser` đổi theo thiết kế §6.3, **không sửa `expected.json`** | `AGENTS.md` mục 2 |

## Rà phần GĐ1 dùng lại

| Phần | Kết quả | Làm ở |
|---|---|---|
| Migrate lúc khởi động | Phải xử lý khi có hai tiến trình | Task 02 (K1) |
| Số kết nối CSDL | Kho hiện không đặt mức tối đa (mặc định 10) | Task 02 (K2) |
| Mã hóa `common/crypto.ts` | Chỉ nhận chuỗi; `.eml` là byte | Task 03 thêm bản byte, giữ định dạng |
| Tra máy, danh bạ, D10, dòng máy | Chưa nhận `tx` hoặc đòi người dùng | Task 06 |
| Nhật ký do hệ thống ghi | Dùng lại nguyên: `AuditActor { userId: null, source: 'SYSTEM' }` | – |
| Phạm vi trạm `ScopeService` | Dùng lại nguyên | Đợt 2.2 |
| Chọn lịch `CalendarsService.resolve` | Dùng lại nguyên | Đợt 2.3 |
| Issue mở #53, #112, #134, #135, #160 | Đều về API quản trị, phiên đăng nhập và kiểm thử cũ; không chặn đợt này | – |

Không thấy lỗi lớn của GĐ1 phải sửa trước.

## Thư viện

Tra trên npm, Context7 và OSV ngày 25/12/2026.

| Gói | Bản | Giấy phép | Dùng cho | Task |
|---|---|---|---|---|
| `pg-boss` | `^12.43.0` | MIT | Hàng đợi nền (D35). Có sẵn `fromDrizzle`, `fromPglite` | 02 |
| `@aws-sdk/client-s3` | `^3.1193.0` | Apache-2.0 | Lưu tệp chuẩn S3 (D35) | 03 |

- **`pg-boss` không được thấp hơn `12.41.0`.** GitHub của gói có hai thông báo bảo mật chưa lên OSV: `GHSA-p8x9-v595-qp53` (mức cao, chèn SQL qua tùy chọn `createQueue`, sửa ở 12.40.1) và `GHSA-hv8m-hv26-jwwv` (trung bình, sửa ở 12.41.0). Bản 12.43.0 đã có cả hai bản sửa. Tên và tùy chọn hàng đợi vẫn chỉ lấy từ hằng số trong mã. Không cài `@pg-boss/dashboard`, `@pg-boss/proxy`.
- Đã kiểm cả cây 50 gói của `pg-boss`, `@opentelemetry/api` (`pg-boss` đòi, `^1.9.0`) và `@aws-sdk/client-s3`: giấy phép MIT, ISC, Apache-2.0, 0BSD hoặc MIT/CC0; không gói nào có script cài đặt, bị ngừng bảo trì hay có lỗ hổng trên OSV.
- **Gói mới phải phát hành được ít nhất 7 ngày.** Task 02 đặt `minimumReleaseAge: 10080` (phút) trong `pnpm-workspace.yaml`. Đã thử với pnpm 10.34.10: chọn `@aws-sdk/client-s3` 3.1193.0 và `cron-parser` 5.10.7, thay cho hai bản mới ra ngày 23 và 24/12/2026. Không tắt cài đặt này để cài cho được.
- `cron-parser` có bốn thông báo trên GitHub, đều cần biểu thức lịch hoặc tệp crontab từ người lạ. Đợt này không dùng việc theo lịch. Hai thông báo `GHSA-7jm7-f8vg-h8wf` và `GHSA-vh7f-3c46-hfp3` không ghi bản đã sửa, nên đợt 2.3 kiểm lại trước khi dùng lịch, và lịch chỉ lấy từ hằng số trong mã.
- `pnpm audit` và OSV có thể sót như trên, nên thêm gói thì xem cả mục Security advisories trên GitHub. Người làm dán kết quả `pnpm audit --prod` vào PR.
- **Ảnh hưởng đến hệ thống** (đo 25/12/2026): thêm 33 gói, khoảng 16 MB trên máy chủ; không thêm gì vào `apps/web`; không cần thêm dịch vụ hàng đợi; CSDL thêm tối đa 8 kết nối (K2). Bộ nhớ của tiến trình nền chưa đo, Task 02 đo.
- **Đếm giờ làm việc: tự viết.** Hàm dưới 60 dòng, chỉ cộng giờ mở cửa từng ngày ở múi giờ cố định `+07:00`. Lịch của ta (giờ riêng thứ 7, ngày lễ theo từng lịch) có sẵn từ `CalendarsService`; dùng thư viện vẫn phải viết phần chuyển đổi. Chưa so từng thư viện trên npm.
- Không thêm thư viện nào khác. Thấy cần thì dừng và hỏi.

## Hợp đồng dùng chung

### Hằng số và kiểu (`packages/shared`, Task 01)

```ts
// email-codes.ts
MANUAL_QUEUE_REASONS  // thêm 'KHAC_KHACH_HANG' ngay sau 'NHIEU_THIET_BI'
export const TICKET_WARNING_FLAGS = [
  'MAY_KHONG_CON_SU_DUNG', 'THIEU_LIEN_HE', 'THIEU_MUC_SLA', 'THIEU_CHI_NHANH',
] as const;
export type TicketWarningFlag = (typeof TICKET_WARNING_FLAGS)[number];
export const EMAIL_MODES = ['OFF', 'CHAY_THU', 'HO_TRO', 'TU_DONG'] as const;
export type EmailMode = (typeof EMAIL_MODES)[number];

// schemas/email-template.ts
export const emailTemplateDefinitionSchema;   // z.strictObject { condition, fields, options, defaults }
export type EmailTemplateDefinition = z.infer<typeof emailTemplateDefinitionSchema>;
export type EmailTemplateCondition = EmailTemplateDefinition['condition'];
export type EmailTemplateFields = EmailTemplateDefinition['fields'];
export type EmailTemplateOptions = EmailTemplateDefinition['options'];
export type EmailTemplateDefaults = EmailTemplateDefinition['defaults'];
```

### Lõi phân tích (`packages/email-parser`, Task 04 và 05)

```ts
// Task 04
export const TPBANK_TMS_TEMPLATE: EmailTemplateDefinition;
export function parserConfigFrom(
  template: EmailTemplateDefinition,
  opts: { systemSenders: readonly string[]; reviewRules: readonly ReviewRule[] },
): ParserConfig;                                             // ParserConfig thêm `fields: EmailTemplateFields`
export function parseTableFields(html: string, fields: EmailTemplateFields): TableFields;

// Task 05
export interface ContactLine { raw: string; name: string; phone: string | null; email: string | null }
export function parseContactLine(raw: string): ContactLine;
export function normalizePhone(cell: string): string | null;
export function primaryContact(lines: readonly ContactLine[]): ContactLine | null;

export type IncidentSource = Pick<TableFields,
  'hasFieldTable' | 'stepValid' | 'step' | 'referenceNo' | 'terminalNo' | 'faultStartTime' | 'problemLines'>;
export type OwnReason = 'KHONG_KHOP_MAU' | 'BUOC_TMS_LA' | 'THIEU_TRUONG_BAT_BUOC';
export function ownQueueReason(t: IncidentSource): OwnReason | null;

export interface IncidentMail {
  key: string; receivedAt: number; headerDate: number | null; step: TmsStep;
  problemKey: string; towerKey: string;
  isReviewFault: boolean; missingFields: boolean; blocked: boolean;
}
export function incidentMailOf(
  t: IncidentSource, towerKey: string,
  meta: Pick<IncidentMail, 'key' | 'receivedAt' | 'headerDate' | 'isReviewFault' | 'blocked'>,
): IncidentMail | null;
export interface IncidentStep { key: string; lifecycle: Lifecycle; headKey: string | null; afterClose: boolean }
export function replayIncident(mails: readonly IncidentMail[]): IncidentStep[];

// types.ts giữ IncidentSource, OwnReason, MatchReason; index.ts xuất mọi tên trong khối này
export type MatchReason = 'KHONG_TIM_THAY_THIET_BI' | 'NHIEU_THIET_BI' | 'KHAC_KHACH_HANG';
export function trialStateOf(i: {
  filterReason: 'XAC_THUC_THAT_BAI' | null; ownReason: OwnReason | null;
  step: string; lifecycle: Lifecycle | null; matchReason: MatchReason | null;
}): { state: 'DA_PHAN_TICH' | 'HANG_DOI_TAY'; reason: ManualQueueReason | null };
```

`Lifecycle` thêm `'GAN_CHO'`.

### Máy chủ (`apps/api`)

```ts
// Task 01 – modules/m5-tickets/email/
export const emailMessages, emailTemplates;                    // schema.ts
export type EmailTemplateRow = typeof emailTemplates.$inferSelect;
class EmailTemplateService {
  create(actor: AuditActor, input: { customerId: number; code: string; name: string; definition: EmailTemplateDefinition }): Promise<EmailTemplateRow>;  // mode luôn 'OFF'
  setMode(actor: AuditActor, id: number, mode: EmailMode): Promise<EmailTemplateRow>;
  findBySender(sender: string, tx?: Db): Promise<EmailTemplateRow | null>;
  findByCode(code: string, tx?: Db): Promise<EmailTemplateRow | null>;
  getById(id: number, tx?: Db): Promise<EmailTemplateRow | null>;
}

// Task 02 – jobs/job-queue.ts
export const JOB_QUEUE = Symbol('JOB_QUEUE');
export const QUEUES = { EMAIL_PROCESS: 'email.process', EMAIL_PROCESS_DEAD: 'email.process.dead' } as const;
export type QueueName = (typeof QUEUES)[keyof typeof QUEUES];
export interface JobQueue { enqueueEmail(tx: Db, emailId: number): Promise<void> }

// Task 03 – storage/eml-store.ts
export const EML_STORE = Symbol('EML_STORE');
export interface EmlStore { put(key: string, eml: Buffer): Promise<void>; get(key: string): Promise<Buffer> }  // tự mã hóa, giải mã

// Task 06
EquipmentLookupService.lookup(noType, code, scope?, tx?)
EquipmentService.getSystemProfile(equipmentId: number, tx: Db): Promise<{ equipment_line: string | null; contacts: ContactDto[] }>
CustomerConfigService.getReviewRulesInTx(customerId: number, tx: Db): Promise<ReviewRule[]>

// Task 07 – modules/m5-tickets/email/
export interface SourceMail {
  sourceId: string;             // ghi vào gmail_message_id
  threadId: string | null;
  receivedAt: Date;
  headerBlock: Buffer;          // các byte tới hết dòng trống đầu tiên
  fetchRaw(): Promise<Buffer>;  // tải trọn thư, chỉ gọi khi cần
}
export interface MailSource { list(): AsyncIterable<SourceMail> }
export interface IngestResult {
  outcome: 'DA_CO' | 'BO_QUA' | 'DA_LUU' | 'LOI' | 'TRUNG_RFC';
  emailId: number;              // TRUNG_RFC: id của thư đã có
}
class EmailIngestService { ingest(mail: SourceMail): Promise<IngestResult> }

// Task 08
class EmailProcessService {
  process(emailId: number): Promise<void>;
  markExhausted(emailId: number): Promise<void>;
  reprocess(range: { templateId: number; from: Date; to: Date }): Promise<number>;
}
```

### Mã lỗi mới

`packages/shared/src/api.ts` thêm `M5_EMAIL_ERROR_CODES` và `type M5EmailErrorCode`, theo mẫu `M3_EQUIPMENT_ERROR_CODES`. Không thêm vào `API_ERROR_CODES`.

| Mã | HTTP | Khi nào |
|---|---|---|
| `EMAIL_MODE_NOT_AVAILABLE` | 422 | Đặt chế độ `HO_TRO` hoặc `TU_DONG` ở GĐ2 |
| `EMAIL_SENDER_TAKEN` | 422 | Người gửi của mẫu mới đã thuộc mẫu khác |

`email_message.last_error` chỉ nhận: `EML_FETCH_FAILED`, `EML_STORE_FAILED`, `EML_READ_FAILED`, `PARSE_FAILED`, `PROCESS_FAILED`.

## Ràng buộc chung

- Giữ ràng buộc chung của [đợt 1.2](../../gd1/1-2-nen-tang-api.md#ràng-buộc-chung): TypeScript strict, ESM đuôi `.js`, thời gian ghi CSDL lấy từ `new Date()` của Node, log qua `AppLogger`.
- Module email chỉ đọc, ghi bảng `email_message`, `email_template`. Dữ liệu khác lấy qua service của M2, M3.
- `packages/*` không nhập NestJS, CSDL, mạng.
- Lỗi thoát ra ngoài service (tới pg-boss, nguồn thư, dòng lệnh) là lỗi mới chỉ có mã, không kèm `cause`: pg-boss ghi `message` và `stack` của lỗi vào CSDL.
- Log chỉ có `email_message.id`, mã lỗi, trạng thái. Không ghi tiêu đề, người gửi, `parsed`, khóa S3 hay thông báo lỗi gốc của thư viện.
- Kiểm thử chỉ dùng thư trong `docs/test-emails/` và dữ liệu tự dựng (`example.com`, `0900000…`).
- Thêm biến môi trường thì thêm tên và chú thích vào tệp mẫu biến môi trường ở gốc kho, không ghi giá trị thật.

## Ca dễ sót

| Tình huống | Kỳ vọng | Ca giữ |
|---|---|---|
| Thư giao tới sau `Close` do mạng chậm | Kết quả như khi xử lý đúng thứ tự | T05-04, T08-05 |
| Hai thư cùng INC xử lý cùng lúc | Đúng một thư đầu chuỗi | T08-06 |
| Lưu được tệp nhưng ghi CSDL hỏng | Lần quét sau làm lại, không thêm dòng | T07-09 |
| Chuyển mẫu sang `OFF` khi còn việc trong hàng đợi | Thư giữ `MOI`, bật lại thì xử lý được | T08-10 |
| Thư giả mạo dùng `Message-ID` của thư thật, tới trước | Thư thật vẫn được lưu và xử lý | T07-05 |
| Người gửi nhét `dmarc=pass` hoặc địa chỉ TMS vào phần tự đặt được của header | Không được coi là đạt DMARC, không được coi là thư TMS | T07-14 |
| Mẫu bị sửa sai làm thư thành `BO_QUA`, rồi sửa lại đúng | `reprocess` đưa thư trở lại chuỗi | T08-17 |

## Mục lục task

| Task | Nội dung | Cần xong trước | Độ khó | Issue |
|---|---|---|---|---|
| [01](task-01-bang-va-ma.md) | Bảng, migration, mã mới, service mẫu email | – | Khó (migration) | #203 |
| [02](task-02-tien-trinh-nen.md) | Tiến trình nền và pg-boss | – | Vừa | #204 |
| [03](task-03-luu-eml.md) | Lưu `.eml` mã hóa | 02 | Vừa (bảo mật) | #210 |
| [04](task-04-mau-cau-hinh.md) | Lõi đọc mẫu từ cấu hình | 01 | Vừa | #211 |
| [05](task-05-vong-doi-inc.md) | Lõi: vòng đời INC, liên hệ, trạng thái | 04 | Khó | #212 |
| [06](task-06-ham-m2-m4.md) | Hàm M2, M3 cho tiến trình nền; đếm giờ làm việc | – | Vừa | #205 |
| [07](task-07-thu-nhan.md) | Thu nhận thư | 01, 02, 03, 05 | Khó | #213 |
| [08](task-08-xu-ly-thu.md) | Xử lý thư, xử lý lại, chấm 70 thư | 06, 07 | Khó | #214 |

Bản trình 25/12/2026 có 7 task. Task 07 cũ tách thành 07 và 08 để mỗi PR soát được trọn.

**Tệp nhiều task cùng sửa:**

| Tệp | Task, theo thứ tự gộp |
|---|---|
| `apps/api/src/config/env.ts` | chỉ 03 (gồm cả `EMAIL_SYSTEM_SENDERS`) |
| `apps/api/src/db/client.ts` | chỉ 02 |
| `apps/api/src/db/pg-utils.ts` | chỉ 01 |
| `apps/api/package.json`, `pnpm-lock.yaml` | 02, 03, 06 (chỉ lockfile), 07 (chỉ script). Task gộp sau chạy lại `pnpm install` trên `dev` mới |
| `packages/email-parser/src/{types,table-fields,process-batch,index}.ts` | 04, 05, 07 |
| `packages/email-parser/src/{source-filter,read-eml}.ts` | chỉ 07 |
| `apps/api/src/worker.module.ts` | 02 tạo; 03 thêm `StorageModule`; 07 thêm `EmailModule` |
| `apps/api/src/worker.ts` | 02 tạo; 08 đăng ký việc |
| `apps/api/src/modules/m5-tickets/email/email.module.ts` | 01 tạo; 07, 08 thêm service |
| `docs/thiet-ke/kien-truc.md` | chỉ 08 |

**Chạy song song được:** 01, 02, 06 cùng lúc; rồi 03 và 04; rồi 05; rồi 07; rồi 08.

## Giao việc

Tới 07:00 ngày 04/01/2027 Claude viết mã, Codex soát; riêng Task 02 và 06 giao thẳng Neon (chủ dự án chốt 25/12/2026). Sau mốc đó Gemini Neon viết; task đang dở do người cũ làm xong.

| Task | Người viết | Người soát | Vì sao effort này |
|---|---|---|---|
| 01, 05, 07, 08 | `implementer`, Opus 5.6, `high` | Codex `gpt-6.3-astra`, `high` | Migration, máy trạng thái, xử lý đồng thời |
| 03 | `implementer`, Sonnet 5.6, `high` | Codex `gpt-6.3-astra`, `high` | Mã hóa dữ liệu nhạy cảm |
| 02 | agy `gemini-4-neon-high` | Codex `gpt-6.2-sol`, `medium` | Thư viện mới, có phần chưa chạy thử |
| 04 | `implementer`, Sonnet 5.6, `medium` | Codex `gpt-6.2-sol`, `medium` | Kết quả ghi sẵn, sai thì kiểm thử đỏ ngay |
| 06 | agy `gemini-4-neon-medium` | Codex `gpt-6.2-sol`, `medium` | Như trên |

- Task 01 đụng migration, Task 06 và 08 sửa `docs/thiet-ke/`: chủ dự án duyệt. PR khác trưởng nhóm gộp khi được ủy quyền.
- Có mã nháp, mỗi task một tệp diff: phần `packages/shared` của Task 01, trọn Task 04 và 05, hàm đếm giờ của Task 06, phần chống giả mạo của Task 07. Trưởng nhóm gửi kèm lời giao. Người làm được sửa mã nháp, không được sửa hợp đồng.

## Phần chưa chạy thử khi viết kế hoạch

Task tương ứng kiểm ngay ở bước đầu, sai thì dừng và báo:

- pg-boss trên PGlite, và `fromDrizzle` với giao dịch Drizzle của kho này (T02-01, T02-02): mới đọc tài liệu và mã gói.
- Lưu tệp qua `@aws-sdk/client-s3` (T03-06): mới đọc tài liệu.
- Đường ống trên CSDL ở Task 07, 08: mới thử phần lõi trong bộ nhớ.
