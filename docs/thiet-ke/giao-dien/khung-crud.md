# Khung màn quản trị dùng chung (khung CRUD) – `apps/web`

Chủ dự án duyệt hướng ngày 20/12/2026. Áp dụng từ Task 7B của đợt 1.4, cho các màn danh sách và hộp sửa (AD-01, AD-06, CU-01, CU-02, SLA-01, SLA-02, EQ-01, EQ-02). Căn cứ: kế hoạch `docs/plans/gd1/1-4-giao-dien-quan-tri.md`, gồm K1–K10, quy ước tệp Task 6–14, bảng trạng thái chung và mẫu ghi bất đồng bộ.

## 1. Vì sao cần khung

Màn trạm (7A), danh mục và cấu hình (Task 9) đã cùng làm một việc theo ba cách hơi khác nhau. Mỗi lần làm lại, các lượt soát đều bắt cùng một loại lỗi.

| Phần lặp | Đang ở đâu (`apps/web/src`) | Khác nhau |
|---|---|---|
| Điều kiện phiên sẵn sàng (đã đăng nhập, đã đổi mật khẩu, không đang đăng xuất hay đọc lại phiên, đủ quyền) | `queries/stations.ts:123–129`, `queries/settings.ts:48–54,78–84,134–140`, `queries/preferences.ts:229–234,398–404`, `pages/stations/StationsPage.tsx:289–295` | Có chỗ kiểm quyền trong hook, có chỗ chỉ dựa vào route |
| Ghi có kiểm thế hệ phạm vi: gửi, kiểm, hủy GET, kiểm, làm mới K7 | `queries/stations.ts:149–225`, `queries/settings.ts:77–113,133–169`, `queries/preferences.ts:278–351` | Chỉ trạm có `refreshSession` trước khi làm mới. Trạm khóa theo phạm vi ở mức module, danh mục khóa bằng `submittingRef` của component (mất khi rời màn) |
| Kho khóa và người nghe ở mức module | `queries/stations.ts:58–89`, `queries/preferences.ts:58–87` | Gần như giống hệt |
| Bản nháp từ dữ liệu đã tải | Trạm: hộp sửa dựng lại theo `key`, state khởi tạo một lần (`StationFormModal.tsx:91–106,416–427`). Danh mục, cấu hình: `initializedRef` + `useEffect` (`CatalogPage.tsx:262–271`, `SettingsPage.tsx:66–77`) | Hai cách, cách thứ hai dễ bị tải nền ghi đè |
| Lỗi API về ô | Trạm dùng `extractFieldErrors` (`i18n/api-error.ts:136`). Danh mục tự ánh xạ theo mã (`CatalogPage.tsx:457–483`) | Hai đường |
| Bảng trên máy tính, thẻ trên điện thoại | `CatalogPage.tsx:909–1194` (ô lặp khoảng 50 dòng) | Trạm dùng token `touch-target`, danh mục viết cứng `48px` |
| Khung kiểm thử `makeMe`, `mockDesktop`, `hookWrapper` | Lặp ở 4 tệp kiểm thử | — |

Khung gom các phần trên thành **một cách làm**, viết và soát một lần. Màn mới chỉ khai báo khóa, quyền, hàm gọi API và phần hiển thị riêng.

## 2. Phạm vi

- **Trong khung:** hook phiên sẵn sàng, đọc có phạm vi, lõi ghi có phạm vi (kể cả ghi nhiều bước và đọc lại phiên), đọc dữ liệu đã ổn định trước khi ghi, ánh xạ lỗi về ô, vài thành phần giao diện vỏ và bộ trợ giúp kiểm thử.
- **Không trong khung:** máy chủ, `@vpm/shared`, `@vpm/api-client`, hệ route (Task 5), bộ cột và lọc (Task 6, `ListPreferences`, `useListPreferences` giữ nguyên), cây trạm. Không thêm thư viện (K1).
- **Chuyển mã cũ:** chỉ chuyển **tầng hook** của `queries/settings.ts` (cả ba hook) và lõi ghi của `queries/stations.ts` sang khung. Hai bộ kiểm thử có sẵn làm lưới hồi quy. **Không sửa trang** `StationsPage`, `StationFormModal`, `CatalogPage`, `SettingsPage`. Phần giao diện của khung được dùng lần đầu ở 7B. Hook cũ **giữ nguyên kiểu trả về và tên xuất**: `useStationMutations` vẫn trả `StationMutationsState` với các phase `awaiting_tree_reload`… như hiện nay (lớp chuyển đổi nằm trong `queries/stations.ts`), `useUpdateSettings`, `useUpsertCatalog` vẫn trả `SettingsWriteResult`. `clearStationSyncState` còn xuất để không vỡ lời gọi cũ, thân gọi `clearScopedWriteState`.

## 3. Các phần của khung

Tên tệp tính từ `apps/web/src/`. Mọi thứ xuất theo tên (named export).

### 3.1 `session/useSessionReady.ts`

```ts
useSessionReady(permission?: Permission | readonly Permission[]): {
  ready: boolean; userId: number | null; scopeGen: number;
}
```

- `ready` đúng khi đủ cả: `status === 'authenticated'`, `me !== null`, `!me.must_change_password`, `!isLoggingOut`, `!isRevalidating`, và có quyền. Mảng quyền nghĩa là **một trong các quyền** (vd `['team.view', 'team.manage']` theo Q4).
- Không truyền quyền nghĩa là chỉ cần phiên sẵn sàng, dùng cho các ngoại lệ API có sẵn (`GET /catalog/:group`, `GET /stations`).
- `scopeGen` là `getScopeGeneration()` đọc lúc render, chỉ dùng để chụp lúc phát lệnh. Khi so thì gọi lại `getScopeGeneration()`.

### 3.2 `queries/scoped-query.ts` – `useScopedQuery`

```ts
useScopedQuery<T>(opts: {
  queryKey: readonly unknown[];          // theo K7, phần tử thứ 3 là userId
  permission?: Permission | readonly Permission[];
  queryFn: (signal: AbortSignal) => Promise<T>;
  enabled?: boolean;                     // mặc định true
}): UseQueryResult<T, Error>
```

- `enabled` thực tế là `enabled && ready`. Thiếu quyền thì **không phát GET**, kể cả khi người gọi không truyền `enabled` (Q4).
- Trước và sau khi gọi `queryFn`, nếu `signal.aborted` hoặc thế hệ đã đổi thì ném `AbortError`. Kết quả cũ không bao giờ vào cache của phạm vi mới. Đây là mẫu `useGetSettings` (`queries/settings.ts:56–69`) đưa lên khung.
- Khóa vẫn do từng nhóm khai ở đối tượng `<nhóm>Keys` như hiện nay. Khung **không** dựng khóa thay, để giữ nguyên các nhánh K7 đã có.

### 3.3 `queries/scoped-write.ts` – lõi ghi

Lõi là hàm thuần `runScopedWrite`, kiểm thử được mà không cần React. Hook `useScopedWrite` chỉ bọc lại nó cùng `useSession` và `useQueryClient`. Hook cũ đang dùng `useMutation` (`queries/settings.ts`) **giữ nguyên `useMutation` và `mutationKey`**, chỉ thay thân `mutationFn` bằng lời gọi `runScopedWrite`, vì `usePendingCatalogGroups` (`queries/settings.ts:120–125`) đọc lệnh đang chờ theo `mutationKey`. Kết quả `error` thì `mutationFn` ném lại nguyên lỗi, để giữ kiểu `SettingsWriteResult` hiện có.

```ts
type ScopedWriteResult<T> =
  | { status: 'succeeded'; data: T }
  | { status: 'error'; error: unknown }
  | { status: 'session_refresh_failed'; data: T; error: unknown }
  | { status: 'stale' }
  | { status: 'busy' };

interface ScopedWriteOptions<T> {
  lockId?: string;                        // vd 'teams', 'users:reset-password'. Bỏ trống: không khóa
  request: (ctx: { assertScope(): void }) => Promise<T>;
  cancelKeys: readonly (readonly unknown[])[];
  invalidateKeys: readonly (readonly unknown[])[];
  refreshSession?: 'never' | 'always' | ((data: T) => boolean);   // mặc định 'never'
}
```

Thứ tự bắt buộc, giữ đúng như `queries/stations.ts:149–225` hiện nay:

1. Phiên chưa sẵn sàng, hoặc thế hệ lúc gọi khác thế hệ đã chụp → `stale`, **0 yêu cầu**.
2. Có `lockId` thì lấy khóa `${userId}:${scopeGen}:${lockId}` trong kho module. Đã có người giữ → `busy`, 0 yêu cầu. Khóa luôn được trả trong `finally`. Màn mới **bắt buộc** có `lockId`. Hook danh mục, cấu hình khi chuyển thì **không** thêm khóa (để không đổi hành vi, trang đã chặn bấm lặp bằng `submittingRef`). Trạm giữ khóa như hiện nay.
3. Gọi `request(ctx)`. Lỗi: thế hệ đã đổi thì `stale`, còn lại thì `error`. **Không tự gửi lại.**
4. Ghi nhiều bước (vd 7B: `POST /teams` rồi `PUT /teams/:id`) viết trong cùng một `request`, gọi `ctx.assertScope()` sau mỗi `await`. `assertScope` ném lỗi riêng `StaleScopeError` khi thế hệ đổi, lõi đổi lỗi này thành `stale`, nên bước sau không được gửi. Bước trước đã thành công mà bước sau lỗi thì màn tự xử lý theo bảng trạng thái của task. Lõi trả `error` kèm nguyên lỗi, màn đọc phần đã tạo từ biến của chính nó.
5. Thành công mà thế hệ đã đổi → `stale`, không làm mới, không cập nhật giao diện.
6. Nếu cần đọc lại phiên (`'always'` hoặc hàm trả `true`): `await refreshSession({ broadcast: true })`. Ném lỗi trong cùng thế hệ → `session_refresh_failed` (kèm `data`), **chưa làm mới**. Trả `null`, buộc đổi mật khẩu hoặc thế hệ đổi → `stale`.
7. `await cancelQueries` cho từng khóa trong `cancelKeys`, kiểm lại thế hệ.
8. `invalidateQueries` cho từng khóa trong `invalidateKeys` (không chờ), trả `succeeded`.

Các phần đi kèm:

- `retrySessionRefresh(lockId)`: chỉ chạy lại bước 6–8, dùng khóa riêng. Không gửi lại lệnh ghi (08-S4, mẫu `queries/stations.ts:237–303`).
- Trạng thái đồng bộ theo khóa: `idle | writing | refreshing_session | session_refresh_failed | awaiting_reload`, đọc qua `useSyncExternalStore`. Màn dùng trạng thái này để khóa nút và hiện thông báo theo bảng trạng thái chung. Kiểu dữ liệu tổng quát theo `T`, như `StationSyncState`.
- `clearScopedWriteState()` xóa toàn bộ khóa và trạng thái. `SessionProvider.clearScope` gọi hàm này **thay cho** `clearStationSyncState()` (`session/SessionProvider.tsx:202`).
- Rời màn khi đang ghi thì lõi vẫn chạy hết bước 8, vì khóa nằm ở module, không ở component. Đây là dòng "Rời màn rồi ghi thành công" của bảng trạng thái chung.

### 3.4 `queries/settled-query.ts` – `readSettledQuery`

`readSettledQuery<T>(queryClient, queryKey): T | null` trả dữ liệu chỉ khi truy vấn ở `success`, `fetchStatus === 'idle'` và chưa bị đánh dấu cũ (`isInvalidated === false`). Ngược lại trả `null`. Màn gọi ngay trước khi ghi dựa trên dữ liệu đã tải. Nhận `null` thì không gửi gì (vd 7B: chưa có `members` đúng nhóm thì 0 PUT). Mẫu: kế hoạch 1.4, mục "Mẫu ghi bất đồng bộ".

### 3.5 `i18n/form-errors.ts` – `mapApiErrorToForm`

```ts
mapApiErrorToForm(t, error, opts?: { codeToField?: Record<string, string> }):
  { fieldErrors: Record<string, string>; general: string | null }
```

- Dựa trên `extractFieldErrors` (`details.field`, `details.issues[].path`). `codeToField` gắn mã không có `details.field` vào một ô cố định (vd `STATION_CYCLE` → `parent_id`, `ADMIN_REQUIRES_ALL_STATIONS` → `all_stations`).
- Không có ô thì về `general`, dịch qua `translateApiError`. Mã lạ dùng `errors:UNKNOWN`. **Không in `details`, `message` hay id** (K10).
- Lỗi kiểm ở giao diện (trước khi gửi) vẫn để ở tệp ngôn ngữ của từng màn, không gộp vào `errors:`.

### 3.6 Thành phần giao diện – `components/admin/`

| Thành phần | Việc | Bắt buộc |
|---|---|---|
| `AdminAlert` | Một khối thông báo theo token `alert-danger`, `alert-warning`, `alert-success`. Thay 5 bản chép tay hiện có ở màn mới | Không dùng `color="red"` |
| `ListStates` | Chọn `LoadingState`, `ErrorState` (thử lại), `EmptyState` (xóa lọc nếu đang lọc) hoặc nội dung | Dùng 3 thành phần có sẵn, không viết lại |
| `ResponsiveRecords` | Từ 48em trở lên là bảng có tiêu đề ghim. Dưới 48em là thẻ xếp dọc. Cột khai một lần `{ key, header, render, mobile: 'title' \| 'meta' \| 'hidden' }`, thao tác dòng khai một lần | Vùng bấm dùng token `touch-target`, cấm viết cứng `48px` |
| `FormModalShell` | Hộp sửa: tiêu đề, `AdminAlert` lỗi chung, nút Lưu và Hủy ở chân hộp, khóa đóng khi đang lưu. Dưới 48em hiện toàn màn hình, nút lưu và ô cuối không bị che | Màn đặt `key` theo bản ghi, state khởi tạo một lần, **không** đồng bộ bản nháp từ truy vấn bằng `useEffect` |

**Quy tắc bản nháp:** mở hộp sửa thì chụp dữ liệu gốc bằng `readSettledQuery`. Chưa có dữ liệu thì khóa nút sửa. Đổi bản ghi A → B thì `key` đổi, hộp dựng lại. Tải nền không ghi đè bản nháp. Mẫu: `StationFormModal.tsx:91–106,416–427`.

### 3.7 Trợ giúp kiểm thử – `apps/web/test/helpers/`

- `session.ts`: `makeMe(overrides)`, `renderWithSession(ui, { me, permissions, scopeGen })`, cùng cách đổi thế hệ trong kiểm thử để giả lập đổi phạm vi.
- `media.ts`: `mockDesktop()`, `mockMobile()`.
- `query.ts`: `createTestQueryClient()`, `hookWrapper(queryClient)`.
- Giữ nguyên và dùng tiếp: `deferred.ts`, `safe-expect.ts`, `k7.ts`, `e2e/helpers-core.ts`, `e2e/helpers.ts`.
- Tệp kiểm thử cũ không bắt buộc chuyển sang helper mới.

## 4. Cách một màn mới dùng khung

Theo quy ước tệp Task 6–14. Ví dụ AD-06:

1. `queries/teams.ts`: khai `teamsKeys` và `TEAM_INVALIDATION_KEYS` (danh sách tiền tố theo bảng trạng thái của task). Viết `useListTeams` bằng `useScopedQuery` với `permission: ['team.view', 'team.manage']`. Viết hook ghi bằng `useScopedWrite` với `lockId: 'teams'` và `refreshSession: (team) => <đổi nhóm của mình>`.
2. `pages/teams/TeamsPage.tsx`: `ListStates` + `ResponsiveRecords`, cùng `ListPreferences` nếu task có bộ cột.
3. `pages/teams/TeamFormModal.tsx`: `FormModalShell`. Lỗi đi qua `mapApiErrorToForm` với `codeToField` của task.
4. Kiểm thử của màn chỉ kiểm phần riêng: body, nguồn chọn, mã lỗi riêng, bố cục. Các nhánh `stale`, `busy`, đọc lại phiên, rời màn đã do kiểm thử của khung bao. Màn chỉ cần **một ca nối** cho mỗi lệnh ghi, chứng minh màn dùng đúng `lockId`, `cancelKeys`, `invalidateKeys` và cách đọc lại phiên.

## 5. Bảng tiêu chí đạt cho việc dựng khung

Viết kiểm thử trước. Mỗi dòng có bằng chứng đỏ theo `AGENTS.md` mục 6.

| ID | Ca bắt buộc | Khẳng định bắt buộc | Tầng kiểm/helper | Đối chứng phải đỏ |
|---|---|---|---|---|
| KC-1 | `useSessionReady` với từng điều kiện sai, quyền đơn và mảng quyền | Mỗi điều kiện sai làm `ready = false`. Mảng quyền đạt khi có một quyền | Vitest hook | Bỏ một điều kiện hoặc đòi đủ cả mảng quyền |
| KC-2 | `useScopedQuery` thiếu quyền, không truyền `enabled` | 0 GET | Vitest, đếm gọi | Bỏ kiểm quyền khi `enabled` mặc định |
| KC-3 | Đổi thế hệ khi GET đang chờ (`createDeferred`) | Kết quả cũ không vào cache. Khóa phạm vi mới không có dữ liệu cũ | Vitest, `getQueryData` | Bỏ kiểm thế hệ sau `await` |
| KC-4 | `runScopedWrite`: phiên chưa sẵn sàng, thế hệ lệch lúc gọi | `stale`, 0 yêu cầu | Vitest | Bỏ kiểm trước khi gửi |
| KC-5 | Gọi hai lần liền cùng `lockId`; khác `lockId` | Lần hai `busy`, đúng 1 yêu cầu. Khác `lockId` thì cả hai chạy | Vitest `createDeferred` | Bỏ khóa hoặc khóa theo component |
| KC-6 | Lỗi cùng thế hệ, lỗi sau khi đổi thế hệ | `error` (nguyên lỗi) / `stale`. Khóa được trả trong cả hai ca | Vitest | Không trả khóa khi lỗi |
| KC-7 | Thành công, `refreshSession: 'never'` | Hủy đủ `cancelKeys` **trước** khi làm mới. Làm mới đúng `invalidateKeys`, không đụng nhánh khác | Vitest `expectK7Invalidated`, `expectK7Untouched` | Làm mới trước khi hủy hoặc làm mới thừa nhánh |
| KC-8 | `refreshSession: 'always'`, đọc phiên chờ (`createDeferred`) | Chưa làm mới khi phiên chưa về. Phiên về rồi mới hủy và làm mới | Vitest | Làm mới song song với đọc phiên |
| KC-9 | Đọc phiên ném lỗi cùng thế hệ, rồi `retrySessionRefresh` | `session_refresh_failed` kèm `data`, chưa làm mới. Thử lại chỉ gọi `/me`, không gửi lại lệnh ghi, xong thì làm mới | Vitest đếm yêu cầu | Thử lại gửi lại lệnh ghi |
| KC-10 | Đọc phiên trả `null` hoặc buộc đổi mật khẩu | `stale`, không làm mới | Vitest | Vẫn làm mới |
| KC-11 | Ghi hai bước, đổi thế hệ giữa hai bước | Bước hai không được gửi, kết quả `stale` | Vitest `createDeferred` | Bỏ `assertScope` |
| KC-12 | Rời màn (unmount) khi đang ghi, sau đó ghi thành công | Vẫn hủy và làm mới đủ khóa | Vitest | Làm mới trong callback của component |
| KC-13 | `clearScope` khi đang giữ khóa | Khóa và trạng thái bị xóa. Phạm vi mới ghi được ngay | Vitest | Không gọi `clearScopedWriteState` |
| KC-14 | `readSettledQuery` ở `pending`, đang tải nền, `error`, đã bị đánh dấu cũ, `success` | `null` ở bốn ca đầu, dữ liệu ở ca cuối | Vitest | Chỉ xét `status === 'success'` |
| KC-15 | `mapApiErrorToForm` có `details.field`, có `issues[].path`, có `codeToField`, mã lạ, lỗi có `details.user_id` | Đúng ô. Mã lạ ra `errors:UNKNOWN`. Không chuỗi nào chứa id hay `message` | Vitest `expectSafe` | In `details` hoặc bỏ `codeToField` |
| KC-16 | `FormModalShell`: bấm đóng, Esc và nút Hủy khi đang lưu | Không đóng. Hết lưu thì đóng được | Vitest | Cho đóng khi đang lưu |
| KC-17 | `ResponsiveRecords` ở desktop và điện thoại | Bảng ≥48em, thẻ dưới 48em. Cột `hidden` không hiện trên thẻ. Thao tác dòng có nhãn trợ năng song ngữ | Vitest `mockDesktop`, `mockMobile` | Hiện bảng trên điện thoại |
| KC-18 | `[Hồi quy]` Chuyển `queries/settings.ts` và lõi ghi `queries/stations.ts` | Mọi ca trong `station-mutations.test.tsx`, `StationsPage.test.tsx`, `CatalogPage.test.tsx`, `SettingsPage.test.tsx` xanh, **không sửa tệp kiểm thử nào**. `e2e:real` của trạm, danh mục, cấu hình xanh | Vitest, lệnh B | — |

Đo bố cục bằng e2e (`expectNoOverflowInPageAndDialogs`, `expectAllTouchTargets`) chuyển sang 7B, vì đến 7B mới có trang dùng `ResponsiveRecords` và `FormModalShell`.

## 6. Bẫy đã biết (từ các lượt soát 7A, Task 9)

- Kiểm thử "chặn trước HTTP" không được rút luôn quyền, phải giữ quyền mà chỉ đổi thế hệ, để phép so thế hệ được thử riêng (#103, bài học Task 9).
- Đợi `isMutating() === 0` và `fetchStatus === 'idle'` rồi mới kiểm cache. So bằng `getQueryData`, không chỉ so cờ `isInvalidated`.
- Không đọc trạng thái từ lần render cũ trong callback, luôn đọc `getScopeGeneration()` và `readSettledQuery` lúc gọi.
- Chuyển hook cũ sang khung không được đổi hành vi. Danh mục hiện **không** đọc lại phiên sau ghi, giữ `refreshSession: 'never'`. Trạm giữ `'always'`.
- `clearScope` xóa cả mutation cache (có từ trước, #136): khung không đổi điều này. Nếu cần giữ dấu lệnh ghi đang chờ qua đổi phạm vi thì ghi vào PR, không tự sửa.

## 7. Câu hỏi còn mở

Không có. Chỗ nào worker thấy khung không khớp với màn có sẵn thì dừng và hỏi, không tự mở rộng khung.
