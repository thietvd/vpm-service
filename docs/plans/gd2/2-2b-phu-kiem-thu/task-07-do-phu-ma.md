# Task 07 – Đo độ phủ mã, kiểm theo tính chất

**Đọc trước:** [phần chung](README.md); `AGENTS.md` mục 3 (thư viện), mục 5 (dữ liệu tự dựng). Đối chiếu mã ở `6705558`. Issue #393.

**Mục đích:** biết nhánh nào chưa ca nào chạy qua, và để máy tự dựng dữ liệu thử ba hàm thuần quan trọng nhất. Chỉ báo cáo số đo, **chưa đặt ngưỡng chặn**.

## Hai PR

| PR | Phạm vi | Mức | Cần chủ dự án duyệt |
|---|---|---|---|
| **07-1** Các gói thuần | `packages/*`, `package.json`, `pnpm-lock.yaml` | Vừa | Không |
| **07-2** Máy chủ và giao diện | `apps/api`, `apps/web`, `.github/workflows/ci.yml` | Vừa | **Có**, vì sửa `ci.yml` |

07-1 đã gộp (#400). Phần `ci.yml` của 07-2 chủ dự án đã đồng ý 31/12/2026.

## Thư viện

| Gói | Bản | Giấy phép | Dung lượng | Vì sao |
|---|---|---|---|---|
| `@vitest/coverage-v8` | `5.1.2`, ghim đúng bản Vitest của kho | MIT | 30 KB, thêm 8 gói nhỏ kéo theo | Bộ đo chính thức của Vitest, dùng bộ đếm có sẵn của V8, không sửa mã nguồn khi đo |
| `fast-check` | `5.0.1` | MIT | 475 KB, kéo theo một gói `pure-rand` | Tự dựng dữ liệu và rút gọn ca hỏng về ca nhỏ nhất. Tự viết phần rút gọn là làm lại cả thư viện |

Cả hai chỉ là `devDependencies` ở gốc kho: không vào ảnh Docker, không vào phần tải về điện thoại, không thêm kết nối hay tiến trình. Lỗ hổng do job `quet-bao-mat` kiểm. **Chưa đo:** thời gian CI tăng thêm; người làm đo và ghi vào PR.

Không dùng `@fast-check/vitest`: chỉ thêm cú pháp, `fc.assert` trong `it` là đủ.

## 07-1: các gói thuần

### Phạm vi

| Tệp | Việc |
|---|---|
| `package.json`, `pnpm-lock.yaml` | Thêm hai gói trên vào `devDependencies` gốc, ghi đúng bản không có `^`; `vitest` cũng ghim về đúng bản đang có trong tệp khóa, vì bộ đo phải trùng bản |
| `packages/{shared,api-client,email-parser,sla-engine,ticket-rules}/package.json` | Script `test`, xem dưới |
| `packages/sla-engine/test/working-time.property.test.ts` (mới) | Bảng P1 |
| `packages/email-parser/test/incident.property.test.ts` (mới) | Bảng P2 |
| `packages/ticket-rules/test/transitions.property.test.ts` (mới) | Bảng P3 |

**Không làm:** sửa mã trong `packages/*/src`; đặt ngưỡng; đo `apps/*`; sửa `.github/`. Kiểm theo tính chất tìm ra lỗi thật ở mã thì **dừng và báo**, kèm ca nhỏ nhất.

Không cần sửa `ci.yml`: job `check-test (con-lai)` đã chạy script `test` của mọi gói, nên bảng số đo tự có trong nhật ký.

Script `test` của cả năm gói:
```json
"test": "vitest run --coverage --coverage.include=\"src/**/*.ts\" --coverage.reporter=text"
```
- Truyền bằng cờ nên **không tạo tệp cấu hình mới**: tệp `.ts` ở gốc kho hoặc ngoài `include` của `tsconfig.json` làm `eslint` (`projectService`) đỏ.
- `coverage.include` để đo cả tệp chưa ca nào nhập tới; mặc định Vitest chỉ tính tệp đã được nhập. Bộ đo mặc định là `v8`.
- Viết từng ca thì chạy `pnpm exec vitest run <tệp>`, không đo, cho nhanh.
- Vitest tự rút gọn bảng khi nhận ra đang chạy trong agent: đặt biến môi trường `VITEST_NO_AGENT=1` lúc lấy số đo dán vào PR.

### Quy tắc chung cho kiểm theo tính chất
- Bản 5 không có export mặc định: `import * as fc from 'fast-check'`.
- **Bản 5: `fc.assert` và `fc.sample` trả `Promise`, bắt buộc `await`.** Thiếu `await` thì ca luôn xanh dù tính chất sai. Ca là hàm `async`.
- `await fc.assert(fc.property(…), { seed: 20270101, numRuns: 500 })`. **Ghim `seed`** để CI không lúc đỏ lúc xanh. Mỗi tệp dưới 5 giây.
- Hàm tính kết quả đối chiếu viết trong ca, theo cách khác với mã đang kiểm, không nhập hằng số hay hàm phụ của mã đó.
- Bộ sinh phải ra được các biên. Mỗi tệp có một ca đếm: với **từng bộ sinh**, `await fc.sample(boSinh, { seed: 20270101, numRuns: 500 })` rồi đếm; mỗi loại ở cột "Phải sinh ra" có ít nhất 5 lần. Không có ca này thì tính chất có thể xanh vì toàn dữ liệu dễ.
- Dữ liệu tự dựng: khóa, mã dạng `K1`, `INC1`; không dùng thư mẫu.

### P1. `workingMillisBetween(cal, from, to)` (đặc tả M4, `sla-engine`)

Mọi mốc là số mili giây, ngày là chỉ số `d` tính từ `T0 = 2027-01-10T00:00:00+07:00`; không dùng `fc.date()` (sinh cả ngày hỏng và năm ngoài bốn chữ số). Ngày lễ và biên ngày đều theo `+07:00`.
```ts
const HOURS = fc.tuple(fc.integer({ min: 0, max: 1439 }), fc.integer({ min: 0, max: 1439 }))
  .filter(([open, close]) => open < close)
  .map(([open, close]) => [hhmm(open), hhmm(close)] as const); // hhmm(phút) → 'HH:mm'
const CALENDAR = fc.record({
  weekday: HOURS,
  saturday: fc.option(HOURS), // fc.option: có hoặc null
  sunday: fc.option(HOURS),
  holidays: fc.uniqueArray(fc.integer({ min: 0, max: 22 }).map(dateOf), { maxLength: 5 }), // dateOf(d) → 'YYYY-MM-DD'
});
```
Một mốc trong 21 ngày: một nửa số lần là mili giây bất kỳ, một nửa là đúng giờ mở hoặc đúng giờ đóng của ngày `d` (ngày không có khung giờ thì lấy `00:00`). `gio(cal, d)` là khung giờ của ngày `d`, `null` khi là ngày lễ hoặc cuối tuần nghỉ.

| ID | Tính chất | Phải sinh ra |
|---|---|---|
| T07-01 | Cộng theo đoạn: với `a ≤ b ≤ c`, `f(a,c) = f(a,b) + f(b,c)` | `b` trong giờ làm, ngoài giờ, đúng lúc mở, đúng lúc đóng |
| T07-02 | `a < b`: `0 ≤ f(a,b) ≤ b − a`. `b ≤ a`: `f(a,b) = 0` | `a < b`, `b < a`, `b = a` (một phần mười số lần đặt `b = a`) |
| T07-03 | Với ngày `d`: `gio(d)` là `null` thì cả ngày `[00:00+07:00, 00:00+07:00 hôm sau)` bằng 0. `gio(d)` và `gio(d+1)` đều có: từ giờ đóng của `d` tới giờ mở của **chính ngày** `d+1` bằng 0; lùi đầu một phút hoặc kéo cuối thêm một phút thì bằng đúng 60.000 | Hai ngày liền đều có giờ; ngày lễ; cuối tuần nghỉ |
| T07-04 | Bằng phép đếm từng phút: `a`, `b` tròn phút, tối đa 3 ngày; cộng 60.000 cho mỗi phút mà giờ `+07:00` nằm trong `[mở, đóng)` và ngày không nghỉ | Khoảng qua nửa đêm; qua ngày lễ; qua thứ Bảy, Chủ nhật |
| T07-05 | Thêm ngày lễ `d` thì kết quả giảm **đúng bằng** `f(cal, phần của ngày d trong [a, b))`; ngoài khoảng, hoặc `d` vốn đã nghỉ, thì không đổi | `d` ngoài khoảng; `d` làm kết quả giảm thật |

### P2. `replayIncident(mails)` (đặc tả FR-M5-07, `email-parser`)

Bộ sinh 1–8 thư, đủ trường của `IncidentMail`: `key` **không trùng**, lấy từ `['K1','k1','K2','k2','K3','k3','K4','k4']` bằng `fc.shuffledSubarray` để không tăng sẵn theo thứ tự mảng và có cả hoa lẫn thường; `receivedAt` từ `1..3`; `headerDate` từ `1..3` hoặc `null`; đủ năm `step`; `problemKey`, `towerKey` mỗi loại hai giá trị; `isReviewFault`, `missingFields`, `blocked` là `fc.boolean()`.

"Thứ tự chuẩn" dưới đây là theo `receivedAt`, trùng thì theo `key` so bằng `<` (mã ký tự, không `localeCompare`); ca tự viết phép sắp này.

| ID | Tính chất | Phải sinh ra |
|---|---|---|
| T07-11 | Xáo thứ tự mảng đầu vào thì kết quả y hệt, so trọn mảng `IncidentStep` | Hai thư đứng đầu cùng `receivedAt` mà thư đứng trước trong mảng có `key` lớn hơn |
| T07-12 | Mỗi thư cho đúng một bước: dãy `key` của kết quả bằng dãy `key` theo thứ tự chuẩn | Như trên; chuỗi 1 thư; 8 thư |
| T07-13 | `headKey` của **mọi** bước là `key` của thư giao đầu tiên theo thứ tự chuẩn, kể cả thư bước đến trước thư giao (D57); không có thư giao thì `null` | Hai thư giao đầu tiên cùng `receivedAt`, ngược `key`; không có thư giao; thư bước đứng trước thư giao |
| T07-14 | Đầu vào không bị sửa: đóng băng mảng và từng thư rồi gọi, không ném lỗi, nội dung không đổi | — |

### P3. `canTransition`, `allowedTransitions` (đặc tả 5.5.1, `ticket-rules`)

Mọi cặp trạng thái thì duyệt **đủ bằng vòng lặp**, không sinh ngẫu nhiên; `fast-check` chỉ dựng phần còn lại của ticket và người thao tác.

- Mọi ID (`user_id`, `engineer_id`, `station_id`, `customer_id`, `branch_id`, `submission_no`, `led_team_engineer_ids`) lấy từ `1..2`, nơi nào cho phép thì có cả `null`. Lấy số bất kỳ thì gần như không bao giờ trùng, nhánh KTV và người ký không chạy lần nào.
- `signs`: một nửa là 0–5 chữ ký bất kỳ (`stage`, `signer_type`, `submission_no`, `invalidated_at` có hoặc `null`), một nửa là đủ ba chữ ký còn hiệu lực, `submission_no` bằng của ticket. `missing_fields`: rỗng hai phần ba số lần.
- `roles`: một nửa là đúng một vai của `ROLE_CODES`, một nửa là từ hai vai trở lên. `station_ids`, `branch_ids`: `'ALL'`, `[1]`, `[1, 2]`.
- `opts`: `undefined`, hoặc có/không `assignee`, `note` (`''`, `' '`, `'x'`).

| ID | Tính chất | Phải sinh ra |
|---|---|---|
| T07-21 | Mọi cặp (trạng thái hiện tại, trạng thái đích): kết quả đúng bằng `{ ok: true }` hoặc `{ ok: false, reason }` với `reason` thuộc bảy mã viết cứng, không ném lỗi | Từng mã trong bảy mã; `ok` của điều phối (`ADMIN`/`COORD`), của `ENG`, `TEAM_LEAD`, `CUSTOMER_SIGNER` khi chỉ có một vai; `ok` ở SOLVED → APPROVAL và ở đích SUCCESS; người nhiều vai |
| T07-22 | Người không có vai nào hoặc chỉ có vai lạ (`[]`, `['LA']`, `['LA','admin']`): không chuyển được gì, `allowedTransitions` rỗng | Vai lạ; danh sách vai trống |
| T07-23 | Người thao tác chỉ có vai nội bộ (tập con khác rỗng của `ADMIN`, `COORD`, `TEAM_LEAD`, `ENG`; `station_ids` là `[]`, `[1]` hoặc `[2]`). Ngoài trạm: mọi đích trả `OUT_OF_SCOPE`, `allowedTransitions` rỗng. Trong trạm **và không có `TEAM_LEAD`**: không đích nào trả `OUT_OF_SCOPE` (`TEAM_LEAD` còn bị giới hạn theo nhóm nên không khẳng định) | Ngoài trạm; trong trạm không có `TEAM_LEAD` |
| T07-24 | Hai chiều. `canTransition(t, a, to, opts).ok` với `opts` bất kỳ thì `to` có trong `allowedTransitions(t, a)`. Và `to` có trong danh sách **khi và chỉ khi** `canTransition` với đầu vào hợp lệ nhất là `ok`: `ASSIGN` dùng `assignee: { user_id: a.user_id, in_ticket_station: true, is_engineer: true }`, `DISCARD` dùng `note: 'x'`, đích khác không truyền `opts` | Như T07-21 |

**Đã chạy nháp** với mã ở `9bc953b` (`packages/*/src` trùng `dev`), 31/12/2026, `fast-check` 5.0.1, Node 24, đúng bộ sinh trên, có `await`: 13 tính chất (T07-01…05, 11…14, 21…24) đều đạt, P1 1,4 giây, P2 dưới 0,1 giây, P3 0,8 giây; mọi loại ở cột "Phải sinh ra" của T07-01, 02, 03, 05 và P2, P3 có từ 9 lần trở lên; 24/24 đối chứng dưới đây đỏ. **Chưa chạy:** ca đếm của T07-04, phần đo độ phủ, lint và kiểm kiểu của tệp mới. Lần nháp trước ghi "đạt" là sai vì thiếu `await`.

### Tiêu chí đạt 07-1

| ID | Kiểm | Khẳng định |
|---|---|---|
| T07-31 | `pnpm -r --filter "!@vpm/api" --filter "!@vpm/web" test` | Thoát 0; mỗi gói in một bảng có cột `% Branch`, liệt kê đủ mọi tệp `src/**/*.ts` có mã chạy thật, kể cả tệp 0% (tệp chỉ có kiểu, như `email-parser/src/types.ts`, không hiện). Chạy tay thì thêm `--reporter=append-only` sau `pnpm -r` để thấy đủ năm bảng |
| T07-32 | Đối chứng: sửa mã thật từng chỗ ở bảng dưới, mỗi lần một chỗ | Đúng các ca ghi ở cột phải đỏ, dán dòng `FAIL` thật kèm ca nhỏ nhất |
| T07-33 | Chạy hai lần liền | Cùng kết quả, cùng số ca |

| Sửa mã thật | Ca phải đỏ |
|---|---|
| `working-time.ts`: `close` lấy thẳng `end` | T07-01…05 |
| Bỏ xét ngày lễ | T07-03, 04, 05 |
| Có ngày lễ là trả 0 | T07-03, 04, 05 |
| `OFFSET` 8 giờ | T07-03, 04, 05 |
| Chủ nhật lấy giờ thứ Bảy | T07-03, 04 |
| Bỏ `Math.max(0, …)` | T07-01, 02, 04 |
| Làm tròn xuống phút | T07-01 |
| `incident.ts`: bỏ so `key` khi trùng giờ | T07-11, 12, 13 |
| So `key` bằng `localeCompare` | T07-12, 13 |
| Sắp ngay trên mảng đầu vào | T07-14 |
| `headKey` lấy thư giao cuối; hoặc để `null` cho thư bước đến sớm | T07-13 |
| `transitions.ts`: đổi một mã `reason`; hoặc bỏ trường `reason` | T07-21 |
| Bỏ kiểm `allowedRoles` | T07-22 |
| Bỏ `inTransitionScope`; bỏ kiểm trạm ở `actor.ts`; luôn trả `OUT_OF_SCOPE` | T07-23 |
| `allowedTransitions`: đổi `false` thành `true`; bỏ qua `MISSING_SIGNATURES` | T07-24 |
| `allowedTransitions` trả đủ trạng thái | T07-22, 23, 24 |

PR ghi: bảng số đo từng gói, thời gian job `con-lai` trước và sau, danh sách nhánh chưa chạy qua ở `sla-engine`, `ticket-rules`, `email-parser`. Nhánh nào ứng với yêu cầu đặc tả thì trưởng nhóm mở issue bù ca.

## 07-2: máy chủ và giao diện

Issue #411. Chủ dự án đồng ý phần `ci.yml` ngày 31/12/2026. Đối chiếu mã ở `e3861d6`.

### Cách làm
Thêm **một job mới** `do-phu` vào cuối `.github/workflows/ci.yml`, chạy lại trọn bộ kiểm thử có bật đo. Không ghép số đo từ các phần `api-1`, `api-2`, `web-1`…`web-3`: ghép thì phải sửa các job bắt buộc, truyền tệp giữa các job và thêm một action mới. Chạy lại tốn thêm máy CI nhưng không làm chậm: ngày 31/12 hai phần `api` cộng lại 342 giây, ba phần `web` 392 giây, còn job `docker` chạy song song mất 903 giây.

| Mục | Giá trị |
|---|---|
| Khi nào chạy | `if: github.event_name == 'push' && github.ref == 'refs/heads/dev'`. PR và `main` không chạy |
| Phụ thuộc | Không có `needs`. Không job nào `needs` nó, nên `check`, `web` không đổi |
| `matrix` | `area: [api, web]`, `fail-fast: false`, tên `do-phu (api)`, `do-phu (web)` |
| Máy, giới hạn | `ubuntu-latest`; job `timeout-minutes: 45`, bước đo 20, các bước khác 1 đến 5, tổng các bước 33. Luôn để một bước hết giờ trước: job hết giờ thì bị hủy, và `continue-on-error` không che được, cả lượt chạy thành `cancelled` (đã thử, T07-42d) |
| Không làm đỏ `dev` | `continue-on-error: true` ở **cả** job (hạ tầng, dịch vụ, cài gói hỏng) và bước đo (ca hỏng, quá giờ). Ca hỏng đã có `check-test`, `api-postgres` báo |
| Dịch vụ | `postgres:17` như `api-postgres`, để tính cả ca chỉ chạy trên PostgreSQL. Phần `web` có dịch vụ này mà không dùng |
| Bước | `checkout`, `./.github/actions/setup`, `pnpm build` như `check-test`, cùng mã băm action đang dùng; rồi bước đo |

Bước đo:

```
pnpm --filter @vpm/<area> exec vitest run --coverage \
  --coverage.include='src/**/*.{ts,tsx}' --coverage.exclude='**/*.test.{ts,tsx}' \
  --coverage.reporter=text --coverage.reporter=json-summary --coverage.reportOnFailure
```

`TEST_DATABASE_URL` chỉ đặt cho phần `api`; không đặt `TEST_APP_ROLE_URL`, `TEST_REQUIRE_APP_ROLE`. `reportOnFailure` để một ca đo thời gian hỏng vì mã chạy chậm hơn không làm mất cả số đo.

Bước tóm tắt, `if: always()`, đọc `apps/<area>/coverage/coverage-summary.json` bằng `node -e` hoặc `jq` có sẵn (bảng chữ của Vitest cắt tên tệp ở 80 cột và không có số nhánh):
- Ghi vào `$GITHUB_STEP_SUMMARY` bốn số tổng (`statements`, `branches`, `functions`, `lines`: phần trăm, đã chạy/tổng).
- Ghi tiếp 20 tệp có nhiều nhánh chưa chạy qua nhất (`branches.total - branches.covered`, bằng nhau thì theo đường dẫn), đường dẫn tính từ gốc kho (khóa trong tệp số là đường dẫn tuyệt đối, bỏ phần đầu). Phần `api` chỉ lấy `src/modules/**`, phần `web` lấy `src/**`.
- Bước đo có `outcome` khác `success` mà vẫn có tệp số: thêm dòng "Có ca hỏng, số có thể thiếu".
- Không có tệp hoặc tệp hỏng: ghi "Không đo được, xem nhật ký". Bước này luôn thoát 0.

Không thêm action, gói hay tệp lệnh mới.

Không sửa `package.json`, cấu hình Vitest, `.github/ci/rules.js`, job khác. Không đặt ngưỡng.

### Tiêu chí đạt 07-2

| ID | Kiểm | Khẳng định |
|---|---|---|
| T07-41 | Nhánh thử `…-doi-chung`, PR nháp "[Không gộp]", tạm đổi `if` thành luôn chạy | Hai job xanh; trang tóm tắt có bốn số tổng và danh sách 20 tệp có đường dẫn đầy đủ (`apps/api/src/modules/…`, `apps/web/src/…`); nhật ký có tệp 0% |
| T07-42 | Ba lần thử riêng. (a), (b) cùng nhánh như trên: (a) thêm một ca luôn đỏ ở `apps/web`; (b) giới hạn bước đo còn 1 phút. (c) nhánh thử **không** có chữ `doi-chung`, PR nháp "[Không gộp]", ảnh dịch vụ của `do-phu` sai tên | (a) `do-phu (web)` xanh, nhật ký có dòng `FAIL` của ca đó, tóm tắt có số kèm "Có ca hỏng"; (b) job xanh, tóm tắt "Không đo được"; (c) hai job `do-phu` hỏng ở bước khởi tạo dịch vụ, mọi job khác xanh, kết luận của cả lượt chạy là `success`; lấy xong bằng chứng thì đóng PR ngay vì `check` của nó xanh. Nhánh `doi-chung` bỏ qua `check-test` và luôn đỏ ở `check`, nên (a), (b) chỉ xem riêng `do-phu` |
| T07-43 | PR thật | Job `do-phu` hiện là bị bỏ qua; `git diff` của `ci.yml` chỉ thêm dòng, không xóa hay đổi dòng nào |
| T07-44 | `node --test .github/ci/rules.test.js` | Xanh, không sửa tệp |
| T07-45 | Sau khi gộp vào `dev` | Hai job chạy, ghi thời gian vào issue. Quá 15 phút hoặc dài hơn job `docker` thì đề xuất chuyển sang chạy đêm (Task 08) |

PR ghi: số tổng của hai phần, danh sách 20 tệp của phần `api`, thời gian từng job. Nhánh ứng với yêu cầu đặc tả thì trưởng nhóm mở issue bù ca.

Sau hai tuần chỉ báo cáo, trưởng nhóm đề xuất ngưỡng nhánh cho `packages/*` và mã mới theo số đo, chờ chủ dự án duyệt.

## Quyền và dữ liệu thay đổi
Không có. Không đổi mã chạy thật.

## Hoàn tác
Hoàn tác PR; không có gì phải dọn.
