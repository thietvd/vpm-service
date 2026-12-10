# GĐ1 đợt 1.1 – Lõi phân tích thư: kế hoạch thực hiện

> **Cho agent thực hiện:** dùng superpowers:subagent-driven-development (khuyến nghị) hoặc superpowers:executing-plans, làm lần lượt từng task. Mỗi task là một issue GitHub (nhãn `gđ1` + độ khó); tiến độ theo dõi trên issue, không đánh dấu trong file này.

**Mục tiêu:** dựng monorepo + CI và gói `@vpm/email-parser` – lõi phân tích thư thuần (không CSDL, không mạng) – khớp **100% 34 trường × 70 thư** của `docs/test-emails/expected.json`.

**Kiến trúc:** lõi gồm các hàm thuần: đọc `.eml` → lọc nguồn theo header → trích bảng 9 cột → Tower, câu mở đầu, D10 → vòng đời INC và cờ lặp 24 giờ. Hàm `processBatch` chạy cả lô với trạng thái giữ trong bộ nhớ (thay cho CSDL); GĐ2 dùng lại các hàm quyết định với trạng thái đọc từ `email_message`. Xem [kiến trúc](../thiet-ke/kien-truc.md) mục 3–4.

**Công nghệ:** TypeScript strict, Node.js 24 LTS, pnpm workspace, Vitest, ESLint (typescript-eslint) + Prettier, `mailparser` (MIME, RFC 2047), `htmlparser2` + `domutils` (bảng HTML), `entities` (giải mã thực thể), GitHub Actions. Phát triển: `typescript`, `vitest`, `eslint`, `typescript-eslint`, `prettier`, `@types/node`, `@types/mailparser`.

**Căn cứ:** [đặc tả](../dac-ta-he-thong-vpm.md) mục 2.4, 5.5.2, 6.6, 13.2, 13.4; [thiết kế bộ đọc email](../thiet-ke/bo-doc-email.md) §5, §6, §9; [bộ thư mẫu](../test-emails/README.md).

## Ràng buộc chung

- TypeScript `strict: true`, `noUncheckedIndexedAccess: true`; ESM (`"type": "module"`); Node `>=24`.
- Chỉ thêm các thư viện liệt kê ở trên; giấy phép MIT/Apache/BSD; ghi lý do trong PR. Lõi `packages/email-parser/src/` không nhập NestJS, CSDL, mạng, `fs` (chỉ thư mục `test/` được đọc tệp).
- Mã giữ nguyên đặc tả: trạng thái thư `MOI, BO_QUA, DA_PHAN_TICH, CHO_XAC_NHAN, HANG_DOI_TAY, TRUNG, DA_CAP_NHAT_TICKET, TMS_KHONG_KHOP, DA_TAO_TICKET, LOI`; lý do `BO_QUA`: `RE_FW, NGUOI_GUI_LA, VONG_LAP, TU_CHOI_THU_CONG`; lý do `HANG_DOI_TAY`: `KHONG_KHOP_MAU, THIEU_TRUONG_BAT_BUOC, BUOC_TMS_LA, LOAI_LOI_CAN_DUYET, KHONG_TIM_THAY_THIET_BI, NHIEU_THIET_BI, XAC_THUC_THAT_BAI, LOI_HE_THONG`; cờ `MAY_DANG_CO_TICKET_MO, CANH_BAO_LAP`.
- Mã chỉ có trong bộ kiểm thử (`TIEP_NHAN`, `NON_TMS_SENDER`, `DMARC_FAIL`) **chỉ** xuất hiện trong `test/expected-adapter.ts`, không có trong `src/`. Trong `src/`, "đạt lọc nguồn, đi tiếp" mang tên nội bộ `DAT_LOC` (không phải `email_message.state`).
- `fault_start_time` là chuỗi ISO giờ địa phương kèm `+07:00` (ví dụ `2026-11-04T22:22:34+07:00`).
- Kiểm thử chỉ dùng `docs/test-emails/` và dữ liệu tự dựng (`example.com`, SĐT `0900000…`). **Không sửa `docs/test-emails/expected.json`.** Không ghi nội dung thư ra log.
- Chạy pnpm qua `corepack pnpm …` (không cài pnpm toàn cục).

## Điểm cần soát (không task nào có sẵn kiểm thử, đã giao vào task sở hữu)

1. Tiêu đề cột bảng 9 cột khác hoa/thường hoặc thứ tự (`Reference Number`) → vẫn nhận bảng (Task 3).
2. Ô `Start Date` sai định dạng hoặc tháng lạ → `fault_start_time = null`, không ném lỗi (Task 3).
3. Tệp `.eml` không có phần `text/html` → `html = ''`, đi tiếp như thư không có bảng (`KHONG_KHOP_MAU`), không ném lỗi (Task 2).
4. Header `From` dạng `"Tên" <SUPPORT.VHML@TPB.COM.VN>` → `sender` viết thường, `senderOk = true` (Task 2).
5. Thư `Close` đến trước thư `Assigned` cùng mã INC → `TMS_KHONG_KHOP` rồi `TAO_MOI`; thư thiếu header `Date` xếp cuối lô, không ném lỗi (Task 6).

---

### Task 1: Dựng monorepo, gói mã dùng chung và CI

Độ khó: **vừa**.

**Files:**
- Create: `package.json`, `pnpm-workspace.yaml`, `tsconfig.base.json`, `eslint.config.js`, `.prettierrc.json`, `.prettierignore`, `.nvmrc` (`24`)
- Create: `packages/shared/{package.json,tsconfig.json,src/index.ts,src/email-codes.ts}`
- Create: `packages/email-parser/{package.json,tsconfig.json,src/index.ts}`
- Create: `.github/workflows/ci.yml`
- Test: `packages/shared/test/email-codes.test.ts`

**Interfaces:**
- Produces: gói `@vpm/shared` xuất `EMAIL_STATES`, `BO_QUA_REASONS`, `HANG_DOI_TAY_REASONS`, `DUP_FLAGS`, `TMS_STEPS` (mảng `as const`) và các kiểu `EmailState`, `BoQuaReason`, `HangDoiTayReason`, `DupFlag`, `TmsStep` (`(typeof X)[number]`).
- `package.json` gốc có `"private": true`, `"packageManager": "pnpm@<bản 10+ ổn định mới nhất>"` (corepack và `pnpm/action-setup` đọc trường này), `"engines": { "node": ">=24" }`; các thư viện phát triển ở mục Công nghệ đặt ở gốc. `packages/email-parser/package.json`: `dependencies` = `@vpm/shared` (`workspace:*`), `mailparser`, `htmlparser2`, `domutils`, `entities`. `tsconfig.json` của mỗi gói `include` cả `src/` và `test/`, `types: ["node"]`. `.gitignore` đã có `node_modules/`, `dist/`, `coverage/`.
- Produces: lệnh gốc `corepack pnpm lint`, `corepack pnpm typecheck`, `corepack pnpm test` (chạy `-r` cho mọi gói). Mỗi gói có script `typecheck` = `tsc --noEmit`, `test` = `vitest run`; `exports` của gói trỏ thẳng `./src/index.ts` (cách đóng gói cho API chốt ở đợt 1.2).

- [ ] **Bước 1: Viết kiểm thử thất bại** `email-codes.test.ts`: `expect(EMAIL_STATES).toEqual(['MOI','BO_QUA','DA_PHAN_TICH','CHO_XAC_NHAN','HANG_DOI_TAY','TRUNG','DA_CAP_NHAT_TICKET','TMS_KHONG_KHOP','DA_TAO_TICKET','LOI'])`; tương tự cho 3 danh sách lý do/cờ ở mục Ràng buộc chung và `TMS_STEPS = ['Assigned','In Progress','Arrived','Pending Arrival','Close']`.
- [ ] **Bước 2: Chạy** `corepack pnpm install && corepack pnpm test` → FAIL (chưa có `email-codes.ts`).
- [ ] **Bước 3: Viết** `packages/shared/src/email-codes.ts` và cấu hình gốc. Dùng bản ổn định mới nhất của các thư viện; nếu `typescript-eslint` chưa hỗ trợ TypeScript 7 thì dùng TypeScript 6.x mới nhất và ghi rõ trong PR. ESLint dùng cấu hình `recommendedTypeChecked` của typescript-eslint, bỏ qua `dist/`, `coverage/`.
- [ ] **Bước 4: Viết** `ci.yml`: chạy khi `pull_request` vào `dev`/`main` và `push` lên `dev`/`main`; `permissions: contents: read`; các bước: checkout → `pnpm/action-setup` → `actions/setup-node` (`node-version-file: .nvmrc`, `cache: pnpm`) → `pnpm install --frozen-lockfile` → `pnpm lint` → `pnpm typecheck` → `pnpm test`. Dùng bản chính mới nhất của từng action.
- [ ] **Bước 5: Chạy** `corepack pnpm lint && corepack pnpm typecheck && corepack pnpm test` → cả ba PASS.
- [ ] **Bước 6: Commit** `package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json eslint.config.js .prettierrc.json .prettierignore .nvmrc packages/ .github/workflows/ci.yml` – "Dựng monorepo pnpm, gói @vpm/shared và CI".

**Xong khi:** ba lệnh trên PASS ở máy và CI của PR xanh. PR đụng `.github/**` nên chủ dự án gộp.

---

### Task 2: Đọc thư `.eml`, lọc nguồn và bộ chấm 70 thư

Độ khó: **vừa**.

**Files:**
- Create: `packages/email-parser/src/types.ts`, `src/read-eml.ts`, `src/source-filter.ts`, `src/config.ts`, `src/process-batch.ts`
- Create: `packages/email-parser/test/load-samples.ts`, `test/expected-adapter.ts`
- Test: `test/source-filter.test.ts`, `test/read-eml.test.ts`, `test/golden.test.ts`

**Interfaces:**
- Consumes: `@vpm/shared` (`BoQuaReason`, `HangDoiTayReason`).
- Produces (`types.ts`):
  - `interface MailHeaders { from: string; subject: string; date: Date | null; messageId: string | null; inReplyTo: string | null; references: string[]; autoSubmitted: string | null; xAutoreply: string | null; authenticationResults: string | null }`
  - `interface RawMail { headers: MailHeaders; html: string }`
  - `interface AuthResult { spf: string | null; dkim: string | null; dmarc: string | null }`
  - `type FilterAction = 'DAT_LOC' | 'BO_QUA' | 'HANG_DOI_TAY'` – `DAT_LOC` là tên nội bộ cho "đạt lọc nguồn, đi tiếp" (không phải `email_message.state`).
  - `interface SourceFilterResult { action: FilterAction; reason: 'RE_FW' | 'NGUOI_GUI_LA' | 'VONG_LAP' | 'XAC_THUC_THAT_BAI' | null; sender: string; senderOk: boolean; subjectOk: boolean; isReFw: boolean; auth: AuthResult }`
  - `interface ParserConfig { allowedSenders: string[]; systemSenders: string[]; subjectRegex: RegExp; blockDmarcFail: boolean; reviewRules: ReviewRule[]; repeatWindowHours: number }` (`ReviewRule` ở Task 5; Task 2 khai báo trước kiểu `interface ReviewRule { match: 'prefix' | 'contains'; pattern: string }`).
  - `interface InputMail { file: string; raw: Uint8Array }`; `interface EmailOutcome { file: string; headerDate: Date | null; filter: SourceFilterResult }` – các task sau **thêm** thuộc tính vào `EmailOutcome`.
- Produces: `readEml(raw: Uint8Array): Promise<RawMail>`; `parseAuthResults(value: string | null): AuthResult`; `filterSource(h: MailHeaders, cfg: ParserConfig): SourceFilterResult`; `processBatch(mails: InputMail[], cfg: ParserConfig): Promise<EmailOutcome[]>` (trả theo thứ tự đầu vào); `TPBANK_TMS_CONFIG: ParserConfig = { allowedSenders: ['support.vhml@tpb.com.vn'], systemSenders: [], subjectRegex: /\bKPSC\b/, blockDmarcFail: true, reviewRules: DEFAULT_REVIEW_RULES, repeatWindowHours: 24 }` (Task 2 đặt `reviewRules: []` và **không** nhập `DEFAULT_REVIEW_RULES`; Task 5 đổi).
- Produces (test): `loadSamples(): InputMail[]` (70 tệp, sắp theo tên); `loadExpected(): Record<string, unknown>[]`; `toExpected(o: EmailOutcome): Record<string, unknown>`; trong `golden.test.ts` hằng `CHECKED_FIELDS: string[]` – mỗi task sau nối thêm trường của mình.

Quy tắc `filterSource` (thiết kế §5, đặc tả 6.6; theo đúng thứ tự, dừng ở luật đầu tiên khớp):
1. `isReFw` = tiêu đề khớp `/^\s*(re|fw|fwd|tl|tr)\s*:/i` **hoặc** có `In-Reply-To` **hoặc** `References` khác rỗng → `BO_QUA`, `RE_FW`.
2. `sender` = địa chỉ trong `From`, viết thường. `sender` thuộc `systemSenders` (địa chỉ gửi của chính hệ thống VPM) → `BO_QUA`, `VONG_LAP` (đặt trước luật 3 để luật này có tác dụng; địa chỉ VPM điền khi có, GĐ3).
3. `senderOk` = thuộc `allowedSenders` (so viết thường). Không thuộc → `BO_QUA`, `NGUOI_GUI_LA` (gồm thư iService).
4. Chống vòng lặp: `Auto-Submitted` có và khác `no`, hoặc có `X-Autoreply`, hoặc tiêu đề khớp `/In Progress T\d{12}|Đang xử lý T\d{12}/i` → `BO_QUA`, `VONG_LAP`.
5. `auth.dmarc === 'fail'` và `blockDmarcFail` → `HANG_DOI_TAY`, `XAC_THUC_THAT_BAI`.
6. Còn lại → `DAT_LOC`, `reason = null`.
- `subjectOk = cfg.subjectRegex.test(subject)` luôn tính nhưng **không** dùng để lọc (thư `sample-036`, `sample-040` không có `KPSC` vẫn `TIEP_NHAN` theo `expected.json`).
- `parseAuthResults`: lấy giá trị đầu tiên của `spf=`, `dkim=`, `dmarc=` (viết thường); thiếu → `null`.

Ánh xạ trong `toExpected` (chỉ ở bộ kiểm thử): `filter_action ← { DAT_LOC: 'TIEP_NHAN', BO_QUA: 'BO_QUA', HANG_DOI_TAY: 'HANG_DOI_TAY' }[action]`; `reject_reason ← { RE_FW: 'RE_FW', NGUOI_GUI_LA: 'NON_TMS_SENDER', XAC_THUC_THAT_BAI: 'DMARC_FAIL', VONG_LAP: 'VONG_LAP' }[reason] ?? null`; `sender, sender_ok, subject_ok, is_re_fw, auth`.

- [ ] **Bước 1: Viết kiểm thử thất bại** `source-filter.test.ts` (dựng `MailHeaders` tay): tiêu đề `Re: KPSC ...` từ người gửi lạ → `{action:'BO_QUA', reason:'RE_FW'}`; `From` `VN.iService@grgbanking.com` → `NGUOI_GUI_LA`; người gửi TMS có `Auto-Submitted: auto-generated` → `VONG_LAP`; người gửi TMS, tiêu đề `KPSC In Progress T202612090001` → `VONG_LAP`; người gửi TMS, `Authentication-Results: ... spf=softfail ... dkim=fail ... dmarc=fail` → `{action:'HANG_DOI_TAY', reason:'XAC_THUC_THAT_BAI', auth:{spf:'softfail',dkim:'fail',dmarc:'fail'}}`; `"Tên" <SUPPORT.VHML@TPB.COM.VN>` → `sender:'support.vhml@tpb.com.vn', senderOk:true` (điểm soát 4); `sender` thuộc `systemSenders` → `VONG_LAP`; người gửi TMS không có `Authentication-Results` → `{action:'DAT_LOC', auth:{spf:null,dkim:null,dmarc:null}}`.
- [ ] **Bước 2: Viết kiểm thử thất bại** `read-eml.test.ts`: `readEml` trên `sample-023-cdm-assigned.eml` → `headers.from` chứa `support.vhml@tpb.com.vn`, `html` chứa `ATM ID`; một `.eml` tự dựng chỉ có `text/plain` → `html === ''` (điểm soát 3).
- [ ] **Bước 3: Viết** `golden.test.ts` với `CHECKED_FIELDS = ['filter_action','reject_reason','sender','sender_ok','subject_ok','is_re_fw','auth']`: chạy `processBatch(loadSamples(), TPBANK_TMS_CONFIG)`, so từng trường với phần tử cùng `file` trong `expected.json`, gom mọi chỗ lệch thành mảng `{file, field, got, want}` rồi `expect(mismatches).toEqual([])`; kiểm `outcomes.length === 70`. Đường dẫn bộ mẫu: `new URL('../../../docs/test-emails/', import.meta.url)`.
- [ ] **Bước 4: Chạy** `corepack pnpm --filter @vpm/email-parser test` → FAIL.
- [ ] **Bước 5: Viết** `read-eml.ts` (dùng `simpleParser` của `mailparser`; `html` lấy `parsed.html` nếu là chuỗi, ngược lại `''`), `source-filter.ts`, `config.ts`, `process-batch.ts` (đọc → lọc; chưa phân tích thân thư).
- [ ] **Bước 6: Chạy** lại → PASS: 70/70 thư khớp 7 trường lọc nguồn.
- [ ] **Bước 7: Commit** – "Lõi phân tích thư: đọc .eml, lọc nguồn, bộ chấm 70 thư".

---

### Task 3: Trích bảng 9 cột và các trường cơ bản

Độ khó: **vừa**.

**Files:**
- Create: `packages/email-parser/src/html.ts`, `src/table-fields.ts`
- Modify: `src/types.ts`, `src/process-batch.ts`, `test/expected-adapter.ts`, `test/golden.test.ts`
- Test: `test/html.test.ts`, `test/table-fields.test.ts`

**Interfaces:**
- Produces (`html.ts`): `type Table = string[][]` (hàng → ô, chữ ô đã chuẩn hóa); `extractTables(html: string): Table[]` – mọi thẻ `table` theo thứ tự xuất hiện; hàng là các `tr` có thẻ `table` gần nhất là bảng đó (kể cả `tr` nằm trong `thead`/`tbody`); ô là `td` và `th`; chữ ô = nối các nút chữ, `<br>` → `\n`, kết thúc `<p>`/`<div>` → `\n`, thực thể đã giải mã (`htmlparser2.parseDocument` + `domutils`). `cellLines(cell: string): string[]` – tách theo `\r\n|\r|\n`, `trim()` từng dòng (bỏ cả `&nbsp;`), bỏ dòng rỗng. `documentLines(html: string): string[]` – bỏ khối `<style>`/`<script>`, đổi `<br>`, `</p>`, `</div>`, `</tr>` thành `\n`, bỏ mọi thẻ, giải mã thực thể (`entities.decodeHTML`), rồi như `cellLines`.
- Produces (`table-fields.ts`): `FIELD_COLUMNS = ['ATM ID','ATM NAME','Address','Contact','Reference number','Start Date','Problem','Tower','Step'] as const`; `parseTableFields(html: string): TableFields` với
  `interface TableFields { hasFieldTable: boolean; terminalNo: string | null; referenceNo: string | null; machineType: string; locationTag: string; address: string; contacts: string[]; hasPrimaryContact: boolean; stepRaw: string; step: string; stepMultiLine: boolean; stepValid: boolean; problemLines: string[]; problemFirstLine: string; towerCell: string; eventsCount: number; emailType: 'TU_DONG' | 'NGUOI_NHAP'; faultStartTime: string | null }`.
- Produces: `EmailOutcome.table: TableFields`. Thư `BO_QUA` dùng `parseTableFields('')` (không đọc thân thư).

Quy tắc (đã đối chiếu khớp 70/70 thư):
- **Bảng trường:** bảng đầu tiên có hàng đầu gồm đúng 9 tiêu đề `FIELD_COLUMNS` (không xét thứ tự, so không phân biệt hoa/thường sau `trim`) và có ít nhất 2 hàng; giá trị lấy ở hàng 2 theo tên cột. Không có → `hasFieldTable = false`, mọi chuỗi `''`, mảng rỗng, `terminalNo/referenceNo/faultStartTime = null`, `eventsCount = 0`.
- `terminalNo`: dòng đầu ô `ATM ID`, khớp `^\d{8}$` (giữ số 0 đầu), không khớp → `null`.
- `referenceNo`: dòng đầu ô `Reference number` khớp `^[A-Z]{1,4}\d{10,16}$`; không khớp thì tìm `\b([A-Z]{1,4}\d{10,16})\b` trong ô; không có → `null`.
- `machineType` / `locationTag`: tách dòng đầu ô `ATM NAME` theo khoảng trắng; từ 1 viết hoa (`eKYC` → `EKYC`), từ 2 giữ nguyên (`HN`, `HCM`, `TPBank`); thiếu → `''`.
- `contacts` = `cellLines(Contact)`; `hasPrimaryContact` = có dòng khớp `/(?<!\d)0\d{8,10}(?!\d)/`.
- `step`: dòng cuối của `cellLines(Step)` (rỗng → `''`); `stepRaw` = các dòng nối bằng `\n`; `stepMultiLine` = hơn 1 dòng; `stepValid` = `step` thuộc `TMS_STEPS`.
- `problemLines` = `cellLines(Problem)`; `problemFirstLine` = dòng đầu hoặc `''`. `towerCell` = chữ ô `Tower` (Task 4 dùng).
- `eventsCount` = số bảng có ô đầu tiên của hàng đầu là `List Events` (chỉ đếm khi `hasFieldTable`); `emailType = eventsCount > 0 ? 'TU_DONG' : 'NGUOI_NHAP'`.
- `faultStartTime`: ô `Start Date` khớp `^(\d{2})-([A-Za-z]{3})-(\d{4}) (\d{2}):(\d{2}):(\d{2})$`, tháng tiếng Anh viết tắt (`Jan`…`Dec`, không phân biệt hoa/thường) → `yyyy-MM-ddTHH:mm:ss+07:00`; không khớp → `null`.

- [ ] **Bước 1: Viết kiểm thử thất bại** `html.test.ts`: `extractTables('<table><tr><td>&nbsp;A<br>B</td><td><p>x</p><p>y</p></td></tr></table>').map(t => t.map(r => r.map(cellLines)))` → `[[[['A','B'],['x','y']]]]`; bảng lồng `<table><tr><td><table><tr><td>c</td></tr></table></td></tr><tr><td>d</td></tr></table>` → bảng cha có 2 hàng, bảng con có 1 hàng `['c']`; `documentLines('<style>p{}</style><p>Dear A</p><p>Máy &amp; B</p>')` → `['Dear A','Máy & B']`.
- [ ] **Bước 2: Viết kiểm thử thất bại** `table-fields.test.ts` trên thư mẫu: `sample-023` → `{terminalNo:'60900014', referenceNo:'INC26110490000014', machineType:'CDM', locationTag:'HCM', step:'Assigned', contacts.length:2, hasPrimaryContact:true, eventsCount:0, emailType:'NGUOI_NHAP', faultStartTime:'2026-11-04T22:22:34+07:00'}`; `sample-016` → `stepRaw:'Assigned\nIn Progress', step:'In Progress', stepMultiLine:true`; `sample-013` → `step:'Opening', stepValid:false`; `sample-001` → `eventsCount:2, emailType:'TU_DONG', contacts.length:3`; `sample-002` → `hasPrimaryContact:false`; `sample-006` → `hasFieldTable:false, eventsCount:0`. Thêm 2 ca tự dựng: tiêu đề `Reference Number` viết khác hoa và đảo thứ tự cột → vẫn nhận bảng (điểm soát 1); `Start Date` = `31-Foo-2026 10:00:00` → `faultStartTime:null` (điểm soát 2).
- [ ] **Bước 3:** nối vào `CHECKED_FIELDS`: `has_field_table, terminal_no, reference_no, machine_type, location_tag, step, step_raw, step_multi_line, step_valid, problem_first_line, contacts_count, has_primary_contact, events_count, email_type, fault_start_time`; ánh xạ trong `toExpected` (`contacts_count ← contacts.length`).
- [ ] **Bước 4: Chạy** → FAIL. **Bước 5: Viết** `html.ts`, `table-fields.ts`, gắn vào `processBatch`. **Bước 6: Chạy** → PASS (70/70 thư, 22 trường).
- [ ] **Bước 7: Commit** – "Lõi phân tích thư: trích bảng 9 cột".

---

### Task 4: Ô Tower và luật suy luận `tower_v1`

Độ khó: **đơn giản**.

**Files:** Create `src/tower.ts`; Modify `src/types.ts`, `src/process-batch.ts`, `test/expected-adapter.ts`, `test/golden.test.ts`; Test `test/tower.test.ts`.

**Interfaces:**
- Consumes: `cellLines` (Task 3), `TableFields.towerCell`, `TableFields.problemLines`.
- Produces: `parseTower(towerCell: string, problemLines: string[]): TowerResult`, `interface TowerResult { tower: 'LEFT' | 'RIGHT'; towerNote: string | null; towerSuyLuan: boolean; towerRawKind: 'EXACT' | 'LEADING_WITH_NOTE' | 'EMPTY' | 'MIXED_TEXT'; towerKey: string }`; `EmailOutcome.tower: TowerResult`.

Quy tắc (thiết kế §6.2, đã đối chiếu 70/70):
- `towerKey` = `cellLines(towerCell)` nối bằng một dấu cách (dùng để so thư gửi lại ở Task 6).
- `towerKey` khớp `/^(left|right)\b\s*(.*)$/i` → `tower` viết hoa, `towerNote` = phần còn lại đã `trim` hoặc `null`, `towerSuyLuan = false`, `towerRawKind` = có phần còn lại ? `LEADING_WITH_NOTE` : `EXACT`.
- Ngược lại: `towerRawKind` = `towerKey` rỗng ? `EMPTY` : `MIXED_TEXT`; `towerNote` = `towerKey` hoặc `null`; `towerSuyLuan = true`; `tower` theo `tower_v1`: (1) dòng cuối của `problemLines.slice(1)` bắt đầu bằng `left`/`right` (không phân biệt hoa/thường) → giá trị đó; (2) nối mọi `problemLines` bằng dấu cách, viết thường, **chứa** một trong `dispenser, deposit, acceptor, cash, cdm, crm, shutter, tiền, kẹt tiền, kén tiền, note, epp, encryptor` → `RIGHT`; (3) còn lại `LEFT` (kể cả thư không có bảng).

- [ ] **Bước 1: Viết kiểm thử thất bại** `tower.test.ts`: `parseTower('Right', [...])` → `{tower:'RIGHT', towerNote:null, towerSuyLuan:false, towerRawKind:'EXACT'}`; `('Left kén Finger', ['kén Finger'])` → `{tower:'LEFT', towerNote:'kén Finger', towerRawKind:'LEADING_WITH_NOTE'}`; `('', ['Máy báo lỗi kén tiền nhiều'])` → `{tower:'RIGHT', towerNote:null, towerSuyLuan:true, towerRawKind:'EMPTY'}`; `('Lỗi camera timeout', ['Lỗi camera timeout'])` → `{tower:'LEFT', towerNote:'Lỗi camera timeout', towerSuyLuan:true, towerRawKind:'MIXED_TEXT'}`; `('', ['Lỗi X', 'ghi chú', 'Right'])` → `RIGHT` theo luật (1); `('', [])` → `{tower:'LEFT', towerRawKind:'EMPTY'}`.
- [ ] **Bước 2:** nối `tower, tower_note, tower_suy_luan, tower_raw_kind` vào `CHECKED_FIELDS` và `toExpected`.
- [ ] **Bước 3: Chạy** → FAIL. **Bước 4: Viết** `tower.ts`, gắn vào `processBatch`. **Bước 5: Chạy** → PASS (70/70, 26 trường).
- [ ] **Bước 6: Commit** – "Lõi phân tích thư: Tower và tower_v1".

---

### Task 5: Câu mở đầu, tên lỗi và lọc loại lỗi cần duyệt (D10)

Độ khó: **vừa**.

**Files:** Create `src/intro.ts`, `src/review-rules.ts`; Modify `src/types.ts`, `src/config.ts`, `src/process-batch.ts`, `test/expected-adapter.ts`, `test/golden.test.ts`; Test `test/intro.test.ts`, `test/review-rules.test.ts`.

**Interfaces:**
- Consumes: `documentLines` (Task 3), `TableFields.problemFirstLine`, `ParserConfig.reviewRules`.
- Produces: `parseIntro(lines: string[]): IntroResult`, `interface IntroResult { introForm: 'a' | 'b' | 'c' | 'd' | null; introFaultName: string; faultCategory: string | null }`; `resolveFaultName(problemFirstLine: string, intro: IntroResult): string`; `matchesReviewRules(problemFirstLine: string, rules: ReviewRule[]): boolean`; `DEFAULT_REVIEW_RULES: ReviewRule[] = [{ match: 'prefix', pattern: 'Laser Printer' }, { match: 'contains', pattern: 'Open slow transaction' }]` (khởi tạo theo D10; trên hệ thống thật đọc từ `customer_config.d10_review_rules`); `EmailOutcome.intro: IntroResult`, `EmailOutcome.faultName: string`, `EmailOutcome.isReviewFault: boolean`.

Quy tắc (thiết kế §6.1, đã đối chiếu 70/70):
- Câu mở đầu = dòng đầu tiên của `documentLines(html)` **không** bắt đầu bằng `dear` (không phân biệt hoa/thường); không có → `''`.
- Dạng c: `/^Máy\s+(?:CRS|VTM|CDM)\s+.+?\s+\d{8}\s+đang lỗi\s+(.+)$/iu` → `'c'`, phần lỗi = nhóm 1.
- Mẫu tổng quát: `/^(Máy đang|Anh\\Ch[iị])\s+(?:(In Progress|Completed|Pending Arrival)\s+)?lỗi\s+(.+)$/iu` → không có trạng thái: `'a'`; tiền tố `Máy đang` và trạng thái `In Progress`: `'b'`; các trường hợp có trạng thái còn lại: `'d'`; phần lỗi = nhóm 3. Không khớp cả hai → `null` (ví dụ `Anh\CHị Waiting lỗi …`, thư eKYC/CRM).
- `introFaultName` = phần lỗi cắt trước `/\s+phân loại/iu`, gộp khoảng trắng, `trim`; không khớp mẫu → `''`.
- `faultCategory` = nhóm 1 của `/phân loại(?: lỗi)?\s+(.+)$/iu` trên câu mở đầu, `trim`; không có → `null` (tính cả khi dạng `null`).
- `resolveFaultName` = `problemFirstLine` nếu khác rỗng, ngược lại `introFaultName` (chỉ là dự phòng, đặc tả FR-M5-04).
- `matchesReviewRules`: `prefix` → dòng đầu (viết thường) bắt đầu bằng mẫu (viết thường); `contains` → chứa mẫu; dòng đầu rỗng → `false`.

- [ ] **Bước 1: Viết kiểm thử thất bại** `intro.test.ts`: `['Dear Anh\\Chị!', 'Máy đang lỗi Card Reader - The device is powered off']` → `{introForm:'a', introFaultName:'Card Reader - The device is powered off', faultCategory:null}`; `['Máy đang  In Progress  lỗi máy 9000000002 không chụp CCCD  phân loại lỗi  IDCARD Fail']` → `{introForm:'b', introFaultName:'máy 9000000002 không chụp CCCD', faultCategory:'IDCARD Fail'}`; `['Máy VTM HN CHI NHANH 06 00900006 đang lỗi Lỗi giao dịch rút tiền']` → `'c'`; `['Anh\\CHị  In Progress  lỗi Deposit - X']` → `'d'`; `['Máy đang  Pending Arrival  lỗi Captured card in 24 hours']` → `'d'`; `['Anh\\CHị  Waiting  lỗi Deposit - X']` → `null`. `resolveFaultName('', {introFaultName:'Card Dispenser - The card supply unit 2 is almost empty.', …})` → chuỗi đó.
- [ ] **Bước 2: Viết kiểm thử thất bại** `review-rules.test.ts`: `'Laser Printer - A4 Printer Error'` → `true`; `'laser printer x'` → `true`; `'Open slow transaction'` → `true`; `'Lỗi Open slow transaction tại quầy'` → `true` (contains); `'Printer Laser'` → `false`; `''` → `false`.
- [ ] **Bước 3:** đổi `TPBANK_TMS_CONFIG.reviewRules = DEFAULT_REVIEW_RULES`; nối `intro_form, fault_name, fault_category, is_d10_review_fault` vào `CHECKED_FIELDS` và `toExpected`.
- [ ] **Bước 4: Chạy** → FAIL. **Bước 5: Viết** `intro.ts`, `review-rules.ts`, gắn vào `processBatch`. **Bước 6: Chạy** → PASS (70/70, 30 trường).
- [ ] **Bước 7: Commit** – "Lõi phân tích thư: câu mở đầu, tên lỗi, lọc D10".

---

### Task 6: Vòng đời INC, lý do hàng đợi và cờ lặp 24 giờ – đạt 70/70

Độ khó: **phức tạp**.

**Files:** Create `src/lifecycle.ts`; Modify `src/types.ts`, `src/process-batch.ts`, `src/index.ts`, `test/expected-adapter.ts`, `test/golden.test.ts`; Test `test/lifecycle.test.ts`, `test/process-batch.test.ts`.

**Interfaces:**
- Consumes: `TableFields`, `TowerResult.towerKey`, `EmailOutcome.isReviewFault`, `ParserConfig.repeatWindowHours`.
- Produces:
  - `type Lifecycle = 'TAO_MOI' | 'LOAI_LOI_CAN_DUYET' | 'CAP_NHAT_GUI_LAI' | 'BO_TRUNG' | 'TMS_ARRIVED' | 'TMS_PENDING_ARRIVAL' | 'DONG_TMS' | 'TMS_KHONG_KHOP' | 'BUOC_TMS_LA' | 'KHONG_KHOP_MAU'` (nhánh dự kiến, thiết kế §9; ở `CHAY_THU` ghi vào `email_message.parsed`).
  - `interface IncSnapshot { problemKey: string; towerKey: string; closedSeen: boolean }`; `incSnapshot(t: TableFields, tower: TowerResult, closedSeen: boolean): IncSnapshot` với `problemKey = t.problemLines.join('\n')`.
  - `decideLifecycle(t: TableFields, isReviewFault: boolean, last: IncSnapshot | undefined, current: IncSnapshot): Lifecycle`.
  - `queueReasonOf(filter: SourceFilterResult, lifecycle: Lifecycle | null): HangDoiTayReason | null`.
  - `interface PriorTicket { referenceNo: string; faultStartTime: string; problemFirstLine: string }`; `interface RepeatResult { repeat: boolean; sameProblem: boolean | null }`; `checkRepeat(c: PriorTicket, prior: PriorTicket[], windowHours: number): RepeatResult`.
  - `EmailOutcome.lifecycle: Lifecycle | null`, `EmailOutcome.queueReason: HangDoiTayReason | null`, `EmailOutcome.repeat: RepeatResult`.
  - `index.ts` xuất mọi hàm, kiểu và `TPBANK_TMS_CONFIG` để GĐ2 dùng.

Quy tắc (thiết kế §9, đã đối chiếu 70/70):
- `decideLifecycle`: không có bảng → `KHONG_KHOP_MAU`; `!stepValid` → `BUOC_TMS_LA`; `step` là `Assigned`/`In Progress`: có `last` → (`problemKey` hoặc `towerKey` khác `last`, **hoặc** `last.closedSeen` – thư giao đến sau thư `Close`, thiết kế §9 nhánh 2a) ? `CAP_NHAT_GUI_LAI` : `BO_TRUNG`; không có `last` → `isReviewFault ? LOAI_LOI_CAN_DUYET : TAO_MOI`; `step` là `Arrived`/`Pending Arrival`/`Close`: có `last` → `TMS_ARRIVED`/`TMS_PENDING_ARRIVAL`/`DONG_TMS`, không có → `TMS_KHONG_KHOP`. So **toàn bộ** ô `Problem` và ô `Tower` nguyên văn, không chỉ dòng đầu (cặp `sample-034` → `sample-051` chỉ khác ghi chú `Left` và ô Tower trống).
- `queueReasonOf`: `filter.action === 'HANG_DOI_TAY'` → `filter.reason`; lifecycle là `KHONG_KHOP_MAU`/`BUOC_TMS_LA`/`LOAI_LOI_CAN_DUYET` → chính mã đó; còn lại `null`.
- `checkRepeat`: các `prior` cùng máy, khác `referenceNo`, `|Δ faultStartTime| ≤ windowHours` giờ → `repeat = true`, `sameProblem` = có `prior` cùng `problemFirstLine`; không có → `{repeat:false, sameProblem:null}`.
- `processBatch`: chỉ thư `DAT_LOC` đi vào vòng đời, xử lý theo `headerDate` tăng dần (bằng nhau → theo `file`; thiếu `Date` → cuối lô, giữa chúng cũng theo `file`). Giữ `Map<referenceNo, IncSnapshot>` (ghi snapshot của thư sau `TAO_MOI`, `CAP_NHAT_GUI_LAI`, `BO_TRUNG`, giữ nguyên `closedSeen` cũ; sau `DONG_TMS` chỉ đặt `closedSeen = true`). Thư gửi lại của một INC còn ở `LOAI_LOI_CAN_DUYET` không có snapshot nên lại ra `LOAI_LOI_CAN_DUYET` – chủ ý: việc gắn liên kết chờ theo thư đầu (FR-M5-10) làm ở GĐ2 và `Map<terminalNo, PriorTicket[]>` (chỉ thư `TAO_MOI` mới gọi `checkRepeat`, rồi thêm chính nó vào danh sách). Thư `BO_QUA`/`HANG_DOI_TAY`: `lifecycle = null`, `repeat = {repeat:false, sameProblem:null}` (thư `HANG_DOI_TAY` vẫn trích trường để gợi ý, ví dụ `sample-070`).

- [ ] **Bước 1: Viết kiểm thử thất bại** `lifecycle.test.ts` (dựng `TableFields` tay): mỗi nhánh của `decideLifecycle` một ca (10 ca); `checkRepeat` – cách 10,9 giờ cùng dòng đầu → `{repeat:true, sameProblem:true}`; cách 7,9 giờ khác dòng đầu → `{true,false}`; cách 25 giờ → `{false,null}`; cùng `referenceNo` → `{false,null}`. Thư giao giống hệt sau khi `last.closedSeen = true` → `CAP_NHAT_GUI_LAI`. `queueReasonOf` – 4 ca.
- [ ] **Bước 2: Viết kiểm thử thất bại** `process-batch.test.ts` (điểm soát 5): lô 2 thư tự dựng cùng INC, thư `Close` có `Date` sớm hơn thư `Assigned` → `['TMS_KHONG_KHOP','TAO_MOI']` theo thứ tự thời gian; lô `Assigned` → `Close` → `Assigned` (giống hệt) → `['TAO_MOI','DONG_TMS','CAP_NHAT_GUI_LAI']`; một thư thiếu header `Date` không ném lỗi và được xử lý sau cùng.
- [ ] **Bước 3:** nối `lifecycle, queue_reason, repeat_24h, repeat_24h_same_problem` vào `CHECKED_FIELDS` (đủ 34 trường) và `toExpected`; thêm kiểm `CHECKED_FIELDS` bằng đúng tập khóa của mỗi phần tử `expected.json` trừ `file, synthetic, coverage, note`.
- [ ] **Bước 4: Chạy** → FAIL. **Bước 5: Viết** `lifecycle.ts`, hoàn thiện `processBatch`, `index.ts`. **Bước 6: Chạy** `corepack pnpm lint && corepack pnpm typecheck && corepack pnpm test` → PASS: **70/70 thư × 34 trường**.
- [ ] **Bước 7: Commit** – "Lõi phân tích thư: vòng đời INC, cờ lặp 24 giờ – khớp 70/70".

**Xong đợt 1.1 khi:** CI xanh trên `dev` với bộ chấm 70/70 × 34 trường.

---

## Giao việc

| Task | Độ khó | Model agy | Phụ thuộc |
|---|---|---|---|
| 1 | vừa | Neon | – |
| 2 | vừa | Neon | 1 |
| 3 | vừa | Neon | 2 |
| 4 | đơn giản | Hydrogen | 3 |
| 5 | vừa | Neon | 3 (song song được với 4; hai task cùng sửa `types.ts`, `process-batch.ts`, bộ chấm nên người gộp sau phải rebase) |
| 6 | phức tạp | Carbon | 4, 5 |

Mỗi issue chép nguyên task tương ứng, kèm lệnh kiểm tra xong `corepack pnpm lint && corepack pnpm typecheck && corepack pnpm test` và prompt giao việc:

> Đọc `AGENTS.md`, rồi làm issue #<số> theo `docs/plans/gd1-loi-phan-tich-thu.md` Task <N> (đọc cả mục Ràng buộc chung và Điểm cần soát). Tạo nhánh `gd1/<số>-<mô-tả>` từ `dev`, viết kiểm thử trước, chạy lệnh kiểm tra xong và dán kết quả. Mở PR vào `dev` theo mẫu, ghi `Closes #<số>`. Chỗ đặc tả/kế hoạch không rõ: dừng và hỏi trong issue. Báo cáo cuối: `ĐẠT` hoặc `CHƯA ĐẠT` + lý do, và `TIẾP THEO`.
