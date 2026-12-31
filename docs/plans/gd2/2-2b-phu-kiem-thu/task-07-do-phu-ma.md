# Task 07 – Đo độ phủ mã, kiểm theo tính chất

**Đọc trước:** [phần chung](README.md); `AGENTS.md` mục 3 (thư viện), mục 5 (dữ liệu tự dựng). Đối chiếu mã ở `07d19d0`. Issue #393.

**Mục đích:** biết nhánh nào chưa ca nào chạy qua, và để máy tự dựng dữ liệu thử ba hàm thuần quan trọng nhất. Chỉ báo cáo số đo, **chưa đặt ngưỡng chặn**.

## Hai PR

| PR | Phạm vi | Mức | Cần chủ dự án duyệt |
|---|---|---|---|
| **07-1** Các gói thuần | `packages/*`, `package.json`, `pnpm-lock.yaml` | Vừa | Không |
| **07-2** Máy chủ và giao diện | `apps/api`, `apps/web`, `.github/workflows/ci.yml` | Vừa | **Có**, vì sửa `ci.yml` |

07-2 chỉ làm sau khi 07-1 gộp và chủ dự án đồng ý phần `ci.yml`.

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
| `package.json`, `pnpm-lock.yaml` | Thêm hai gói trên |
| `vitest.coverage.ts` (mới, ở gốc) | Phần cấu hình dùng chung, xem dưới |
| `packages/{shared,api-client,email-parser,sla-engine,ticket-rules}/vitest.config.ts` | Nối phần dùng chung. `shared`, `sla-engine` chưa có tệp thì tạo |
| `packages/*/package.json` | Script `test` thành `vitest run --coverage` |
| `packages/sla-engine/test/working-time.property.test.ts` (mới) | Bảng P1 |
| `packages/email-parser/test/incident.property.test.ts` (mới) | Bảng P2 |
| `packages/ticket-rules/test/transitions.property.test.ts` (mới) | Bảng P3 |

**Không làm:** sửa mã trong `packages/*/src`; đặt ngưỡng; đo `apps/*`; sửa `.github/`. Kiểm theo tính chất tìm ra lỗi thật ở mã thì **dừng và báo**, kèm ca nhỏ nhất.

Không cần sửa `ci.yml`: job `check-test (con-lai)` đã chạy script `test` của mọi gói, nên bảng số đo tự có trong nhật ký.

```ts
// vitest.coverage.ts
import type { CoverageOptions } from 'vitest/node';
/** Đo cả tệp chưa ca nào nhập tới; mặc định của Vitest chỉ tính tệp đã được nhập. */
export const packageCoverage = {
  provider: 'v8',
  include: ['src/**/*.ts'],
  reporter: ['text'],
} satisfies CoverageOptions;
```
Bật bằng cờ `--coverage` của script, không đặt `enabled: true`, để chạy lẻ một tệp lúc viết không tốn thời gian đo. Kiểu nhập từ `vitest/node` không có hoặc khác tên ở bản 5.1.2 thì bỏ `satisfies`, ghi vào PR.

### Quy tắc chung cho kiểm theo tính chất
- Bản 5 không có export mặc định: `import * as fc from 'fast-check'`.
- `fc.assert(fc.property(…), { seed: 20270101, numRuns: 500 })`. **Ghim `seed`** để CI không lúc đỏ lúc xanh. Mỗi tệp dưới 5 giây.
- Hàm tính kết quả đối chiếu viết trong ca, theo cách khác với mã đang kiểm, không nhập hằng số hay hàm phụ của mã đó.
- Bộ sinh phải ra được các biên. Mỗi tệp có một ca đếm: trong 500 lần sinh, mỗi loại dữ liệu ghi ở cột "Phải sinh ra" xuất hiện ít nhất 10 lần. Không có ca này thì tính chất có thể xanh vì toàn dữ liệu dễ.
- Dữ liệu tự dựng: khóa, mã dạng `K1`, `INC1`; không dùng thư mẫu.

### P1. `workingMillisBetween(cal, from, to)` (đặc tả M4, `sla-engine`)

Bộ sinh lịch hợp lệ: giờ mở nhỏ hơn giờ đóng theo phút; thứ Bảy, Chủ nhật có hoặc `null`; 0–5 ngày lễ. Khoảng thời gian tối đa 21 ngày, tới mili giây.

| ID | Tính chất | Phải sinh ra |
|---|---|---|
| T07-01 | Cộng theo đoạn: với `a ≤ b ≤ c`, `f(a,c) = f(a,b) + f(b,c)` | `b` trong giờ làm, ngoài giờ, đúng lúc mở, đúng lúc đóng |
| T07-02 | `0 ≤ f(a,b) ≤ b − a`; `b ≤ a` thì bằng 0 | `b < a`, `b = a` |
| T07-03 | Khoảng nằm trọn ngoài giờ thì bằng 0: sau giờ đóng tới trước giờ mở ngày kế, trọn một ngày lễ, trọn một ngày nghỉ | Cả ba loại |
| T07-04 | Bằng phép đếm từng phút: `a`, `b` tròn phút, tối đa 3 ngày; cộng 60.000 cho mỗi phút mà giờ `+07:00` nằm trong `[mở, đóng)` và ngày không nghỉ | Khoảng qua nửa đêm; qua ngày lễ; qua thứ Bảy, Chủ nhật |
| T07-05 | Thêm một ngày lễ thì kết quả không tăng | Ngày lễ trong và ngoài khoảng |

### P2. `replayIncident(mails)` (đặc tả FR-M5-07, `email-parser`)

Bộ sinh 1–8 thư: `key` **không trùng** (điều kiện của hàm), đủ năm bước, `receivedAt` lấy từ tập nhỏ để hay trùng nhau, `headerDate` có hoặc `null`, `problemKey` và `towerKey` lấy từ 2–3 giá trị.

| ID | Tính chất | Phải sinh ra |
|---|---|---|
| T07-11 | Xáo thứ tự mảng đầu vào thì kết quả y hệt, so trọn mảng `IncidentStep` | Hai thư trùng `receivedAt`; thư bước đứng trước thư giao |
| T07-12 | Mỗi thư cho đúng một bước, tập `key` không đổi, thứ tự theo `receivedAt` rồi `key` | Chuỗi 1 thư; 8 thư |
| T07-13 | `headKey` là `key` của thư giao sớm nhất theo thứ tự trên; không có thư giao thì `null`. Mọi bước cùng giá trị, kể cả thư bước đến trước thư giao (D57) | Có và không có thư giao |
| T07-14 | Đầu vào không bị sửa (đóng băng sâu rồi gọi) | — |

### P3. `canTransition`, `allowedTransitions` (đặc tả 5.5.1, `ticket-rules`)

Mọi cặp trạng thái thì duyệt **đủ bằng vòng lặp**, không sinh ngẫu nhiên; `fast-check` chỉ dựng phần còn lại của ticket và người thao tác.

| ID | Tính chất | Phải sinh ra |
|---|---|---|
| T07-21 | Mọi cặp (trạng thái hiện tại, trạng thái đích) × mọi vai: trả `{ ok: true }` hoặc một `reason` trong bảy mã viết cứng, không ném lỗi | Đủ mọi cặp, mọi vai |
| T07-22 | Người không có vai nào hoặc chỉ có vai lạ: không chuyển được gì, `allowedTransitions` rỗng | Vai lạ; danh sách vai trống |
| T07-23 | Ticket ngoài trạm của người thao tác nội bộ: mọi đích đều `OUT_OF_SCOPE` | Ticket trong và ngoài trạm |
| T07-24 | `canTransition(t, a, to, opts).ok` thì `to` có trong `allowedTransitions(t, a)`, với `opts` bất kỳ | Có và không có `assignee`, `note`; ít nhất 10 lần `ok` |

**Đã chạy nháp** ở `07d19d0` (31/12/2026, `fast-check` 5.0.1, Node 24, `seed` 20270101, 500 lần): T07-01, 02, 04, 05, 11, 13, 21, 22, 24 đều đạt, tổng dưới 3 giây; T07-21 gặp đủ bảy mã `reason`, T07-24 có 846 lần `ok`. T07-03, 12, 14, 23, các ca đếm và phần đo độ phủ **chưa chạy**.

### Tiêu chí đạt 07-1

| ID | Kiểm | Khẳng định |
|---|---|---|
| T07-31 | `pnpm -r --filter "!@vpm/api" --filter "!@vpm/web" test` | Thoát 0; mỗi gói in một bảng có cột `% Branch`, liệt kê đủ mọi tệp `src/**/*.ts`, kể cả tệp 0% |
| T07-32 | Đối chứng cho mỗi tính chất: sửa mã thật một chỗ | Dòng `FAIL` thật kèm ca nhỏ nhất. Gợi ý: P1 đổi `Math.min` thành `end`, bỏ xét ngày lễ, đổi `OFFSET`; P2 bỏ so `key` khi trùng giờ; P3 bỏ `inTransitionScope`, đổi `false` thành `true` ở `allowedTransitions` |
| T07-33 | Chạy hai lần liền | Cùng kết quả, cùng số ca |

PR ghi: bảng số đo từng gói, thời gian job `con-lai` trước và sau, danh sách nhánh chưa chạy qua ở `sla-engine`, `ticket-rules`, `email-parser`. Nhánh nào ứng với yêu cầu đặc tả thì trưởng nhóm mở issue bù ca.

## 07-2: máy chủ và giao diện (viết chi tiết sau khi có số đo của 07-1)
- Hai job chia phần (`api-1`, `api-2`; `web-1`…`web-3`) nên mỗi phần chỉ thấy một nửa: cần `--reporter=blob --coverage`, tải tệp giữa các job, một job gộp bằng `vitest --merge-reports --coverage`. Việc này sửa `ci.yml`.
- Danh sách nhánh chưa ca nào chạy qua ở `apps/api/src/modules/**` chuyển thành `gap` của Task 06.
- Sau hai tuần chỉ báo cáo, trưởng nhóm đề xuất ngưỡng nhánh cho `packages/*` và mã mới theo số đo.

## Quyền và dữ liệu thay đổi
Không có. Không đổi mã chạy thật.

## Hoàn tác
Hoàn tác PR; không có gì phải dọn.
