# Task 10 – Dọn tệp thư gốc không có dòng thư (#286)

> Đối chiếu mã ở `dev` `3c19f5e`. **Phải xong trước khi nối hộp thư thật.** Không có migration, không đổi API, không thêm thư viện.

**Đọc trước:** [phần chung](README.md) K4, K5; đặc tả D29, 11.9; [thiết kế bộ đọc email](../../../thiet-ke/bo-doc-email.md) §12.1 (khóa tệp), §12.3 ("Tệp của mỗi lượt thu nhận"), §14; `email-ingest.service.ts`, `email-retention.service.ts`, `apps/api/src/storage/`, `ADVISORY_LOCKS` và `acquireAdvisoryXactLockUnqueued` ở `apps/api/src/db/pg-utils.ts`.

**Mã tham khảo:** `1b7b16c` (`git show 1b7b16c`). Chỉ lấy ý, không cherry-pick: bản đó bị trả lại vì năm lỗi, và cách duyệt tệp ở đây khác.

## Hiện trạng

- `ingest` lưu tệp trước, ghi dòng thư sau. Tiến trình tắt ở giữa thì tệp nằm lại, `purge` chỉ đi theo `email_message.eml_path` nên không bao giờ thấy tệp này.
- Mỗi lượt thu nhận sinh khóa riêng: `eml/<yyyy>/<MM>/<sha256>-<ngẫu nhiên>.bin`, năm và tháng theo UTC của giờ nhận thư.
- Hai chỗ duy nhất ghi khóa vào CSDL: hàm `store` trong `run` và `storeUnreadable`, cùng ở `email-ingest.service.ts`.
- `S3BlobStore.delete` trả xong cả khi không có tệp, nên không dùng để biết ai là người xóa thật.
- Kho đĩa (`FileBlobStore`) chỉ dùng ngoài production.

## Phạm vi

| Tệp | Việc |
|---|---|
| `apps/api/src/storage/eml-store.ts`, `file-blob.ts`, `s3-blob.ts` | `listDirs`, `listFiles`, `exists`; `emlMonthPrefixOf`, `isEmlKey` |
| `apps/api/src/db/pg-utils.ts` | Khóa mới `M5_EMAIL_FILES` |
| `email-ingest.service.ts` | Quy tắc R1 |
| `email-retention.service.ts` | Bước quét, quy tắc R2, số `orphans` |
| `apps/api/test/helpers/memory-eml-store.ts`, `email-module.ts`, `email-log.ts` (danh sách dòng log được phép); `test/storage/*`, `test/m5/email-ingest.service.test.ts`, `email-retention.service.test.ts` | Kiểm thử |
| `docs/thiet-ke/bo-doc-email.md` §12.3, §14 | R1, R2, cách quét, ý nghĩa ba con số ở nhật ký |
| `deploy/README.md` | Dòng quyền S3 **đã có** "liệt kê"; chỉ ghi thêm vì sao cần |

**Không làm:** xóa tệp chưa quá hạn; xóa tệp có tên không đúng mẫu khóa; dọn tệp `.tmp` của kho đĩa; sửa bước xóa thư có dòng thư (Task 01); màn hình; hàng đợi mới.

## Hai quy tắc chống xóa nhầm

Khóa `M5_EMAIL_FILES: [5003, 0]`. Thứ tự lấy khóa: `M5_EMAIL_FILES` trước `M5_EMAIL_CUSTOMER_NS`. Ghi vào chú thích của hằng số.

**R1, bên thu nhận.** Mọi giao dịch ghi `eml_path` khác null:
1. Lấy `M5_EMAIL_FILES` dạng **dùng chung** (`acquireSharedAdvisoryXactLock`) ở câu lệnh đầu tiên.
2. Lấy khóa khách hàng nếu có, như cũ.
3. Ngay trước khi ghi dòng thư, so giờ hiện tại với giờ đã ghi lại **ngay trước lệnh `put`**. Quá `EML_ROW_DEADLINE_MS = 3_600_000` (1 giờ) thì ném lỗi, không ghi dòng nào có khóa này.

**R2, bên quét.** Với từng tệp ứng viên, trong một giao dịch:
1. Lấy `M5_EMAIL_FILES` dạng **riêng** bằng `acquireAdvisoryXactLockUnqueued`, chờ tối đa `SWEEP_LOCK_TIMEOUT_MS = 5_000`.
2. Đọc lại CSDL: có dòng thư dùng khóa này thì thôi.
3. `exists(khóa)` sai thì thôi, không đếm: lượt khác đã xóa.
4. `delete(khóa)`, xong thì đếm.

Ứng viên chỉ gồm tệp đã ghi **hơn 24 giờ** (`ORPHAN_MIN_AGE_MS`).

Vì sao đủ:
- Lượt thu nhận qua được R1 thì lúc đó tệp chưa quá 1 giờ, và nó đang giữ khóa dùng chung tới hết giao dịch. Bên quét muốn xóa tệp đó thì tệp phải hơn 24 giờ, và phải chờ được khóa riêng, tức là giao dịch kia đã xong và dòng thư đã hiện ra ở R2 bước 2. Treo bao lâu cũng không làm sai.
- Lượt thu nhận tới R1 sau khi tệp đã bị xóa thì tệp đã hơn 24 giờ, nên bị R1 bước 3 chặn.
- Hai lượt quét không cùng giữ khóa riêng, nên lượt sau thấy `exists` sai và không đếm.

Khoảng cách 1 giờ và 24 giờ bù cho đồng hồ của kho tệp lệch với máy chủ.

**Lỗi quá hạn của R1:**
- Chỗ `store`: đi vào nhánh `discardFileUnlessSaved` sẵn có, rồi `ingest` ném `EmailIngestError` như lỗi khác. Lần quét hộp thư sau tải lại từ đầu với khóa mới.
- Chỗ `storeUnreadable`: hiện gọi `save(this.db, …)` ngoài giao dịch, phải bọc giao dịch. Lỗi quá hạn chắc chắn chưa ghi gì, nên phải **xóa** tệp; không để `isCertainFailure` xếp nó vào "chưa rõ". Lỗi khác của giao dịch, kể cả lúc commit, vẫn theo `isCertainFailure`.
- Ghi dòng `LOI` không có tệp thì không cần khóa, không cần kiểm giờ.

## Hợp đồng riêng

```ts
// eml-store.ts
export interface StoredFile { key: string; modifiedAt: Date }
export interface FilePage { files: StoredFile[]; next: string | null }   // next null: hết

// thêm vào cả BlobStore và EmlStore
/** Tên thư mục con trực tiếp, không kèm dấu "/", tăng dần. `prefix` kết thúc bằng "/". */
listDirs(prefix: string, signal?: AbortSignal): Promise<string[]>;
/** Một trang tệp dưới `prefix`. Mỗi lần gọi đọc kho đúng một trang. */
listFiles(prefix: string, opts?: { cursor?: string; signal?: AbortSignal }): Promise<FilePage>;
exists(key: string): Promise<boolean>;
// lỗi: EmlStoreError('list'), EmlStoreError('exists'); mã EML_STORE_LIST_FAILED, EML_STORE_EXISTS_FAILED

/** "eml/<yyyy>/<MM>/" theo UTC. */
export function emlMonthPrefixOf(date: Date): string;
/** Đúng mẫu khóa mà hệ thống ghi, gồm cả mẫu cũ không có đuôi ngẫu nhiên. */
export function isEmlKey(key: string): boolean;

// email-retention.service.ts
interface RetentionCounts { deleted: number; failed: number; orphans: number }
purge(now?: Date, signal?: AbortSignal): Promise<RetentionCounts>;       // chữ ký cũ
```

| | S3 | Đĩa |
|---|---|---|
| `listDirs` | `ListObjectsV2` với `Delimiter: '/'`, đọc đủ trang `CommonPrefixes` | `readdir`, bỏ liên kết. Gốc không có → lỗi; gốc có mà thư mục `prefix` không có → rỗng |
| `listFiles` | Một lệnh `ListObjectsV2`; `cursor` là `ContinuationToken` | Mọi tệp của thư mục trong một trang, `next` null. Tệp biến mất giữa `readdir` và `lstat` thì bỏ qua |
| `exists` | `HeadObject`; chỉ 404 là sai, còn lại (403, 5xx, hết giờ) là lỗi | Có tệp → đúng. `isMissing` sẵn có trả đúng → sai. Còn lại là lỗi |

`HeadObject` không có thân phản hồi nên SDK báo lỗi tên `NotFound`, không phải `NoSuchKey`: `isMissingKey` sẵn có trả sai. `exists` xét mã HTTP 404, không dùng hàm đó. Bucket không có cũng ra 404; khi đó `exists` sai, bên quét bỏ qua tệp, không xóa gì.

S3 trả trang thiếu `IsTruncated`, hoặc báo còn trang mà không có `NextContinuationToken`, hoặc tệp thiếu `Key`, `LastModified` → lỗi, không coi là hết. Mỗi lệnh S3 có hạn tổng như `get`, gộp với `signal`.

**Kho giả** (`MemoryEmlStore`), thêm:

```ts
pageSize = 1000;                                        // số tệp một trang của listFiles
readonly modifiedAt = new Map<string, Date>();          // put ghi new Date(); ca được đặt lại
readonly unlistable = new Set<string>();                // prefix mà listDirs, listFiles báo lỗi
duringPut: ((key: string) => Promise<unknown>) | null;  // chạy sau khi đã lưu, trước khi put trả về
duringList: ((prefix: string, signal?: AbortSignal) => Promise<unknown>) | null; // trước khi listDirs, listFiles trả về
duringDelete: ((key: string) => Promise<unknown>) | null; // sau khi đã xóa, trước khi delete trả về
```

`listFiles` trả tệp theo khóa tăng dần, `cursor` là khóa cuối của trang trước, nên xóa tệp giữa hai trang không làm sót tệp.

## Bước quét

Chạy sau `deleteExpired`, chỉ khi bước đó chạy hết (`true`). Thư xóa tệp hỏng ở bước trước vẫn còn dòng thư nên không thành ứng viên.

1. `end = emlMonthPrefixOf(cutoff)`. Tháng của khóa phải **trước** tháng này. Tệp cùng tháng với mốc cắt để tới tháng sau, vì khóa không ghi ngày.
2. `listDirs('eml/')` lấy năm (đúng 4 chữ số), mỗi năm `listDirs('eml/<năm>/')` lấy tháng (`01`–`12`), từ cũ tới mới, dừng khi tới `end`. Tên khác bỏ qua.
3. Mỗi tháng đọc từng trang. Lọc `isEmlKey` và hơn 24 giờ so với `now`. Chia lô tối đa `RETENTION_BATCH` khóa, hỏi CSDL một câu cho cả lô để bỏ các khóa đang có dòng thư. Phần còn lại làm R2 từng tệp.
4. Nhật ký và dòng log thêm `orphans`; ghi nhật ký khi `deleted + failed + orphans > 0`. `failed` nay là số thư, tệp, thư mục không xử lý được.

| Tình huống | Hành vi |
|---|---|
| `signal` báo dừng | Kiểm **trước** mỗi `listDirs`, `listFiles`, câu hỏi CSDL và mỗi tệp. Đang xóa một tệp thì làm nốt tệp đó. Trả `false` → `EMAIL_RETENTION_INCOMPLETE`, nhật ký ghi đúng số đã xóa |
| Dừng đúng lúc đang chờ một trang | `signal` cắt lệnh đó; không tính `failed` |
| `listDirs('eml/')` lỗi | `failed + 1`, kết thúc bước quét |
| `listDirs` của một năm, hoặc `listFiles` của một tháng lỗi | `failed + 1`, sang năm hoặc tháng kế tiếp. Các trang đã đọc vẫn được xử lý |
| `exists`, `delete` lỗi | `failed + 1`, sang tệp kế tiếp |
| Không lấy được khóa trong 5 giây | `failed + 1`, kết thúc bước quét, trả `false` (chưa quét hết). Hàng đợi thử lại sau 5 phút |
| CSDL lỗi (trừ hết giờ chờ khóa) | Ném ra; nhật ký vẫn ghi phần đã làm, như `deleteExpired` hiện nay |
| CSDL lỗi sau khi `delete` đã xong | Tệp đó vẫn tính vào `orphans` |

Log không có khóa, đường dẫn, bucket. Đúng các câu sau; sửa `ALLOWED_MESSAGES` ở `email-log.ts` cho khớp, nếu không `afterEach` của mọi ca thư sẽ đỏ:

| Lúc | Câu log |
|---|---|
| Cuối lượt | `Email retention finished (deleted=1, failed=0, orphans=2)`; dừng sớm thì `stopped early`. Câu `not recorded` cũng thêm `orphans=` sau `failed=` |
| `listDirs`, `listFiles` lỗi | `Email files not listed (code=EML_LIST_FAILED)` |
| `exists` lỗi | `Unused email file not checked (code=EML_EXISTS_FAILED)` |
| `delete` lỗi | `Unused email file not deleted (code=EML_DELETE_FAILED)`, câu đã có |
| Hết giờ chờ khóa | `Email file sweep stopped (code=EML_SWEEP_LOCK_TIMEOUT)` |

Lỗi quá hạn của R1 không có `code`, nên `ingest` vẫn ghi `Email ingest failed (code=UNKNOWN)`.

## Tiêu chí đạt

Lượt có `failed > 0` hoặc dừng sớm thì `purge` ném `EMAIL_RETENTION_INCOMPLETE`: các ca đó đọc số ở dòng `audit_log`, không ở giá trị trả về. Thư trong T10-07, 08, 09, 14 có giờ nhận ở **tháng UTC trước** tháng của mốc cắt; hằng `EXPIRED` sẵn có cùng tháng với `CUTOFF` nên không dùng được.

| ID | Ca | Khẳng định | Bỏ gì để đỏ |
|---|---|---|---|
| T10-01 | `now` 01/03/2027 12:00 `+07:00`, 24 tháng. Tệp không có dòng thư ở `2025/02`, `2025/03`, `2025/04`; một tệp `2025/02` có dòng thư nhưng xóa hỏng ở bước trước; một tệp `2025/02` tên sai mẫu | Chỉ tệp đầu bị xóa; `orphans: 1`, `failed: 1` | Bỏ từng điều kiện: tháng, dòng thư, mẫu khóa |
| T10-02 | `cutoff` rơi vào 01/03 03:00 `+07:00` (tháng 2 theo UTC) | Tệp tháng 2 còn nguyên | Tính tháng theo `+07:00` |
| T10-03 | Tệp ghi đúng 24 giờ và 24 giờ + 1 ms trước `now` | Chỉ tệp sau bị xóa | `>=` |
| T10-04 | `pageSize = 200`, 201 tệp quá hạn. Tín hiệu dừng đến trong lần xóa tệp thứ 200 (`duringDelete`) | Không gọi thêm `listFiles`, `listDirs` hay câu CSDL nào; `orphans: 200` trong nhật ký; `EMAIL_RETENTION_INCOMPLETE` | Bỏ kiểm tín hiệu trước `listFiles` |
| T10-05 | Tín hiệu dừng đến lúc `deleteExpired` đọc lô cuối rỗng | `listDirs` 0 lần | Bỏ kiểm tín hiệu sau `nextBatch` |
| T10-06 | Tín hiệu dừng đến khi kho đang trả trang, kho không bao giờ trả lời (S3: máy chủ `node:http` treo) | `purge` kết thúc ngay, `failed: 0`, `EMAIL_RETENTION_INCOMPLETE` | Không truyền `signal` |
| T10-07 | Giữ lượt thu nhận sau `put` (`duringPut`), đẩy giờ thêm 25 giờ, chạy quét (tệp bị xóa), thả cho chạy tiếp. Làm với thư thường và thư không đọc được header | `ingest` ném lỗi; không dòng thư nào có khóa đó; kho không còn tệp của lượt đó; gọi `ingest` lại thì `DA_LUU` và `get` đọc được tệp | Bỏ R1 bước 3 |
| T10-08 | PostgreSQL: giao dịch thu nhận đã ghi dòng thư, chưa commit (giữ trong `MemoryQueue.duringEnqueue`); `purge` với `now` + 25 giờ; rồi commit | Tệp còn; `failed: 1`, `orphans: 0`; dòng thư đọc được tệp | Bỏ khóa dùng chung ở R1. Thêm: bỏ khóa riêng ở R2 |
| T10-09 | PostgreSQL: hai `purge` cùng liệt kê xong một tệp (`duringList` giữ tới khi đủ hai lượt) rồi mới cho xóa | Tổng `orphans` của hai kết quả và của nhật ký đều là 1 | Bỏ `exists` |
| T10-10 | Một tháng không đọc được, tháng sau có tệp quá hạn; một năm không đọc được, năm sau có tệp quá hạn. Kho giả; thêm kho đĩa thật với thư mục `chmod 000` (bỏ qua ca này trên Windows hoặc khi chạy bằng `root`) | Tệp phía sau bị xóa; `failed` đúng số nhánh lỗi; `EMAIL_RETENTION_INCOMPLETE` | Bỏ xử lý lỗi theo nhánh |
| T10-11 | `listDirs('eml/')` lỗi; `delete` lỗi ở tệp giữa ba tệp; CSDL lỗi ở lô thứ hai | Theo bảng ở trên; nhật ký có đúng số đã xóa | Đếm sau vòng lặp thay vì ngay khi xóa |
| T10-12 | `S3BlobStore` với máy chủ `node:http`: hai trang; `CommonPrefixes` hai trang; trang thiếu `IsTruncated`; còn trang mà thiếu mã trang; `HeadObject` 200, 404, 403, 500 | Đủ tệp; đủ thư mục; ba trường hợp sau là lỗi; đúng, sai, lỗi, lỗi | Đọc một trang; coi 403 là không có |
| T10-13 | `FileBlobStore`: liên kết tới thư mục và tới tệp; tệp `.tmp`; gốc không có; gốc có mà chưa có `eml` | Bỏ qua; bị `isEmlKey` loại ở bước quét; lỗi; rỗng | Đi theo liên kết |
| T10-14 | Tiến trình tắt sau `put` (giả lập bằng cách không bao giờ chạy tiếp), thu nhận lại, thư quá hạn, `purge` | Tệp của dòng thư: `deleted: 1`; tệp bỏ rơi: `orphans: 1`; kho rỗng | Bỏ bước quét |
| T10-15 | `[Hồi quy]` Mọi ca T01-xx | Không đổi, trừ `new_value`, dòng log và giá trị trả về của `purge` có thêm `orphans: 0` (cả ca gọi `purge` ở `email-ingest.service.test.ts`) | – |

**Điều kiện đóng ở #286 → ca:** lô đầy → T10-04; thu nhận chậm → T10-07, 08; thư mục tháng hỏng → T10-10; hai lượt chồng nhau → T10-09; quyền S3 → `deploy/README.md`.

## Bẫy

- `modifiedAt` của kho giả phải ghi lúc `put` hoặc do ca đặt. Lấy giờ máy lúc liệt kê thì ca tự đỏ khi qua một ngày nào đó.
- `purge` nhận `now`; R1 dùng giờ thật (`Date.now()`). Ca T10-07 giả `Date`, không giả bộ hẹn giờ của driver.
- PGlite chỉ có một kết nối: trong giao dịch của R2 không gọi `this.db`, nếu không sẽ treo. Ca T10-08, 09 chỉ chạy khi có `TEST_DATABASE_URL`. `duringList` chạy cả cho `listDirs`: điểm giữ của T10-09 lọc đúng prefix của tháng.
- `acquireAdvisoryXactLockUnqueued` hết giờ thì ném `ApiError`: bắt bằng `code === 'RATE_LIMITED'`, đừng để lẫn với lỗi CSDL.
- Lỗi Drizzle mang theo tham số, ở đây là khóa tệp. Lời chờ thành công trong kiểm thử bọc bằng `awaitSensitiveDb`; so khóa bằng `expectSafe`.
- `createEmailModule` bọc kho giả bằng ba hàm viết tay: thêm đủ ba hàm mới, nếu không ca gọi vào `undefined`.
- `listDirs`, `listFiles` ném lỗi: xét `signal?.aborted` trước, rồi mới đếm `failed`.
- `FileBlobStore` ghép khóa bằng `/`, không dùng `path.join`: trên Windows ra `\` thì `isEmlKey` loại hết.
- Bọc giao dịch ở `storeUnreadable` làm hỏng cách giả lỗi của hai ca có sẵn ("an error after the commit of an unreadable mail…", "an unreadable mail is committed only after its error…"): lỗi ném từ `save` nay làm giao dịch hoàn tác. Chuyển sang giả lỗi ở `db.transaction` như `loseAnswer`, giữ nguyên khẳng định.

## Bằng chứng trong PR

Dòng `FAIL` của T10-01 tới 12 và 14; T10-08, 09 chạy ở job `api-postgres`; mỗi điều kiện đóng của #286 kèm tên ca. Chủ dự án duyệt PR vì có sửa `docs/thiet-ke/`.

**Chưa chạy thử khi viết kế hoạch:** toàn bộ. Tài liệu này không có mã nháp; phần chứng minh ở "Hai quy tắc" là lập luận, T10-07 tới 09 là chỗ kiểm nó.
