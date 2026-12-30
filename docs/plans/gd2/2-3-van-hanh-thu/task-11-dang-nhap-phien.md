# Task 11 – Đăng nhập và phiên

**Đọc trước:** [phần chung](README.md); đặc tả FR-M1-01, 3.3; #112 (các bình luận 29/12/2026). Đối chiếu mã ở `dev` `83f88f2`.

**Phải xong trước khi lên máy chủ thật.** Cách sửa chủ dự án đã chốt 29/12/2026 ở #112. Tệp này là chi tiết, **chủ dự án đã duyệt 30/12/2026**.

## Người dùng thấy gì khác

| # | Hiện nay (đã tái hiện 30/12/2026) | Sau khi sửa |
|---|---|---|
| A | Đăng nhập sai: tài khoản có thật trả lời khoảng 38 ms, không có thì 34 ms. Đo nhiều lần là biết tài khoản nào có thật | Lần sai nào cũng trả lời sau cùng một khoảng, đề xuất nửa giây. Đăng nhập đúng không chậm hơn |
| B | Giảm hạn phiên từ 12 giờ xuống 4 giờ rồi tăng lại: phiên 5 giờ tuổi bị từ chối, sau đó **dùng lại được** | Phiên quá hạn theo mức cũ hoặc mức mới kết thúc hẳn, phải đăng nhập lại |
| C | Đăng xuất rồi bấm Quay lại: trình duyệt có thể dựng lại nguyên trang cũ, không hỏi máy chủ | Trang bị che tới khi máy chủ xác nhận. Vẫn phiên đó thì hiện lại, còn phần đang nhập |
| D | Người bị bớt vai trò mà quyền và trạm không đổi: dữ liệu đã tải vẫn còn trên màn | Xóa dữ liệu đã tải và dựng lại màn |
| E | Để mở màn tự tải lại (như `EM-05`) rồi rời máy: phiên không bao giờ hết hạn nhàn rỗi | Hết hạn theo cấu hình (mặc định 30 phút) tính từ lần gọi máy chủ gần nhất khi còn người thao tác, lệch tối đa khoảng 2 phút |
| F | API đọc thư kiểm lại quyền nhưng không kiểm lại phiên vừa bị thu hồi | Kiểm cả hai |

## Quyền và dữ liệu thay đổi

- **Quyền:** không thêm, không bớt quyền của vai trò nào. Chỉ siết: phiên đã hết hạn không sống lại, phiên bị thu hồi không đọc được thư.
- **CSDL:** không đổi cấu trúc, không migration. Lưu cấu hình hạn phiên sẽ đánh dấu kết thúc các phiên quá hạn, như đã làm với hạn nhàn rỗi.
- **API:** không đổi đường dẫn hay dữ liệu trả về. Thêm một header tùy chọn ở mục E.

## Chủ dự án đã duyệt (30/12/2026, đồng ý cả bốn đề xuất)

| # | Câu hỏi | Đề xuất |
|---|---|---|
| 1 | Khoảng chờ của đăng nhập sai | 500 ms. Đủ lớn để che mọi chênh lệch đã đo, người gõ nhầm gần như không thấy |
| 2 | Quản trị giảm hạn phiên, mà phiên của chính họ đã quá mức mới | Lưu xong thì họ cũng phải đăng nhập lại. Hiện nay đã như vậy, chỉ là sau đó phiên có thể sống lại |
| 3 | Đang mở VPM Service thì sang trang web khác trong cùng tab; ở tab khác đăng xuất rồi đăng nhập lại đúng tài khoản đó; sau đó bấm Quay lại ở tab đầu | Coi là phiên khác: dựng lại màn, mất phần đang nhập. Giữ lại thì phần nhập của phiên cũ có thể lẫn vào phiên mới |
| 4 | Màn treo tường tự tải lại, không ai đụng tới | Cũng hết phiên theo hạn nhàn rỗi (mặc định 30 phút), đúng điều đã chốt. Cần màn treo tường thì làm tài khoản riêng ở việc khác |

## Phạm vi

Hai PR, không phụ thuộc nhau: **11a máy chủ** (A, B, F, phần nhận header của E), **11b web** (C, D, phần gửi header của E). E chỉ có tác dụng khi cả hai đã gộp.

| PR | Tệp |
|---|---|
| 11a | `m1-platform/{auth.service,settings-write.service,m1.module}.ts`; `m1-platform/core/{session.service,settings.service,auth.guard}.ts`; `m1-platform/core/login-timing.ts` (mới); `src/db/pg-utils.ts` (một dòng ở `ADVISORY_LOCKS`); `m5-tickets/email/{email-query,email-health,email-template}.service.ts`; đặc tả FR-M1-01, mục 3.3 (dòng `PUT /settings`) và lịch sử sửa; `apps/api/test/helpers/test-app.ts`; kiểm thử `apps/api/test/m1/`, `test/m5/` |
| 11b | `packages/api-client/src/http.ts`; `apps/web/src/api/{http,user-activity}.ts` (`user-activity.ts` mới); `session/SessionProvider.tsx`; `session/RestoreCover.tsx`, `session/restore-cover.css` (mới); `i18n/{vi,en}/common.json`; `apps/web/vitest.config.ts` (chỉ nạp thêm tệp CSS này); `apps/web/test/setup.ts` (chỉ dọn cờ che); kiểm thử cùng tên |

**Không làm:** CAPTCHA; chặn theo IP mới; cảnh báo sắp hết phiên; `beforeunload`; sửa `scoped-query.ts`, `scoped-write.ts`; kiểm lại phiên ở API đọc ngoài phần thư; `ACCOUNT_DISABLED` khi khóa tạm vừa có hiệu lực (mức Thấp, giữ ở #112).

## Hợp đồng riêng

### A. Đăng nhập sai

```ts
// login-timing.ts
export const LOGIN_FAILURE_STEP_MS = 500;
/** Chạy `attempt`. Hỏng thì chỉ ném lỗi khi thời gian từ lúc bắt đầu là bội số của `stepMs`. */
export async function withUniformFailure<T>(
  attempt: () => Promise<T>,
  opts?: { stepMs?: number; now?: () => number; sleep?: (ms: number) => Promise<void> },
): Promise<T>;
export interface LoginTiming { stepMs: number; now: () => number; sleep: (ms: number) => Promise<void> }
export const LOGIN_TIMING = Symbol('LOGIN_TIMING');
// M1Module.providers: { provide: LOGIN_TIMING, useValue: undefined }  -> dùng mặc định
// test-app.ts: .overrideProvider(LOGIN_TIMING).useValue(options?.loginTiming ?? { stepMs: 1 })
// Phải khai sẵn ở M1Module: overrideProvider bỏ qua âm thầm provider chưa có.
// AuthService, tham số cuối của constructor:
// @Optional() @Inject(LOGIN_TIMING) private readonly loginTiming?: Partial<LoginTiming>
```

- `sleep` mặc định dùng `setTimeout(resolve, Math.ceil(ms))`: Node cắt phần lẻ mili giây nên không làm tròn lên thì trả lời sớm.
- `AuthService.login` bọc **toàn bộ** thân hàm hiện có, kể cả giao dịch ghi kết quả đăng nhập đúng (`okOutcome`), nên việc đọc tài khoản cũng nằm trong khoảng đo. `now` mặc định là `performance.now`, không dùng đồng hồ máy.
- Chờ `Math.ceil(elapsed / stepMs) * stepMs - elapsed`; `elapsed` bằng 0 thì chờ đủ một bước. Làm tròn lên bội số thay vì chỉ "ít nhất 500 ms": máy chậm quá 500 ms thì vẫn không lộ phần dư.
- Mọi lỗi đều chờ, gồm lỗi 500 và chờ khóa, vì các lỗi đó chỉ xảy ra với tài khoản có thật. Lỗi 400 (sai dạng) và 429 (quá số lần) trả ngay, vì xảy ra trước khi đọc tài khoản.
- Lúc chờ không giữ giao dịch, kết nối CSDL hay chỗ băm mật khẩu. Hàm chờ nằm ngoài cả ba.
- Không đổi nhật ký, bộ đếm sai, khóa tạm.

### B. Đổi `auth.session_absolute_hours`

Trong `setManyInTx`, cùng giao dịch, sau khi đã khóa dòng `system_setting`, khi giá trị đổi (cả khi trước đó chưa có dòng, giá trị cũ là mặc định):

```ts
private async revokeAbsoluteExpiredSessionsInTx(tx: Db, oldHours: number, newHours: number): Promise<void>;
// const revokeNow = new Date();  // lấy ở đây, không dùng `now` đầu hàm: `now` có trước lúc chờ khóa
// giảm: cutoff = revokeNow - newHours giờ
// tăng: cutoff = revokeNow - oldHours giờ + REVOKE_GRACE_MS (đổi tên từ IDLE_REVOKE_GRACE_MS, 2 phút)
// set revoked_at = revokeNow where revoked_at is null and created_at < cutoff
```

- Giảm thì phiên quá mức mới kết thúc ngay, phiên còn hạn không bị đụng. Tăng thì phiên đã quá mức cũ không sống lại; 2 phút bù để phiên hết hạn trong lúc giao dịch chưa xong (đã nhận 401 theo mức cũ) cũng không sống lại. Phiên sắp hết hạn trong 2 phút đó kết thúc sớm: chấp nhận như hạn nhàn rỗi.
- Không cần xét `expires_at`: cột này ghi cứng lúc tạo phiên và `validate` luôn lấy mốc sớm hơn, nên phiên quá `expires_at` không sống lại được.
- **Không** có `keepSessionId`: phiên quá hạn tuyệt đối phải đóng ngay trong CSDL, kể cả của người đang lưu. Lệnh lưu vẫn trả 200, yêu cầu kế tiếp trả 401 (câu hỏi 2).
- `SettingsWriteService.update` lấy `pg_advisory_xact_lock` (khóa mới `M1_SETTINGS_WRITE` trong `ADVISORY_LOCKS`, lấy số chưa dùng) **trước** `verifyWriterInTx`, và gọi `setTransactionLockTimeout` trước cả hai: hiện hàm đó nằm trong `verifyWriterInTx`, để nguyên thì chờ khóa mới không có giới hạn thời gian. Thiếu thì hai quản trị lưu cùng lúc có thể khóa chéo: người này giữ dòng cấu hình và chờ phiên của người kia, người kia giữ phiên và chờ dòng cấu hình.
- Đổi cả hai cấu hình trong một lệnh thì chạy cả hai phép thu hồi. Phiên của người lưu được giữ ở phép nhàn rỗi, không được giữ ở phép này.
- Hai lệnh lưu cùng lúc xếp hàng qua khóa dòng `system_setting` sẵn có, nên `oldHours` luôn là giá trị ngay trước.

### C. Trang được trình duyệt dựng lại

**Che.** `pagehide`: `coverSeq += 1` và đặt `document.documentElement.dataset.vpmCovered = ''` **ngay trong hàm nghe**, không qua state của React: trình duyệt đông cứng trang ngay sau đó. Đặt bất kể `event.persisted`. `restore-cover.css`: có thuộc tính trên thì mọi con trực tiếp của `body` trừ `.vpm-restore-cover` là `visibility: hidden`, gồm cả hộp thoại (Mantine gắn hộp ra thẳng `body`). Không gỡ cây React, nên phần đang nhập còn nguyên. **Không dùng `isRevalidating` để che**: cờ đó làm `ProtectedShell` gỡ màn.

**Bất biến:** chỉ bỏ che khi màn React **đã vẽ** là kết quả của một `GET /me` bắt đầu sau lần che gần nhất, hoặc là màn không có dữ liệu phiên (đăng nhập, lỗi khởi động).

```ts
// SessionProvider, biến của phiên (không phải state):
let coverSeq = 0;        // tăng ở mỗi pagehide
let restoredSeq = 0;     // lần che đã được hỏi lại
// state:
verifiedCover: number;            // ban đầu 0; lần che mà màn đang vẽ đã được xác nhận
restoreErrorCode: string | null;  // ban đầu null
// drain(): ngay trước mỗi GET: const cover = restoredSeq; truyền vào apply(dto, 'probe', cover)
// Luôn dùng restoredSeq, không dùng coverSeq: từ `pagehide` tới lúc trang bị đông cứng vẫn còn mã chạy,
// GET về trong khoảng đó mà bỏ che thì trang nằm chờ ở trạng thái không che.
```

| Nơi | Ghi gì, trong **cùng** lệnh `patch` với trạng thái mới |
|---|---|
| `apply(..., 'probe', cover)` thành công | `verifiedCover: cover`, `restoreErrorCode: null` |
| `apply` từ `login`, `replace`, `put` | không đụng `verifiedCover`. Xong mà đang che và `restoredSeq === coverSeq` thì **luôn** gọi `background('restore')`, kể cả khi còn `epoch.batch`: lệnh này có thể đã làm lượt hỏi đang chạy mất tác dụng, và lượt đó có thể sắp kết thúc. Còn lượt đang chạy thì `reconcile` tự đánh dấu `again` |
| `drain`, ngay sau `apply(..., 'probe', cover)` và phép kiểm `current(owner)` | `if (!applied \|\| batch.again) continue;`. `apply` trả `null` mà vẫn đúng thế hệ nghĩa là lệnh khác vừa đổi phạm vi: phải hỏi lại, không được kết thúc |
| `reset`, lệnh `patch` đầu hàm | `restoreErrorCode: null` |
| `reset` về `anonymous` | `verifiedCover: restoredSeq` |
| `drain` lỗi, không phải 401, đang che và `status === 'authenticated'` | `restoreErrorCode`, **không** đặt `bootErrorCode` dù có `owner.lock` hay `isRevalidating` |
| `drain` lỗi, không phải 401, đang che và `status` khác `authenticated` | Luôn ghi `verifiedCover: restoredSeq`, kể cả khi `anonymous` (nhánh `if` sẵn có không chạy); `bootErrorCode` theo điều kiện cũ |

**Bỏ che** ở đúng một nơi: `useLayoutEffect` theo `state.verifiedCover`; `state.verifiedCover === coverSeq` thì xóa thuộc tính. Lượt hỏi cũ mang số cũ nên không bỏ che được lần che sau.

**Hỏi lại:** `restore()` gọi khi đang che, từ `pageshow` có `persisted` **và** từ `visibilitychange` khi trang đang thấy được (trình duyệt phát sự kiện này trước `pageshow`; cũng là dự phòng khi không có `pageshow`). `restoredSeq === coverSeq` thì thôi; khác thì đặt `restoredSeq = coverSeq` và `restoreErrorCode: null` ngay đầu hàm rồi mới rẽ nhánh, nên mỗi lần che chỉ hỏi một lần. `pageshow` có `persisted` mà không thấy cờ che thì che lại (`coverSeq += 1`) rồi mới gọi. `onVisibility` cũ bỏ qua khi đang che.

| Lúc `restore()` chạy | Làm |
|---|---|
| `bootErrorCode !== null`, hoặc `anonymous` và không có `epoch.batch` | `patch({ verifiedCover: restoredSeq })`, không gọi API |
| `loading`, không có `epoch.batch` (đang dọn phạm vi trong `reset`) | Không làm gì: `reset` tự đi tiếp tới lượt dò mới hoặc `anonymous`, cả hai đều theo bảng trên |
| Còn lại, gồm đang đăng xuất | `reconcile('restore')`, bỏ qua mốc 60 giây; lượt dò cũ bị hủy |

- Tab khác đăng nhập hay đổi người, hoặc truy vấn khác nhận 401 trước: `reconcile('restore')` nhận `null` vì thế hệ đổi. **Không** dùng giá trị trả về của `reconcile` để bỏ che; lượt dò của thế hệ mới, hoặc `reset`, tự ghi `verifiedCover`.
- Đang đăng xuất (`owner.logout`) mà `GET /me` trả 401 khi đang che: gọi `reset('logout', undefined, true)` thay vì chỉ ghi `unauthorized`, vì phản hồi của lệnh đăng xuất cũ có thể không bao giờ về.
- `RestoreCover` (`props: { errorCode: string | null; onRetry: () => void }`) gắn bằng portal ra `body`, lớp `.vpm-restore-cover`, đặt **phía trên** nhánh rẽ `bootErrorCode`; chỉ hiện khi có thuộc tính che. Không lỗi: vòng xoay và chữ `common:restoreChecking` ("Đang kiểm tra phiên đăng nhập…" / "Checking your session…"). Có lỗi: câu theo `errors:<mã>`, thiếu thì `errors:UNKNOWN`, và nút `common:retry` sẵn có với lớp `.vpm-touch-control` (tối thiểu 48×48px). Bấm Thử lại: xóa `restoreErrorCode`, đặt `restoredSeq = 0`, gọi `restore()`.
- Gỡ `SessionProvider`: bỏ nghe sự kiện, xóa thuộc tính che.

### D. Đổi vai trò

`hasScopeChanged` thêm `!sameSet(prev.roles, next.roles)`, so thẳng `string[]`. **Không** qua `extractRoleCodes`: hàm đó bỏ mất vai trò tự tạo (D36). Chỉ đổi thứ tự thì không tính.

### E. Yêu cầu tự tải lại

Web biết người dùng còn ngồi đó hay không, nên web báo; không khai từng màn, vì TanStack còn tự tải khi quay lại cửa sổ và khi có mạng.

```ts
// user-activity.ts
export const ACTIVITY_WINDOW_MS = 60_000;
export function startUserActivity(target?: Window, now?: () => number): () => void;
export function isUserActive(now?: () => number): boolean;
// http.ts của api-client
CreateHttpOptions { isUserActive?: () => boolean }
```

- Nối dây: `apps/web/src/api/http.ts` truyền `isUserActive` vào `createHttp`; `SessionProvider.connect()` gọi `startUserActivity()` và gọi hàm dọn khi gỡ. `startUserActivity` đặt lại mốc về lúc gọi, nên mỗi ca kiểm thử có mốc riêng.
- Tính là thao tác: `pointerdown`, `keydown`, `wheel`, `touchstart` (nghe ở pha capture, `passive`), và lúc tải trang. Rê chuột không tính. Chỉ nhớ một mốc giờ, không ghi thao tác gì.
- Yêu cầu `GET` khi đã **hơn** 60.000 ms không thao tác (đúng 60.000 thì vẫn tính là còn ngồi đó) thì gửi `X-VPM-Background: 1`. Lệnh ghi không bao giờ gửi. Sai số tối đa 60 giây, bằng độ mịn sẵn có của `last_seen_at`.
- Máy chủ: `validate(token, opts?: { touch?: boolean })`. `AuthGuard` truyền `touch: false` khi phương thức là `GET` và header đúng bằng `1`. Vẫn kiểm phiên đủ như cũ, chỉ không ghi `last_seen_at`. Lệnh ghi có header này vẫn tính là hoạt động.
- Người dùng cố ý bỏ header thì chỉ kéo dài phiên của chính mình, như hiện nay.

### F. Đọc thư

```ts
// SessionService, không khóa dòng vì chạy trong giao dịch chỉ đọc
async isLiveById(sessionId: string, userId: number, tx: Db): Promise<boolean>;
```

- Cùng điều kiện với `isActiveById`, thêm `user.locked`. Tách phép so hạn thành một hàm thuần dùng chung cho `validate`, `isActiveById`, `isLiveById`, để ba nơi không lệch nhau.
- Gọi đầu tiên trong `inReadTx` của `EmailQueryService`, `EmailTemplateService` và giao dịch của `EmailHealthService`. Thứ tự: 401 `UNAUTHENTICATED` → 403 → 404.

## Tiêu chí đạt

| ID | Ca | Bỏ gì để đỏ |
|---|---|---|
| T11-01 | Đồng hồ giả: không tồn tại, sai mật khẩu, lần sai làm khóa, đang khóa tạm, đúng mật khẩu nhưng tài khoản bị khóa, CSDL lỗi trước và **trong** giao dịch `okOutcome` → mỗi trường hợp trả lời ở đúng bội số của 500 ms, đúng mã lỗi cũ. Qua HTTP: 400 và 429 không gọi hàm chờ lần nào | Từng nhánh: đưa nhánh đó ra ngoài hàm bọc; bọc ở controller |
| T11-02 | Xong ở 0 → 500 ms; ở 500 → 500; ở 510 → 1.000; ở 34,8 → `sleep` mặc định gọi `setTimeout` với 466. Đăng nhập đúng → không chờ | Bỏ nhánh 0; đổi thành "ít nhất 500"; bỏ `Math.ceil`; chờ cả khi đúng |
| T11-03 | Gọi thẳng `AuthService.login` (không qua giới hạn 429), `sleep` do ca điều khiển: 20 lần sai cùng chờ → số `db.transaction` đang mở (đếm bằng lớp bọc) bằng 0; đủ `MAX_CONCURRENT_ARGON2` lần đăng nhập đúng chạy cùng lúc vẫn xong hết (không còn chỗ băm nào bị giữ) | Đưa hàm chờ vào trong giao dịch |
| T11-04 | Phiên 5 giờ tuổi, 12 → 4 → 12: 401 ở cả hai lần sau. Phiên 3 giờ tuổi: 200 | Bỏ phép thu hồi |
| T11-05 | Tạo phiên ở mức 12; ghi thẳng `created_at` lùi 5 giờ và cấu hình 4 (phiên chưa bị đánh dấu); tăng lên 12 → 401. Phiên 3 giờ 59 phút, tăng 4 → 12 → `revoked_at` khác trống (phần bù); phiên 3 giờ 50 phút → còn. Phiên 3 giờ 59 phút, giảm 12 → 4 → còn | Dùng `newHours` khi tăng; bỏ phần bù; bù cả khi giảm |
| T11-06 | Chưa có dòng cấu hình, phiên 5 giờ tuổi, giảm từ mặc định 12 xuống 4 → `revoked_at` khác trống **ngay sau lệnh giảm**, rồi như T11-04. Chưa có dòng, lưu đúng 12, trong CSDL có phiên 13 giờ tuổi → `revoked_at` của phiên đó vẫn trống | Nhánh chưa có dòng; điều kiện giá trị đổi ở nhánh đó |
| T11-07 | Người lưu có phiên 5 giờ, giảm xuống 4 → lệnh 200, **`revoked_at` của chính phiên đó khác trống ngay sau lệnh**, yêu cầu kế 401. Đổi cả hai cấu hình một lần → hai phép đều chạy. Trên PostgreSQL: hai quản trị lưu cùng lúc, phiên của một người đã quá mức mới → không ai nhận 500 | Thêm `keepSessionId`; bỏ khóa tuần tự |
| T11-08 | `pagehide` → che ngay trong cùng nhịp: `getComputedStyle` của gốc ứng dụng và của hộp thoại đang mở là `hidden`, màn che thì thấy được; ô nhập giữ chữ (Vitest nạp thật `restore-cover.css`) | Đặt qua state; bỏ `body >`; bỏ phần trừ màn che |
| T11-09 | `visibilitychange` rồi `pageshow`, cùng phiên, ở 5 giây và ở 65 giây sau lần kiểm trước → mỗi trường hợp đúng một GET `/me`; bỏ che, chữ đang nhập còn. Chỉ có `visibilitychange` → vẫn hỏi và bỏ che | Giữ mốc 60 giây; bỏ `restoredSeq`; `onVisibility` không bỏ qua khi che; bỏ nhánh dự phòng |
| T11-10 | Khác người; cùng người khác `csrf_token`; đổi quyền; 401; tab khác phát `login`, `switch`, `logout` khi đang hỏi; truy vấn khác nhận 401 trước; đang đăng xuất, lệnh đăng xuất không bao giờ về, `/me` 401; đang dọn phạm vi lúc dựng lại; `replaceSession` chạy khi đang hỏi (khác người, đổi phạm vi), ở **cả hai** lúc: GET còn trên mạng, và GET đã về, `apply` của lượt dò đang chờ `clearScope`; `anonymous` có lượt dò mà mất mạng → **luôn bỏ che**, và không lúc nào thấy chữ của màn cũ | Bỏ che theo giá trị trả về của `reconcile`; ghi `verifiedCover` trước `patch` trạng thái; bỏ nhánh đang đăng xuất; bỏ `!applied` ở `drain` cùng lúc với đặt lại điều kiện "không còn `epoch.batch`" |
| T11-11 | Mất mạng, 500; tài khoản thường **và** tài khoản phải đổi mật khẩu → vẫn che, có Thử lại, câu lỗi vi và en; thử lại đạt → chữ đang nhập còn. Lỗi khi đang `loading` → màn lỗi khởi động, không che | Đặt `bootErrorCode` khi đang che; đặt màn che dưới nhánh rẽ |
| T11-12 | Đang hỏi lần một thì **chỉ** `pagehide` lần hai (chưa `pageshow`), GET lần một về đạt → vẫn che; GET bắt đầu **sau** `pagehide` mà trước `pageshow` về đạt → vẫn che; lần một lỗi rồi che lần hai → lúc hỏi lại thấy vòng xoay, không thấy câu lỗi cũ; GET lần một đã về và đổi phạm vi, đang chờ `clearScope`, thì có cả `pagehide` lẫn `pageshow` lần hai; `clearScope` xong mà GET lần hai chưa về → vẫn che; sau `pageshow` lần hai → hỏi lại rồi mới bỏ | Lấy `restoredSeq` lúc `apply` ghi `patch` thay vì dùng `cover` lấy trước GET; dùng `coverSeq` thay `restoredSeq`; không xóa câu lỗi |
| T11-13 | `anonymous`, hoặc đang ở màn lỗi khởi động → bỏ che, không GET | Gọi `reconcile` ở mọi trạng thái |
| T11-14 | Thêm hoặc bớt vai trò dựng sẵn; thêm hoặc bớt vai trò **tự tạo**; quyền và trạm không đổi → cache trống, `scopeSeq` tăng 1. Chỉ đổi thứ tự → giữ nguyên | Bỏ phép so; so qua `extractRoleCodes`; so theo thứ tự |
| T11-15 | Đồng hồ giả, qua chính `http` của `apps/web/src/api/http.ts` khi đã dựng `SessionProvider`: thao tác lúc 0, GET ở 60.000 ms không có header, 60.001 ms có; POST, PUT, PATCH, DELETE ở 60.001 ms không có. Từng loại sự kiện đặt lại mốc; `pointermove` không | Từng loại sự kiện; điều kiện `GET`; `>=`; quên truyền `isUserActive`; quên gọi `startUserActivity` |
| T11-16 | API: GET có header `1` → 200, `last_seen_at` không đổi; phiên quá hạn nhàn rỗi → 401. GET không header, GET có header `0`, POST và PUT có header `1` → `last_seen_at` đổi | `touch: false`; điều kiện `GET`; so đúng giá trị `1` |
| T11-17 | Thu hồi phiên, khóa tài khoản, quá hạn nhàn rỗi, quá hạn tuyệt đối xảy ra sau guard, trước giao dịch → 401, không dữ liệu; đủ ba dịch vụ. Vừa mất phiên vừa mất quyền → 401, không phải 403 | Từng điều kiện; từng nơi gọi; gọi sau bước kiểm quyền |
| T11-18 | `[Hồi quy]` toàn bộ `SessionProvider.test.tsx`, `auth.e2e.test.ts`, `app-session-admin-boundary.e2e.test.ts` | – |

## Bẫy

- Kiểm thử đăng nhập sẵn có sẽ chậm thêm 500 ms mỗi lần sai. Môi trường kiểm thử đặt bước ngắn bằng provider `LOGIN_TIMING` trong `test-app.ts`, **không** qua biến môi trường: máy chủ thật không được tắt bằng cấu hình.
- Playwright mặc định tắt cơ chế dựng lại trang, nên e2e không chứng minh được C. Kiểm bằng sự kiện giả ở Vitest, và **trưởng nhóm tự thử trên Chrome thật** trước khi gộp 11b: đăng xuất → Quay lại; đang nhập → sang trang khác → Quay lại.
- `pagehide` cũng phát khi tải lại trang hay đóng tab; che lúc đó vô hại.
- Phần tử đang có tiêu điểm bị ẩn thì mất tiêu điểm. Chấp nhận, không tự trả lại.
- Tên người, tên đăng nhập, `csrf_token` chỉ khẳng định qua `expectSafe`.

- Trước khi bọc, rà các ca đăng nhập sai đang bật đồng hồ giả: `setTimeout` bị giả mà không tua thì ca treo. Ca nào so trọn bộ header của `fetch` thì sửa theo mục E.

## Thư viện

Không thêm gói. Tra npm 30/12/2026: `react-idle-timer` 5.7.3 (MIT, 133 KB) đếm giờ ở trình duyệt để tự đăng xuất hoặc hỏi "còn đó không"; `idle-timer` 1.2.0 ngừng cập nhật từ 2022. Ở đây hạn phiên do máy chủ giữ, web chỉ cần nhớ một mốc giờ (khoảng 20 dòng), nên tự viết.

## Ảnh hưởng đến hệ thống

- Mỗi lần đăng nhập sai giữ một yêu cầu HTTP thêm tối đa 500 ms, không giữ kết nối CSDL. Đăng nhập đã bị giới hạn 10 lần mỗi phút cho mỗi địa chỉ.
- Đọc thư thêm một câu truy vấn nhỏ cho mỗi yêu cầu. Bớt được lần ghi `last_seen_at` của các lượt tự tải.

## Bằng chứng

- Dòng `FAIL` thật của từng ca, kể cả các ca tái hiện ở trên chạy trên mã cũ.
- 11a: trên CI PostgreSQL, 50 lần cho mỗi nhánh sai, p50 và p95 của các nhánh, chỉ in số. Chênh lệch p50 giữa các nhánh không quá 5 ms.

## Đã chạy khi viết kế hoạch, chưa chạy

- Đã chạy 30/12/2026 trên mã `83f88f2`: ca tái hiện của A (8 lần mỗi nhánh, PGlite), B, C, D, E, đều đúng như bảng đầu. F đọc từ mã, chưa dựng ca.
- Đã soát chéo lượt 1 ngày 30/12/2026: 7 Phải sửa, 4 Nên sửa, đã sửa. Lượt 2: 4 Phải sửa, 3 Nên sửa, đã sửa. Lượt 3: 2 Phải sửa, đã sửa. Lượt 4 (hẹp, chỉ mục C): 0 lỗi, đạt.
- Chưa chạy: mã mẫu ở trên; cơ chế dựng lại trang trên trình duyệt thật; độ trễ trên PostgreSQL.
