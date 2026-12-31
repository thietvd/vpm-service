# Task 06 – Truy vết yêu cầu → ca kiểm

**Đọc trước:** [phần chung](README.md) (P1–P3, P7); đặc tả mục 5.1, 13.3, Phụ lục B; `scripts/check-test-safety.js`. Đối chiếu mã ở `3c19f5e`.

**Mục đích:** Phụ lục B của đặc tả nối yêu cầu với *nhóm* ca kiểm, người cập nhật tay, máy không kiểm được. Task này tách yêu cầu thành điều kiện, mỗi điều kiện trỏ tới ca có thật, và `pnpm lint` đỏ khi thiếu. Phụ lục B giữ nguyên, không sửa.

| PR | Nội dung | Mức |
|---|---|---|
| **06a** | Công cụ, khai trạng thái đủ 155 yêu cầu, điều kiện và ca của M1 | Chi tiết, dưới đây |
| **06b** | Điều kiện và ca của M2, M3, M4 | Theo đúng cách của 06a; bảng điều kiện viết khi sắp giao |
| **06c** | Phần thư của M5; luật mã lỗi, hàng đợi; bỏ trạng thái `pending` | Như trên |

## Số đo trong kho (28/12/2026)
- Đặc tả có 155 dòng yêu cầu `| FR-…`, không trùng mã.
- 3.569 ca. 3.563 ca có tiêu đề là chuỗi viết ngay tại chỗ, kể cả mẫu có `$name`, `%s`, `${…}`; 6 ca lấy tiêu đề từ biến. 5 tiêu đề lặp trong cùng một tệp.
- Không có `only`, `todo`, `skip` vô điều kiện. Chỉ có `skipIf`, `runIf` theo ba điều kiện: `HAS_POSTGRES`, `TEST_DATABASE_URL`, `win32`.

Vì vậy khớp ca bằng **tệp + tiêu đề viết trong mã** là đủ, không cần chạy bộ kiểm thử để lấy danh sách. Mã ca kiểu `T01-05` lặp giữa các đợt nên không dùng làm khóa.

## Phạm vi 06a

| Tệp | Việc |
|---|---|
| `scripts/test-source.js` (mới) | Chuyển nguyên `tests()`, `tokenize()`, `args()` cùng hằng số đi kèm từ `check-test-safety.js` |
| `scripts/check-test-safety.js` | Nhập lại ba hàm trên. Kết quả và tệp nền **không đổi** |
| `scripts/traceability-rules.js` (mới) | Luật thuần, không đọc tệp |
| `scripts/check-traceability.js` (mới) | Đọc tệp, gọi luật, in lỗi, `--report` |
| `scripts/traceability-rules.test.js` (mới) | Kiểm thử bằng `node:test` |
| `scripts/traceability/*.json` (mới) | `m1` … `m11`, `app`: mỗi nhóm một tệp |
| `package.json` | Thêm vào cuối `lint`: `node --test scripts/traceability-rules.test.js` và `node scripts/check-traceability.js` |

**Không làm:** sửa mã chạy thật; sửa đặc tả; viết ca kiểm mới để lấp chỗ thiếu (ghi `gap`); đổi tên ca đang có, trừ khi tiêu đề lặp trong tệp mà cần trỏ tới; thêm thư viện; đổi `.github/`.

## Hợp đồng riêng

**Dữ liệu** `scripts/traceability/<nhóm>.json`, khóa xếp theo thứ tự trong đặc tả:

```json
{
  "FR-M1-05": {
    "status": "due",
    "conditions": [
      { "id": "FR-M1-05.append-only", "text": "Không sửa, không xóa được nhật ký",
        "tests": [{ "file": "apps/api/test/audit.test.ts", "title": "writes rows on commit, masks …" }] },
      { "id": "FR-M1-05.vi-du", "text": "…", "gap": "#300" }
    ]
  },
  "FR-M6-01": { "status": "later", "phase": "GĐ3" }
}
```

| Trường | Quy tắc |
|---|---|
| `status` | `due` (phần đã làm), `later` (chưa đến giai đoạn). Đã bỏ `pending` và trường `pr` từ 06c-2 |
| `phase` | Chỉ có và bắt buộc khi `later`: `GĐ3` … `GĐ7`, theo Phụ lục B.2, cột "Giai đoạn" |
| `conditions[]` | Có đúng **một** trong `tests` (không rỗng), `gap` (`#<số issue>`), `later` (giai đoạn, khi một phần của yêu cầu đã đến đợt chưa làm) |
| `title` | Giá trị của chuỗi trong mã **sau khi giải thoát** (`\'` thành `'`), giữ nguyên chữ `$name`, `%s`, `${…}` |
| `text` | Tiếng Việt, một câu kiểm được đúng sai |

**Hàm** (`scripts/traceability-rules.js`):

```js
/** @returns {string[]} mã yêu cầu theo thứ tự, giữ cả mã lặp */
export function readRequirements(specText)
/**
 * condition: biểu thức trong skipIf, runIf; có hai lớp thì nối bằng "&&". Chỉ có khi state là 'conditional'.
 * @returns {{ title: string|null, line: number, state: 'run'|'conditional'|'off', condition?: string }[]}
 */
export function readCases(sourceText)
/** Mọi `export const *_CODES`. @returns {{ name: string, codes: string[] }[]} @throws khi có phần tử không phải chuỗi tĩnh */
export function readErrorCodes(sourceText)
/** Đối tượng `export const QUEUES`. @returns {{ key: string, name: string }[]} @throws khi có giá trị không phải chuỗi tĩnh */
export function readQueues(sourceText)
/** Mã lỗi mà tệp kiểm thử nhắc tới trong phần có chạy. @returns {Set<string>} */
export function readTestCodes(sourceText, fileName)
/**
 * @param {{
 *   requirements?: string[] | null,
 *   groups?: Record<string, object>,
 *   casesOf: (file: string) => ReturnType<typeof readCases> | null,
 *   duplicateKeys?: { group: string, id?: string, path?: string }[],
 *   errorCodes?: { name: string, codes: string[] }[],
 *   testCodes?: Set<string>,
 *   queues?: { key: string, name: string }[],
 *   exempt?: { errorCodes: Record<string, string>, queueCases: Record<string, { file: string, title: string }> },
 * }} input
 * @returns {{ rule: string, id: string, message: string }[]} rỗng là đạt
 */
export function checkTraceability(input)
/**
 * met, gap: số điều kiện. later: số điều kiện và số yêu cầu `later`.
 * @returns {{ group: string, met: number, gap: number, later: number }[]}
 */
export function summarize(groups)
```

- `readRequirements`: dòng khớp `^\|\s*(FR-[A-Z0-9]+-\d+[a-z]?)\s*\|`. Mã nhắc giữa câu hay ở Phụ lục B không tính.
- `readCases`: lời gọi `it`, `test` và biến thể `.each`, `.for`, `.skipIf`, `.runIf`, `.concurrent`; bỏ `test.describe`, `test.step`, `test.setTimeout`, các móc. `state` là `off` khi ca **hoặc `describe` bao ngoài** có `skip`, `todo`, `fails`, `fixme`; `conditional` khi có `skipIf`, `runIf` ở ca hoặc `describe` bao ngoài.
- Tệp có `only` thì mọi ca **không** nằm trong nó thành `off`. Ca có `only`, và ca bên trong `describe.only`, vẫn chạy.
- Tiêu đề từ biến có `title: null`, không trỏ tới được.
- `readCases` trả tiêu đề đã bỏ dấu nháy ngoài và giải `\'`, `\"`, `` \` ``, `\\`, `\n`, `\t`, `\uXXXX`. Gặp kiểu thoát khác thì `title: null`.

**Luật**

| `rule` | Đỏ khi |
|---|---|
| `missing`, `unknown`, `duplicate` | Mã ở đặc tả không có trong JSON; JSON có mã lạ; mã có ở hai tệp, lặp trong đặc tả, nằm sai nhóm, hoặc khóa lặp trong JSON (`m*.json`, `scripts/traceability-exempt.json`) |
| `shape` | Trường lạ (gồm `pr`), `status: "pending"`, thiếu hoặc sai kiểu; `due` không có điều kiện; điều kiện không có đúng một trong ba trường; mã điều kiện không bắt đầu bằng mã yêu cầu, hoặc lặp; tệp miễn `scripts/traceability-exempt.json` sai JSON hoặc sai cấu trúc |
| `test-missing` | Không có tệp, hoặc không ca nào có tiêu đề đó |
| `test-ambiguous` | Từ hai ca trở lên cùng tiêu đề trong tệp |
| `test-off` | Ca ở trạng thái `off` |
| `test-condition` | Ca `conditional` theo điều kiện ngoài `HAS_POSTGRES`, `process.env['TEST_DATABASE_URL']`, `process.platform === 'win32'` (kể cả dạng phủ định) |
| `error-code` | Mã trong `*_CODES` (`packages/shared/src/api.ts`) không có trong `testCodes` (`apps/api/test/**/*.ts`) và không có trong `exempt.errorCodes` |
| `queue` | Hàng đợi trong `QUEUES` (`apps/api/src/jobs/job-queue.ts`) không có dòng trong `exempt.queueCases`, hoặc dòng đó trỏ tới tệp/ca không có, trùng tiêu đề, đang tắt, hay `conditional` ngoài danh sách cho phép |
| `exempt-stale` | Mã miễn đã có trong `testCodes`, mã không còn trong `errorCodes`, hàng đợi không còn trong `queues`, hoặc lý do trống / thiếu `#<số issue dương>` |
| `input` | Không đọc được nguồn (`spec`, `dir`, `error-codes`, `api-tests`, `queues`, `exempt`), hàm đọc ném lỗi, hoặc đọc ra 0 mảng, mảng 0 mã, 0 tệp kiểm thử, 0 hàng đợi |

- `condition` là các token nối liền, không khoảng trắng. Luật cuối tách theo `&&`, `||`, ở từng vế bóc `!` đứng đầu và ngoặc bao ngoài cho tới khi hết; mỗi vế phải là một trong: `HAS_POSTGRES`, `process.env['TEST_DATABASE_URL']`, `process.platform==='win32'`, `process.platform!=='win32'`.
- Khóa của `groups` là tên tệp không đuôi. Thứ tự in và thứ tự `summarize`: `m1`, `m2` … `m11`, `app`.
- `id` trong lỗi: mã điều kiện khi lỗi nằm ở một điều kiện hay ca của nó, còn lại là mã yêu cầu.
- In mỗi lỗi một dòng `<mã> <luật> <câu chỉ cách sửa>`, thoát 1. `test-missing` nêu tiêu đề gần giống nhất trong tệp để người đổi tên ca sửa nhanh.
- `--report` in bảng theo nhóm và danh sách `gap`, luôn thoát 0.
- Khóa JSON lặp trong một tệp bị `JSON.parse` nuốt mất: đọc thêm bằng biểu thức chính quy trên văn bản để bắt.

## Cách điền M1
1. Bảng dưới là **đáp án viết từ đặc tả** (P1), trưởng nhóm đã chốt. Không bớt, không gộp điều kiện. Thấy thiếu hoặc sai thì hỏi trong PR.
2. Cột "Ca ứng viên" chỉ tìm theo tên tệp và tiêu đề, **chưa đọc thân ca**. Đọc thân từng ca: có khẳng định đúng câu điều kiện không, sửa mã sai theo câu đó thì ca có đỏ không. Không đúng thì tìm ca khác trong kho.
3. Không có ca nào thì để `gap`. Gom các `gap` vào mô tả PR; trưởng nhóm mở issue và đưa số trước khi gộp.
4. Một điều kiện cần cả API lẫn màn hình thì trỏ tới cả hai ca.

Tên ngắn của tệp: `auth`, `users`, `teams`… là `apps/api/test/m1/<tên>.e2e.test.ts`; `e2e:<tên>` là `apps/web/e2e/real/<tên>.spec.ts`; tên khác ghi đủ.

| Điều kiện | Nội dung | Ca ứng viên |
|---|---|---|
| **FR-M1-01** `.login` | Đúng tài khoản, mật khẩu thì vào được, có phiên | `auth` "logs in with valid credentials…" |
| `.unique-account` | Tên đăng nhập không trùng | `e2e:users` "08-8, 08-20a, 08-5…"; ca API: tìm |
| `.hash` | Mật khẩu lưu dạng băm có muối, không lưu chữ thường | `m1/password.test.ts` "hashes with Argon2id…" |
| `.lock` | Sai đủ số lần cấu hình thì khóa tạm, hết hạn khóa thì vào lại được | `auth` "resets failed_login_count…" |
| `.one-error` | Sai mật khẩu, không có tài khoản, đang khóa tạm: cùng một phản hồi, không lộ thời điểm mở khóa | `auth` "rejects unknown username…" và "resets failed_login_count…"; `e2e:auth` "shows identical…" |
| `.expiry` | Phiên hết hạn khi không dùng và khi quá thời hạn tuyệt đối | `auth` "throttles last_seen_at…" |
| **FR-M1-02** `.create` | Tạo người dùng, nhận mật khẩu tạm | `users` "creates user with temp_password…" |
| `.edit` | Sửa một trường giữ nguyên các liên kết khác | `e2e:users` "08-8, 08-20a, 08-5…" |
| `.lock` | Khóa thì phiên cũ mất ngay, không đăng nhập được; mở khóa thì vào lại được | `e2e:users` "08-17…"; `auth` "rejects active session…" |
| `.roles` | Gán vai trò; người gán không cấp được quyền mình không có | `users` "enforces A1…" |
| `.stations` | Gán trạm; trạm ngoài phạm vi người gán bị từ chối | `users` "enforces A1…" |
| `.inherit` | Gán trạm cha thì có quyền ở mọi trạm con (D37) | `m1/scope.test.ts` "inherits all descendants…" |
| `.team` | Gán, bỏ nhóm KTV cho thành viên | `teams` "enforces team_id, member scope…" |
| `.last-admin` | Không khóa, gỡ quyền được `ADMIN` cuối | `users` "blocks removing ADMIN role…" |
| `.permission` | Người không có quyền quản lý người dùng bị từ chối | `contracts/route-policy.test.ts`; `e2e:users` "08-2a, 08-4a, 08-16…" |
| `.audit` | Tạo, sửa, đổi vai trò đều có nhật ký | tìm; `e2e:phan-quyen-gd1` "P12…" |
| `.admin-all-stations` | Tài khoản `ADMIN` phải có tất cả trạm, thiếu thì từ chối (D45) | `users` "requires all_stations=true for every user holding ADMIN…" |
| `.customer-signer` | `CUSTOMER_SIGNER` bắt buộc có khách hàng, chi nhánh phải của khách hàng đó, không có trạm hay nhóm, không gộp vai trò nội bộ | `users` "enforces all CUSTOMER_SIGNER business rules…" |
| `.web-only` | Tạo, sửa người dùng và cấp lại mật khẩu bị từ chối từ phiên `APP`, dữ liệu không đổi | `web-session-boundary` "rejects POST /users…", "rejects PUT /users/:id…", "rejects POST /users/:id/reset-password…" |
| **FR-M1-03** `.profile` | Tự sửa hồ sơ, không sửa được trường quản trị | `me` "updates personal profile…"; `e2e:auth` "updates profile and locale…" |
| `.password` | Đổi mật khẩu phải đúng mật khẩu cũ và theo chính sách | `auth` "changes password, validates…" |
| `.password-sessions` | Đổi xong thì các phiên khác bị thu hồi, phiên hiện tại giữ | `auth` "changes password, validates…" |
| **FR-M1-04** `.tree` | Tạo trạm gốc, trạm con, sửa đủ tỉnh, thành phố, loại, trạng thái | `e2e:teams` "07A-1 (ADMIN)…"; `stations` "creates station hierarchy…" |
| `.cycle` | Không tạo được vòng cha–con, kể cả khi hai người sửa cùng lúc | `stations` "creates station hierarchy…" và "prevents concurrent parent_id…" |
| `.scope` | Người phụ trách một trạm chỉ thấy và sửa được trong cây của mình | `stations` "enforces station scope…"; `e2e:teams` "07A-1, 07A-3…" |
| `.inherit-list` | Danh sách thiết bị của người gán trạm cha gồm máy ở trạm con | tìm trong `m3/equipment-scope.e2e.test.ts` |
| `.web-only` | Tạo, sửa trạm bị từ chối từ phiên `APP` (mục 3.3) | `app-session-admin-boundary` "rejects POST/PUT /stations…" |
| **FR-M1-05** `.content` | Mỗi dòng có người, thời điểm, trường, giá trị cũ, giá trị mới | `audit` "returns station audit diffs…" |
| `.source` | Ghi đúng web hay app theo phiên, không theo header tự khai | `auth` "persists user_session.client_type…"; `test/audit.test.ts` "actorFrom and callerFrom use req.authSession…" |
| `.append-only` | Không sửa, không xóa được nhật ký | `test/audit.test.ts` "writes rows on commit…" |
| `.atomic` | Lệnh ghi bị hoàn tác thì nhật ký cũng không còn | `test/audit.test.ts` "rolls back audit_log rows…" |
| `.entities` | Mọi loại bản ghi của GĐ1 có nhật ký khi tạo và sửa: người dùng, vai trò, trạm, nhóm, danh mục, cấu hình, khách hàng, chi nhánh, liên hệ, thiết bị, mức SLA, lịch, ngày lễ. Nhật ký thư và mẫu thư (GĐ2) thuộc 06c | tìm từng loại; thiếu loại nào thì tách thành điều kiện riêng có `gap` |
| `.secret` | Mật khẩu, BIOS, giá, liên hệ được che với người không có quyền | `audit` "masks sensitive equipment fields…" |
| `.scope` | Người theo trạm chỉ thấy nhật ký thiết bị trong phạm vi | `audit` "filters equipment, equipment_module…"; `e2e:audit` "enforces station scope…" |
| `.auth-rows` | Không có `audit.view_auth` thì không thấy dòng `auth` và ba trường khóa của `user`, kể cả trong số đếm | `audit` "requires audit.view_auth to view entity=auth…" |
| `.price-export` | Xuất tệp có cột giá thì có nhật ký, không ghi giá; không ghi được thì không trả tệp | tìm trong `apps/api/test/m3/` (`equipment_export`) |
| **FR-M1-06** `.add` | Thêm mã vào nhóm mở; nhóm đóng thì từ chối | `catalog` "adds WIN_11…" và "rejects adding new codes…" |
| `.edit-label` | Sửa nhãn, có nhật ký | `catalog` "updates label_vi…" |
| `.deactivate` | Ngừng dùng: không chọn mới được, bản ghi cũ còn nguyên | `catalog` "updates label_vi…"; `e2e:settings` "09-3 & 09-4…" |
| `.model-line` | Mã model gắn được dòng máy đang dùng, không gắn được mã sai hoặc đã ngừng (D46) | `catalog` "validates parent_code…" |
| `.no-delete` | Lưu danh mục mà thiếu một mã thì mã đó vẫn còn; không có API xóa | `catalog` "adds WIN_11…" ("preserves unmentioned codes"); `contracts/route-policy.test.ts` |
| `.permission` | Không có quyền thì không sửa được | `catalog` "returns 404 for unknown catalog groups and 403…" |
| **FR-M1-07** `.parity` | Hai tệp ngôn ngữ đủ cùng khóa, cùng chỗ thay | `apps/web/src/i18n/resources.test.ts` "matches key tree… for every namespace" |
| `.switch` | Đổi ngôn ngữ thì màn hình đổi theo và còn sau khi tải lại | `e2e:auth` "updates profile and locale…" |
| `.catalog-label` | Nhãn danh mục hiện theo ngôn ngữ | `apps/web/src/pages/equipment/equipment-filters.test.ts` "12-F7: catalogLabel chọn nhãn theo ngôn ngữ…" |
| `.errors` | Mọi mã lỗi có câu ở hai ngôn ngữ | `apps/web/src/i18n/api-error.test.ts` "translates every shared…" |
| `.no-hardcode` | Không có chữ giao diện viết cứng trong mã web | tìm; dự kiến `gap` |
| **FR-M1-08** `.save` | Lưu cột và bộ lọc, tải lại còn nguyên | `me` "saves and retrieves…"; `e2e:users` "08-3, 08-13a…" |
| `.per-user-screen` | Riêng từng người, từng màn | `apps/web/src/queries/preferences.test.tsx` "isolates preferences…" |
| `.every-list` | Mọi màn danh sách của GĐ1 có nút lưu tùy chọn: người dùng, vai trò, nhóm, nhật ký, danh mục, khách hàng, thiết bị | tìm từng màn, như `.entities` |
| **FR-M1-09** `.template` | Tải mẫu đúng cột cho từng loại | `e2e:excel` "14-E1 [Hồi quy]…" |
| `.row-errors` | Lỗi báo đúng số dòng, đúng cột | `e2e:excel` "14-E3…"; `test/excel/excel-import.test.ts` "preserves real Excel row numbers…" |
| `.valid-only` | Chọn nhập dòng hợp lệ: dòng đúng vào, dòng sai được liệt kê | `e2e:excel` "14-E3…"; tìm ca API |
| `.all-or-nothing` | Chọn dừng khi có lỗi: có dòng sai thì không ghi gì | tìm trong `m3/import-equipment.e2e.test.ts` |
| `.default` | Màn hình chọn sẵn cách "không nhập gì", đổi được | `apps/web/src/pages/excel/ExcelImportPage.test.tsx` "14-N14…" |
| `.export` | Xuất đúng dữ liệu đang lọc trong phạm vi | `e2e:excel-export` "14-E7…" |
| **FR-M1-10** `.read` | Đọc được mọi khóa kèm mặc định; sai giới hạn thì từ chối | `settings` "returns all 8…" và "rejects out-of-range…" |
| `.effect` | Đổi giá trị thì hệ thống dùng ngay giá trị mới, không cần khởi động lại | `settings` "updates auth.max_failed_logins…" |
| `.permission-audit` | Chỉ người có quyền sửa được, có nhật ký | `e2e:settings` "09-1: independent permissions…" và "09-11…" |
| `.timezone` | Múi giờ +07:00 áp dụng khi hiển thị và lọc | `audit` "enforces default 30-day window…" |
| `.retention` | Thời hạn lưu thư gốc được dùng khi xóa thư | tìm trong `apps/api/test/m5/` (việc `email.retention`) |
| `.idle-change` | Đổi hạn nhàn rỗi thì phiên đã quá hạn theo giá trị cũ bị thu hồi, không sống lại | `app-session-admin-boundary` "revokes idle-expired and grace-window sessions…" |
| `.web-only` | Sửa cấu hình bị từ chối từ phiên `APP` | `app-session-admin-boundary` "rejects PUT /settings…" |
| `.queue-alert` | Hai ngưỡng cảnh báo hàng đợi thư cấu hình được và được dùng | `gap` cho tới khi gộp Task 03 đợt 2.3 |
| `.bam-don` | Ngưỡng bấm dồn được dùng | `later: GĐ3` |
| `.offline` | Trần trễ lệnh offline được dùng | `later: GĐ3` |
| `.channels` | Kênh thông báo cấu hình được | `later: GĐ5` (FR-M7-01) |
| **FR-M1-11** `.create-edit` | Tạo, sửa tên, trưởng nhóm, trạng thái, thành viên | `e2e:teams` "07B-1, 07B-2…" |
| `.coord-scope` | `COORD` chỉ sửa được nhóm trong phạm vi trạm mình | `teams` "blocks cross-scope team stealing…"; `e2e:teams` "07B-4…" |
| `.lead-rule` | Trưởng nhóm phải có vai trò `TEAM_LEAD` và phụ trách trạm của nhóm (D38) | `teams` "enforces D37 lead station inheritance…" |
| `.lead-many` | Một người làm trưởng nhiều nhóm được | tìm |
| `.member-rule` | Thành viên trong phạm vi trạm, chỉ thuộc một nhóm đang hoạt động | `teams` "enforces member scope…" |
| `.no-team` | Trạm chưa chia nhóm vẫn vận hành bình thường | `later: GĐ3` (điều phối ticket) |
| `.app-allowed` | Quản lý nhóm nhận cả phiên `APP` (mục 3.3, có chủ đích) | tìm |
| **FR-M1-12** `.create` | Tạo vai trò mới từ danh mục quyền, quyền lạ bị từ chối | `roles` "creates custom role…" và "rejects unknown permissions…" |
| `.live` | Đổi bộ quyền có hiệu lực ngay ở lần gọi sau | `roles` "enforces @RequirePermission…" |
| `.limit` | Không phải `ADMIN` thì không cấp được quyền mình không có, không sửa vai trò của mình | `roles` "prevents non-ADMIN…" |
| `.protected` | `ADMIN` không sửa được; `CUSTOMER_SIGNER` chỉ đổi tên | `roles` "rejects unknown permissions…" và "locks CUSTOMER_SIGNER…" |
| `.team-lead-seed` | Bộ quyền ban đầu của `TEAM_LEAD` có đủ quyền thao tác ticket cá nhân của `ENG` | `roles` "lists seeded roles…" |
| `.audit` | Tạo, sửa bộ quyền có nhật ký | `roles` "creates custom role…"; `e2e:roles` "08-18, 08-20b…" |
| `.web-only` | Tạo, sửa vai trò bị từ chối từ phiên `APP` | `web-session-boundary` "rejects POST /roles…", "rejects PUT /roles/:id…" |
| **FR-M1-13** `.reset` | Cấp mật khẩu tạm, phiên cũ bị thu hồi | `users` "revokes sessions on reset-password…" |
| `.must-change` | Lần đăng nhập sau buộc đổi, chưa đổi thì không làm được việc khác | `auth` "enforces must_change_password=true…"; `e2e:auth` "enforces forced password change…" |
| `.audit` | Có nhật ký, không chứa mật khẩu | `e2e:users` "08-14, 08-15…" |
| `.no-self` | Không tự cấp lại mật khẩu cho chính mình | `web-session-boundary` "blocks self reset-password…" |
| `.hint` | Màn đăng nhập hướng dẫn liên hệ quản trị viên | tìm; dự kiến `gap` |

**Trạng thái nhóm khác (đã hoàn tất từ 06b, 06c; bỏ `pending` ở 06c-2)**
- Đã chuyển sang `due` ở 06b: `FR-M2-01`…`05`, `07`…`08` (7; ngoại lệ `FR-M2-06` giữ `later` GĐ3), `FR-M3-01`…`08` (8; ngoại lệ `FR-M3-09` giữ `later` GĐ4), `FR-M4-*` (5).
- Đã chuyển sang `due` ở 06c-1: các yêu cầu của mục 5.5.2 (`FR-M5-01`…`12`, 12).
- `later`, tổng 110 yêu cầu, theo Phụ lục B.2, mục 2.4 và hai ngoại lệ đã chốt ở 06b:

| Giai đoạn | Yêu cầu |
|---|---|
| GĐ3 | `FR-M2-06`, `FR-M5-20` trở đi trừ `43` (55), `FR-M6-01`…`04`, `FR-M7-02`…`06`, `FR-APP-*` (11) |
| GĐ4 | `FR-M3-09`, `FR-M3-10`, `FR-M6-05`, `FR-M9-*` trừ `04` (7) |
| GĐ5 | `FR-M5-43` (D21), `FR-M7-01`, `FR-M8-*` (3) |
| GĐ6 | `FR-M10-*` (15) |
| GĐ7 | `FR-M9-04`, `FR-M11-*` (3) |

  `FR-M7-02` có hai phần: thông báo trong ứng dụng ở GĐ3, email nội bộ và chọn kênh ở GĐ5; tới GĐ3 thì tách thành hai điều kiện. `FR-M7-03` (không gửi lặp, ghi nhật ký gửi) không có giai đoạn riêng ở B.2; xếp GĐ3 vì thư báo ngân hàng ở GĐ3 đã cần. Tổng: `13 + 7 + 8 + 5 + 12 = 45` `due`, cộng `110` `later` = 155 (0 `pending`).

## Tiêu chí đạt 06a

| ID | Ca | Khẳng định | Làm sai gì để đỏ |
|---|---|---|---|
| T06-01 | `readRequirements` trên đoạn mẫu có mã giữa câu, ở bảng Phụ lục, mã đuôi chữ, mã lặp | Đúng danh sách, đúng thứ tự | Khớp mã ở bất kỳ đâu trong dòng |
| T06-02 | Mỗi luật ở bảng "Luật" một ca đỏ và một ca xanh sát cạnh | Đúng tập `rule` và `id`, không thừa | Bỏ từng luật |
| T06-03 | `readCases`: tiêu đề nháy đơn, nháy kép, mẫu; `it.each([...])('…')`, `it.each<T>(…)`, `` it.each`…` ``; xuống dòng giữa các đối số; tiêu đề có `'` thoát | Đúng tiêu đề, dòng | Khớp bằng biểu thức chính quy một dòng |
| T06-04 | `skip`, `todo`, `fails`, `fixme` ở ca và ở `describe` bao ngoài hai lớp; `only` ở ca khác cùng tệp; `describe.only` | `off`; ca bên trong `describe.only` là `run` | Chỉ xét ở chính ca |
| T06-05 | Tên ca nằm trong chú thích hoặc trong chuỗi khác | Không tính là ca | Tìm chuỗi thô |
| T06-06 | Trên kho thật: đổi một chữ trong tiêu đề đang trỏ; xóa một mã khỏi JSON; thêm một dòng `FR-M1-99` vào bản sao đặc tả | `pnpm lint` đỏ, nêu đúng mã | – |
| T06-07 | `[Hồi quy]` `check-test-safety` sau khi tách tệp | Cùng số "mới", "trong nền", tệp nền không đổi | – |
| T06-08 | Thời gian `check-traceability` | Dưới 3 giây trên máy phát triển; ghi số đo | – |

**Bẫy**
- `check-test-safety.js` chạy ngay khi được nhập. Nhập thẳng từ nó sẽ chạy cả bộ kiểm; phải tách tệp trước.
- `tests()` chỉ nhận `.test.ts(x)` và tệp trong `e2e/`: `scripts/traceability-rules.test.js` không bị quét, đúng ý.
- Bộ tách token bỏ chú thích và giữ chuỗi thành một phần tử, nhưng giữ cả dấu nháy. Vị trí `describe` bao ngoài tính từ cặp ngoặc trong `ends`.
- `ends` của `tokenize()` không ghép cặp `<…>`: `readCases` tự bỏ qua `<T>` ở `it.each<T>(…)`, và nhận token mẫu ngay sau `.each`.
- Đường dẫn trong JSON dùng `/`; trên Windows không so bằng `path.join`.
- Ca `HAS_POSTGRES` bị bỏ qua khi chạy ở máy, nhưng chạy ở job `api-postgres`: tính là có.
- Bộ e2e bản mẫu (`apps/web/e2e/*.spec.ts`, ngoài `real/`) chạy trên dữ liệu giả: không dùng làm ca chứng minh cho điều kiện cần máy chủ.
- Task 01–05, 09, 10 có thể đổi tiêu đề ca: gộp `dev` rồi chạy lại trước khi mở PR.

## Bằng chứng trong PR
Dòng `FAIL` thật của T06-01 đến T06-05; đầu ra lệnh của T06-06, T06-07; đầu ra `--report`; danh sách `gap` kèm lý do; bảng những ca ứng viên bị thay vì thân ca không khẳng định đúng.

## 06b và 06c (khung)
- **06b:** bảng điều kiện của M2, M3, M4 viết từ đặc tả 5.2–5.4 và các quyết định liên quan (D45, D46, D50, D52–D54), sau khi 06a gộp để theo cách tách đã được soát.
- **06c:** bảng điều kiện của mục 5.5.2, cộng hai luật và bỏ `pending`:

| Luật | Đỏ khi |
|---|---|
| `error-code` | Mã trong các mảng `*_CODES` ở `packages/shared/src/api.ts` không xuất hiện dạng chuỗi trong ca nào ở `apps/api/test/`, trừ danh sách miễn có lý do. Đo ở 06c: cả 61 mã đang có |
| `queue` | Hàng đợi trong `QUEUES` (`apps/api/src/jobs/job-queue.ts`) không có ca chạy với pg-boss thật |

- `gap` chỉ được phép tới trước GĐ3: PR cuối của đợt bật luật cấm `gap`.
