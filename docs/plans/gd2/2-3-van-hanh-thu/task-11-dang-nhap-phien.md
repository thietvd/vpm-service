# Task 11 – Đăng nhập và phiên

**Đọc trước:** [phần chung](README.md); đặc tả FR-M1-01, 3.3; #112 (các bình luận 29/12/2026). Đối chiếu mã ở `dev` `83f88f2`.

**Phải xong trước khi lên máy chủ thật.** Cách sửa chủ dự án đã chốt 29/12/2026 ở #112. Tệp này là chi tiết, **chờ chủ dự án duyệt**.

## Người dùng thấy gì khác

| # | Hiện nay (đã tái hiện 30/12/2026) | Sau khi sửa |
|---|---|---|
| A | Đăng nhập sai: tài khoản có thật trả lời khoảng 38 ms, không có thì 34 ms. Đo nhiều lần là biết tài khoản nào có thật | Lần sai nào cũng trả lời sau cùng một khoảng, đề xuất nửa giây. Đăng nhập đúng không chậm hơn |
| B | Giảm hạn phiên từ 12 giờ xuống 4 giờ rồi tăng lại: phiên 5 giờ tuổi bị từ chối, sau đó **dùng lại được** | Phiên quá hạn theo mức cũ hoặc mức mới kết thúc hẳn, phải đăng nhập lại |
| C | Đăng xuất rồi bấm Quay lại: trình duyệt có thể dựng lại nguyên trang cũ, không hỏi máy chủ | Trang bị che tới khi máy chủ xác nhận. Vẫn phiên đó thì hiện lại, còn phần đang nhập |
| D | Người bị bớt vai trò mà quyền và trạm không đổi: dữ liệu đã tải vẫn còn trên màn | Xóa dữ liệu đã tải và dựng lại màn |
| E | Mở trang chủ hoặc `EM-05` rồi rời máy: phiên không hết hạn sau 30 phút | Hết hạn đúng 30 phút tính từ lần gọi máy chủ gần nhất do người dùng bấm, gõ, cuộn hoặc chạm |
| F | API đọc thư kiểm lại quyền nhưng không kiểm lại phiên vừa bị thu hồi | Kiểm cả hai |

## Quyền và dữ liệu thay đổi

- **Quyền:** không thêm, không bớt quyền của vai trò nào. Chỉ siết: phiên đã hết hạn không sống lại, phiên bị thu hồi không đọc được thư.
- **CSDL:** không đổi cấu trúc, không migration. Lưu cấu hình hạn phiên sẽ đánh dấu kết thúc các phiên quá hạn, như đã làm với hạn nhàn rỗi.
- **API:** không đổi đường dẫn hay dữ liệu trả về. Thêm một header tùy chọn ở mục E.

## Cần chủ dự án duyệt

| # | Câu hỏi | Đề xuất |
|---|---|---|
| 1 | Khoảng chờ của đăng nhập sai | 500 ms. Đủ lớn để che mọi chênh lệch đã đo, người gõ nhầm gần như không thấy |
| 2 | Quản trị giảm hạn phiên, mà phiên của chính họ đã quá mức mới | Lưu xong thì họ cũng phải đăng nhập lại. Hiện nay đã như vậy, chỉ là sau đó phiên có thể sống lại |
| 3 | Bấm Quay lại khi cùng người đó nhưng đã đăng xuất rồi đăng nhập lại | Coi là phiên khác: dựng lại màn, mất phần đang nhập. Giữ lại thì phần nhập của phiên cũ có thể lẫn vào phiên mới |
| 4 | Màn treo tường tự tải lại, không ai đụng tới | Cũng hết phiên sau 30 phút, đúng điều đã chốt. Cần màn treo tường thì làm tài khoản riêng ở việc khác |

## Phạm vi

Hai PR, không phụ thuộc nhau: **11a máy chủ** (A, B, F, phần nhận header của E), **11b web** (C, D, phần gửi header của E). E chỉ có tác dụng khi cả hai đã gộp.

| PR | Tệp |
|---|---|
| 11a | `m1-platform/auth.service.ts`; `m1-platform/core/{session.service,settings.service,auth.guard}.ts`; `m1-platform/core/login-timing.ts` (mới); `m5-tickets/email/{email-query,email-health,email-template}.service.ts`; đặc tả FR-M1-01 và lịch sử sửa; kiểm thử `apps/api/test/m1/`, `test/m5/` |
| 11b | `packages/api-client/src/http.ts`; `apps/web/src/api/{http,user-activity}.ts` (`user-activity.ts` mới); `session/SessionProvider.tsx`; `session/RestoreCover.tsx`, `session/restore-cover.css` (mới); `i18n/{vi,en}/common.json`; kiểm thử cùng tên |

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
```

- `AuthService.login` bọc **toàn bộ** thân hàm hiện có, nên việc đọc tài khoản cũng nằm trong khoảng đo. `now` mặc định là `performance.now`, không dùng đồng hồ máy.
- Chờ `Math.ceil(elapsed / stepMs) * stepMs - elapsed`; `elapsed` bằng 0 thì chờ đủ một bước. Làm tròn lên bội số thay vì chỉ "ít nhất 500 ms": máy chậm quá 500 ms thì vẫn không lộ phần dư.
- Mọi lỗi đều chờ, gồm lỗi 500 và chờ khóa, vì các lỗi đó chỉ xảy ra với tài khoản có thật. Lỗi 400 (sai dạng) và 429 (quá số lần) trả ngay, vì xảy ra trước khi đọc tài khoản.
- Lúc chờ không giữ giao dịch, kết nối CSDL hay chỗ băm mật khẩu. Hàm chờ nằm ngoài cả ba.
- Không đổi nhật ký, bộ đếm sai, khóa tạm.

### B. Đổi `auth.session_absolute_hours`

Trong `setManyInTx`, cùng giao dịch, khi giá trị đổi (cả khi trước đó chưa có dòng, giá trị cũ là mặc định):

```ts
private async revokeAbsoluteExpiredSessionsInTx(tx: Db, oldHours: number, newHours: number): Promise<void>;
// revoked_at null và (created_at < now - min(oldHours, newHours) giờ, hoặc expires_at < now)
```

- `min` gồm cả hai chiều: giảm thì phiên quá mức mới kết thúc ngay; tăng thì phiên đã quá mức cũ không sống lại.
- **Không** có `keepSessionId`: giữ phiên của người đang lưu thì chính phiên đó sống lại khi tăng (câu hỏi 2). Lệnh lưu vẫn trả 200, yêu cầu kế tiếp trả 401.
- Đổi cả hai cấu hình trong một lệnh thì chạy cả hai phép thu hồi. Phiên của người lưu được giữ ở phép nhàn rỗi, không được giữ ở phép này.
- Hai lệnh lưu cùng lúc xếp hàng qua khóa dòng `system_setting` sẵn có, nên `oldHours` luôn là giá trị ngay trước.

### C. Trang được trình duyệt dựng lại

- `pagehide`: đặt `document.documentElement.dataset.vpmCovered = ''` **ngay trong hàm nghe**, không qua state của React: trình duyệt đông cứng trang ngay sau đó, React có thể chưa kịp vẽ. Đặt bất kể `event.persisted`.
- `restore-cover.css`: có thuộc tính trên thì mọi con trực tiếp của `body` trừ `.vpm-restore-cover` là `visibility: hidden`. Gồm cả hộp thoại, vì Mantine gắn hộp ra thẳng `body`. Không gỡ cây React, nên phần đang nhập còn nguyên. **Không dùng `isRevalidating` để che**: cờ đó làm `ProtectedShell` gỡ màn và mất phần đang nhập.
- `RestoreCover` gắn bằng portal ra `body`, bình thường ẩn. Hai dạng: đang kiểm (vòng xoay); hỏi hỏng (câu lỗi, nút Thử lại).
- Mở che khi `pageshow` có `persisted`, hoặc trang đang thấy được mà vẫn còn che (dự phòng khi trình duyệt không phát `pageshow`):

| Trạng thái lúc dựng lại | Làm |
|---|---|
| `authenticated` hoặc đang có lượt dò | `reconcile('restore')`, bỏ qua mốc 60 giây. Lý do mới nên lượt dò cũ bị hủy và luôn có một GET bắt đầu sau lúc dựng lại |
| `anonymous` | Bỏ che ngay, không gọi API |

| Kết quả `GET /me` | Làm |
|---|---|
| Cùng phiên, phạm vi không đổi | Bỏ che, giữ màn và phần đang nhập |
| Khác người, khác phiên, hoặc đổi phạm vi | Theo đường `apply` sẵn có; bỏ che **sau khi** React đã vẽ xong màn mới (`useLayoutEffect` theo `scopeSeq`, `status`) |
| 401 | Theo đường `reset` sẵn có; bỏ che sau khi về trang đăng nhập |
| Mất mạng, 5xx | Giữ che, hiện Thử lại. Không đặt `bootErrorCode`: cờ đó gỡ cả cây |

- `pagehide` lần nữa trong lúc đang hỏi: vẫn che; kết quả của lượt cũ không được bỏ che (đếm số lần che, chỉ lượt đúng số mới bỏ).

### D. Đổi vai trò

`hasScopeChanged` thêm `!sameSet(extractRoleCodes(prev.roles), extractRoleCodes(next.roles))`. Chỉ đổi thứ tự thì không tính.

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

- Tính là thao tác: `pointerdown`, `keydown`, `wheel`, `touchstart` (nghe ở pha capture, `passive`), và lúc tải trang. Rê chuột không tính. Chỉ nhớ một mốc giờ, không ghi thao tác gì.
- Yêu cầu `GET` khi đã quá 60 giây không thao tác thì gửi `X-VPM-Background: 1`. Lệnh ghi không bao giờ gửi. Sai số tối đa 60 giây, bằng độ mịn sẵn có của `last_seen_at`.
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
| T11-01 | Đồng hồ giả: không tồn tại, sai mật khẩu, lần sai làm khóa, đang khóa tạm, đúng mật khẩu nhưng tài khoản bị khóa, CSDL lỗi giữa chừng → mỗi trường hợp trả lời ở đúng bội số của 500 ms, đúng mã lỗi cũ | Từng nhánh: đưa nhánh đó ra ngoài hàm bọc |
| T11-02 | Xong ở 510 ms → trả lời ở 1.000 ms; xong đúng 500 ms → 500 ms. Đăng nhập đúng → không chờ | Đổi làm tròn thành "ít nhất 500"; chờ cả khi đúng |
| T11-03 | Trong lúc 20 lần sai đang chờ: một lần đăng nhập đúng vẫn xong trước, số kết nối CSDL đang giữ bằng 0 | Đưa hàm chờ vào trong giao dịch |
| T11-04 | Phiên 5 giờ tuổi, 12 → 4 → 12: 401 ở cả hai lần sau. Phiên 3 giờ tuổi: 200 | Bỏ phép thu hồi |
| T11-05 | Mức 4, phiên 5 giờ (chưa bị đánh dấu), tăng lên 12 → 401 | Dùng `newHours` thay cho `min` |
| T11-06 | Giảm khi chưa từng lưu cấu hình (mặc định 12) → như T11-04. Lưu lại đúng giá trị cũ → không phiên nào bị đụng | Nhánh chưa có dòng; điều kiện giá trị đổi |
| T11-07 | Người lưu có phiên 5 giờ, giảm xuống 4 → lệnh 200, yêu cầu kế 401, tăng lại vẫn 401. Đổi cả hai cấu hình một lần → hai phép đều chạy | Thêm `keepSessionId` |
| T11-08 | `pagehide` → che ngay trong cùng nhịp, kể cả hộp thoại đang mở; ô nhập giữ chữ | Đặt qua state; bỏ `body >` |
| T11-09 | `pageshow` dựng lại, cùng phiên → đúng một GET `/me` dù vừa kiểm 5 giây trước; bỏ che, chữ đang nhập còn | Giữ mốc 60 giây |
| T11-10 | Khác người; cùng người khác `csrf_token`; đổi quyền; 401 → không lúc nào thấy chữ của màn cũ | Bỏ che trước khi React vẽ xong |
| T11-11 | Mất mạng, 500 → vẫn che, có Thử lại; thử lại đạt → chữ đang nhập còn | Đặt `bootErrorCode` |
| T11-12 | Che lần hai khi GET của lần một đang chờ, GET lần một về → vẫn che | Bỏ đếm lần che |
| T11-13 | `anonymous` → bỏ che, không GET | Gọi `reconcile` ở mọi trạng thái |
| T11-14 | Chỉ đổi vai trò → cache trống, `scopeSeq` tăng 1. Chỉ đổi thứ tự vai trò → giữ nguyên | Bỏ phép so; so theo thứ tự |
| T11-15 | Đồng hồ giả: thao tác lúc 0, GET ở giây 59 không có header, giây 61 có; POST ở giây 61 không có. Từng loại sự kiện đặt lại mốc; `pointermove` không | Từng loại sự kiện; điều kiện `GET` |
| T11-16 | API: GET có header → 200, `last_seen_at` không đổi; phiên quá 30 phút → 401. GET không header, POST có header → `last_seen_at` đổi | `touch: false`; điều kiện `GET` |
| T11-17 | Thu hồi phiên, khóa tài khoản, quá hạn nhàn rỗi, quá hạn tuyệt đối xảy ra sau guard, trước giao dịch → 401, không dữ liệu; đủ ba dịch vụ | Từng điều kiện; từng nơi gọi |
| T11-18 | `[Hồi quy]` toàn bộ `SessionProvider.test.tsx`, `auth.e2e.test.ts`, `app-session-admin-boundary.e2e.test.ts` | – |

## Bẫy

- Kiểm thử đăng nhập sẵn có sẽ chậm thêm 500 ms mỗi lần sai. Môi trường kiểm thử đặt bước ngắn qua tham số của `AuthService` khi dựng ứng dụng thử, **không** qua biến môi trường: máy chủ thật không được tắt bằng cấu hình.
- Playwright mặc định tắt cơ chế dựng lại trang, nên e2e không chứng minh được C. Kiểm bằng sự kiện giả ở Vitest, và **trưởng nhóm tự thử trên Chrome thật** trước khi gộp 11b: đăng xuất → Quay lại; đang nhập → sang trang khác → Quay lại.
- `pagehide` cũng phát khi tải lại trang hay đóng tab; che lúc đó vô hại.
- Phần tử đang có tiêu điểm bị ẩn thì mất tiêu điểm. Chấp nhận, không tự trả lại.
- Tên người, tên đăng nhập, `csrf_token` chỉ khẳng định qua `expectSafe`.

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
- Chưa chạy: mã mẫu ở trên; cơ chế dựng lại trang trên trình duyệt thật; độ trễ trên PostgreSQL.
