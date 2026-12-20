# Khung màn quản trị dùng chung (khung CRUD) – `apps/web`

Chủ dự án duyệt hướng ngày 20/12/2026. Làm ở Task 7K của đợt 1.4, sau 7A và Task 9, trước 7B, 10, 11. Từ 7B, các màn danh sách và hộp sửa (AD-01, AD-06, CU-01, CU-02, SLA-01, SLA-02, EQ-01, EQ-02) dùng khung này. Căn cứ: kế hoạch `docs/plans/gd1/1-4-giao-dien-quan-tri.md`, gồm K1–K10, Q4, Q5, quy ước tệp Task 6–14, bảng trạng thái chung và mẫu ghi bất đồng bộ.

Khung **chỉ gom phần kỹ thuật lặp lại**: phiên sẵn sàng, đọc và ghi có kiểm thế hệ phạm vi, thứ tự đọc lại phiên, hủy GET và làm mới K7. Mọi quy tắc nghiệp vụ của từng màn vẫn ở lớp nghiệp vụ của màn đó: id đã tạo, tập thành viên, lượt chọn, mốc tải lại cây, ánh xạ lỗi theo dòng, bí mật. Khung **không làm giảm** bảng tiêu chí đạt hay bảng trạng thái của bất kỳ task nào.

## 1. Vì sao cần khung

Màn trạm (7A), danh mục và cấu hình (Task 9) cùng làm một việc theo vài cách khác nhau. Các lượt soát nhiều lần bắt cùng một loại lỗi.

| Phần lặp | Đang ở đâu (`apps/web/src`) | Khác nhau |
|---|---|---|
| Điều kiện phiên sẵn sàng | `queries/stations.ts:123–129`, `queries/settings.ts:48–54,78–84,134–140`, `queries/preferences.ts:229–234,398–404`, `pages/stations/StationsPage.tsx:289–295` | Cùng 5 vế. Có chỗ thêm quyền, có chỗ không (`useListCatalog` dựa vào route và ngoại lệ API) |
| Ghi có kiểm thế hệ: gửi, kiểm, hủy GET, kiểm, làm mới K7 | `queries/stations.ts:149–225`, `queries/settings.ts:77–113,133–169`, `queries/preferences.ts:278–351` | Chỉ trạm đọc lại phiên trước khi làm mới. Trạm khóa ở module theo thế hệ. Cấu hình, danh mục không khóa ở hook, trang chặn bấm lặp bằng `submittingRef`. Tùy chọn danh sách khóa theo `scopeSeq` và màn, ghi DTO vào cache trước khi làm mới |
| Kho khóa và người nghe ở module | `queries/stations.ts:58–89`, `queries/preferences.ts:58–87` | Gần như giống hệt |
| Bản nháp | Trạm: hộp sửa dựng lại theo `key`, state khởi tạo một lần (`pages/stations/StationFormModal.tsx:91–106,416–427`). Danh mục: `initializedSeqRef` theo lượt chọn nhóm (`pages/settings/CatalogPage.tsx:250–271`). Cấu hình: `initializedRef` sau mount (`pages/settings/SettingsPage.tsx:55–77`) | Cả ba đều chặn tải nền ghi đè, nhưng mỗi màn một cách |
| Lỗi API về ô | Trạm: `extractFieldErrors` (`i18n/api-error.ts:136–162`) cộng nhánh `STATION_CYCLE` (`StationFormModal.tsx:134–142`). Danh mục: ánh xạ theo dòng (`CatalogPage.tsx:457–483`) | Hai đường |
| Bảng trên máy tính, thẻ trên điện thoại | `CatalogPage.tsx:909–1194` (các ô lặp khoảng 50 dòng) | Trạm dùng token `touch-target`, danh mục viết cứng `48px` |
| Trợ giúp kiểm thử | `makeMe` lặp ở bốn tệp kiểm thử trạm và cài đặt. `mockDesktop`, `hookWrapper` lặp ở hai tệp cài đặt | — |

## 2. Phạm vi

- **Trong khung:** mục 3.1–3.7.
- **Không trong khung:** máy chủ, `@vpm/shared`, `@vpm/api-client`, hệ route và menu (Task 5), bộ cột và lọc (Task 6: `ListPreferences`, `useListPreferences`, Q5 giữ nguyên), cây trạm, các hook nguồn của Task 2 và 7A (`queries/org.ts`, `queries/customers.ts`). Không thêm thư viện (K1).
- **Chuyển mã cũ (bắt buộc, không đổi hành vi):** ba hook ghi và đọc `useGetSettings`, `useUpdateSettings`, `useUpsertCatalog` trong `queries/settings.ts` (giữ nguyên `usePendingCatalogGroups`). Mục 3.8 ghi hợp đồng tương thích.
- **Không chuyển trong 7K:** `queries/stations.ts` giữ nguyên toàn bộ (kho khóa, trạng thái, thử lại). Chủ dự án quyết ngày 20/12/2026 tách việc chuyển lõi trạm sang Task 7K-2, chưa lên lịch. Thiết kế dự kiến ghi ở phụ lục A.
- **Không sửa:** `queries/stations.ts`, trang `StationsPage`, `StationFormModal`, `CatalogPage`, `SettingsPage`, và **không sửa bất kỳ tệp kiểm thử cũ nào** trong 7K. Phần giao diện của khung (mục 3.6) dùng lần đầu ở 7B.

## 3. Các phần của khung

Đường dẫn tính từ `apps/web/src/`. Mọi hàm, hook, thành phần và kiểu props xuất theo tên. `session/useSessionReady.ts` là ngoại lệ có chủ ý của K1 (hook đặt cạnh `session/useSession.ts` vì chỉ đọc phiên).

### 3.1 `session/useSessionReady.ts`

```ts
useSessionReady(opts?: {
  permission?: Permission | readonly Permission[];   // mảng: có MỘT quyền là đạt
  extra?: boolean;                                   // điều kiện riêng của màn, mặc định true
}): { ready: boolean; userId: number | null }
```

- `ready` đúng khi đủ cả: `status === 'authenticated'`, `me !== null`, `!me.must_change_password`, `!isLoggingOut`, `!isRevalidating`, quyền (nếu có) và `extra`.
- Bỏ trống `permission` chỉ có nghĩa là "phiên sẵn sàng", **không** chứng minh người nội bộ hay phạm vi. Ngoại lệ API có điều kiện thêm (vd `GET /stations` cần người nội bộ trong phạm vi, `apps/api/src/modules/m1-platform/stations.service.ts:60–98`) thì màn truyền `extra`. Không suy điều kiện từ tên vai trò (K6).
- Quyền đọc nhóm dạng "một trong hai" (`['team.view', 'team.manage']`) khác quyền cho route, ứng viên và ghi (`team.manage`). Màn truyền đúng quyền cho từng việc.
- `isRevalidating` có thể bật khi dọn phạm vi, khi kiểm yêu cầu đổi mật khẩu hoặc khi thử lại phiên (`session/SessionProvider.tsx:196–206,391–399,542–545`). Muốn biết lần đọc phiên sau ghi đã xong thì chờ promise của `refreshSession()`, không dựa vào cờ này.

### 3.2 `queries/scoped-query.ts` – `useScopedQuery`

```ts
useScopedQuery<T>(opts: {
  queryKey: readonly unknown[];      // theo K7; khóa do <nhóm>Keys của từng nhóm khai
  ready: boolean;                    // từ useSessionReady của đúng quyền đọc
  queryFn: (signal: AbortSignal) => Promise<T>;
  enabled?: boolean;                 // mặc định true
}): UseQueryResult<T, Error>
```

- `enabled` thực tế là `enabled && ready`. Thiếu quyền thì không phát GET kể cả khi người gọi không truyền `enabled` (Q4).
- **Chặn ngay trước HTTP**, áp cả cho `refetch()`, `invalidateQueries`, tải trước: `queryFn` kiểm `ready` của lần render hiện hành và `getScopeGeneration()` so với thế hệ chụp lúc render. Sai một vế thì ném `AbortError`, **không gọi client**. Sau khi client trả về, kiểm `signal.aborted` và thế hệ lần nữa. Mọi đổi quyền hay trạm đều đổi thế hệ (`session/SessionProvider.tsx:195–206`), nên thế hệ chụp lúc render đủ chặn closure cũ.
- Không dùng `useScopedQuery` cho dữ liệu bí mật (BIOS, mật khẩu). Xem mục 3.7.

### 3.3 `queries/scoped-write.ts` – lõi ghi

```ts
interface ScopedWriteDeps {
  queryClient: QueryClient;
  getScopeGeneration: () => number;           // getter sống của SessionProvider
  isSessionReady: () => boolean;               // phiên sống sẵn sàng (không đăng xuất, không xác thực lại)
  refreshSession: () => Promise<MeDto | null>; // bọc refreshSession({ broadcast: true })
}

interface ScopedWriteOptions<T> {
  ready: boolean;                    // phiên sẵn sàng + quyền GHI, tính lúc phát lệnh
  userId: number | null;
  expectedScope: number;             // thế hệ của lệnh (xem dưới)
  lockId?: string;                   // có: khóa module + trạng thái đồng bộ; không: không khóa
  request: (ctx: { assertScope(): void }) => Promise<T>;
  refreshSession?: 'never' | 'always' | ((data: T) => boolean);  // mặc định 'never'
  cancelKeys: readonly (readonly unknown[])[];
  invalidateKeys: readonly (readonly unknown[])[];
}

type ScopedWriteResult<T> =
  | { status: 'succeeded'; data: T; writeCompletedAt: number }
  | { status: 'error'; error: unknown }
  | { status: 'session_refresh_failed'; data: T; error: unknown }
  | { status: 'stale' }
  | { status: 'busy' };

runScopedWrite<T>(deps: ScopedWriteDeps, opts: ScopedWriteOptions<T>): Promise<ScopedWriteResult<T>>
useScopedWrite(): { deps: ScopedWriteDeps; scopeGenAtRender: number }
retryScopedSessionRefresh(deps, opts: {
  ready: boolean; userId: number | null; expectedScope: number; lockId: string;
  cancelKeys: readonly (readonly unknown[])[]; invalidateKeys: readonly (readonly unknown[])[];
}): Promise<{ status: 'succeeded' } | { status: 'session_refresh_failed'; error: unknown } | { status: 'stale' } | { status: 'busy' }>
// nội bộ của scoped-write.ts, 7K không xuất:
runSessionRefreshTail(deps, opts: { expectedScope: number; cancelKeys; invalidateKeys; onPhase }):
  Promise<{ status: 'succeeded'; at: number } | { status: 'session_refresh_failed'; error: unknown } | { status: 'stale' }>   // bước 5–7, không khóa, không kho
acknowledgeScopedReload(userId, expectedScope, lockId): void
useScopedWriteState(userId, expectedScope, lockId): ScopedSyncState
clearScopedWriteState(): void
```

`runScopedWrite` không phụ thuộc React, kiểm thử được bằng hàm giả. **Nguồn `expectedScope`:** cấu hình và danh mục lấy từ `variables.expectedScope` như hiện nay (`queries/settings.ts:33–42`). Màn mới chụp `scopeGenAtRender` khi người dùng bấm, truyền vào lệnh. Không bao giờ thay bằng thế hệ của lần render mới nhất.

**Thứ tự bắt buộc** (mẫu: `queries/stations.ts:149–225` và `queries/settings.ts:77–113,133–169`). "Kiểm thế hệ" nghĩa là `getScopeGeneration() === expectedScope`.

1. `!ready` hoặc thế hệ lệch → `stale`, 0 yêu cầu.
2. Có `lockId`: lấy khóa `${userId}:${expectedScope}:${lockId}`. Đang có người giữ, hoặc trạng thái của khóa khác `idle` → `busy`, 0 yêu cầu (bảng chuyển trạng thái dưới). Lệnh mới không bao giờ xóa trạng thái của lệnh trước khi lệnh đó chưa hoàn tất K7. Trả khóa trong `finally`. Đặt trạng thái `writing`.
3. `await request(ctx)`. Ném lỗi: thế hệ lệch → `stale`, còn lại → `error` (nguyên lỗi), về `idle`, 0 đọc phiên, 0 hủy, 0 làm mới. Không tự gửi lại.
4. Ghi xong: chụp `writeCompletedAt = Date.now()` **ngay**, rồi kiểm thế hệ, lệch → `stale`.
5. Nếu cần đọc lại phiên: đặt `refreshing_session`, `await deps.refreshSession()`. Ném lỗi: thế hệ lệch → `stale`, cùng thế hệ → `session_refresh_failed` kèm `data`, đặt trạng thái `session_refresh_failed`, chưa làm mới. Trả `null`, buộc đổi mật khẩu hoặc thế hệ lệch → `stale`.
6. Lần lượt `await cancelQueries` từng khóa trong `cancelKeys`, **kiểm thế hệ sau mỗi lần**. Lệch thì dừng, không hủy khóa kế tiếp (tránh hủy GET của phiên mới), trả `stale`.
7. Có `lockId`: đặt `awaiting_reload` kèm `writeCompletedAt`. Gọi `invalidateQueries` từng khóa trong `invalidateKeys`, **không chờ**. Trả `succeeded`.

**Ghi nhiều bước** (vd 7B `POST /teams` rồi `PUT /teams/:id`) nằm trong một `request`. Sau mỗi `await` gọi `ctx.assertScope()`. Hàm này ném `StaleScopeError` khi thế hệ lệch, lõi đổi thành `stale` và bước sau không được gửi. **Khi bước trước đã ghi thành công mà bước sau lỗi trong cùng thế hệ, `request` không được ném**. Nó phải trả kết quả "thành công một phần" do lớp nghiệp vụ định nghĩa (vd `{ kind: 'created_without_members', team, error }`). Như vậy lõi vẫn đọc lại phiên, hủy và làm mới K7 đúng một lần, kể cả khi màn đã đóng. Màn chỉ báo "đã tạo nhưng chưa thêm được" khi còn đúng lượt mở, và lần lưu sau chỉ gửi PUT theo id đã tạo. Chỉ khi bước đầu tiên lỗi thì `request` mới ném.

**Trạng thái đồng bộ** (chỉ khi có `lockId`): `idle | writing | refreshing_session | session_refresh_failed | awaiting_reload`. Kho module chỉ giữ **phase và `writeCompletedAt`**, không giữ `data` hay cấu hình. Lớp nghiệp vụ luôn biết `cancelKeys`, `invalidateKeys` của mình nên tự truyền lại khi thử lại. Màn đọc qua `useScopedWriteState` (`useSyncExternalStore`). Thoát `awaiting_reload` chỉ bằng `acknowledgeScopedReload`, do lớp nghiệp vụ gọi khi đã thấy dữ liệu mới thật (vd: GET thành công, không đang tải, chưa bị đánh dấu cũ, `dataUpdatedAt > writeCompletedAt`, như `pages/stations/StationsPage.tsx:300–338`). Màn phải kiểm điều kiện này **cả lúc mount**, để người rời màn rồi quay lại vẫn thoát được pha chờ. GET sau ghi lỗi thì giữ `awaiting_reload`, màn báo "đã lưu, chưa tải lại được" và chỉ cho thử lại GET đó.

**Bảng chuyển trạng thái của một khóa** (`userId:expectedScope:lockId`, màn mới). Ô ghi kết quả trả về và pha sau đó. "0 gọi" nghĩa là không gửi lệnh ghi, không gọi `/me`, không hủy, không làm mới.

| Pha hiện tại | `runScopedWrite` cùng khóa | `retryScopedSessionRefresh` | `acknowledgeScopedReload` | `clearScopedWriteState` (đổi phạm vi) |
|---|---|---|---|---|
| `idle` | Chạy bước 3–7 → `writing` → … | `stale`, 0 gọi, giữ `idle` | Không đổi | `idle` |
| `writing` | `busy`, 0 gọi | `busy`, 0 gọi | Không đổi | Xóa. Lệnh đang chạy trả `stale` ở bước kế, không dựng lại trạng thái |
| `refreshing_session` | `busy`, 0 gọi | `busy`, 0 gọi | Không đổi | Như trên |
| `session_refresh_failed` | `busy`, 0 gọi | Chạy bước 5–7: thành công → `awaiting_reload` (mốc mới); lỗi cùng thế hệ → `session_refresh_failed` kèm lỗi; `null`, buộc đổi mật khẩu, thế hệ lệch → `stale`, về `idle` | Không đổi | Xóa |
| `awaiting_reload` | `busy`, 0 gọi | `busy`, 0 gọi, giữ pha và mốc | → `idle` | Xóa |

Không có khóa thử lại riêng. Lần thử lại đặt `refreshing_session` **đồng bộ** ngay sau phép kiểm đầu vào, trước khi chờ `/me`. Vì vậy lần gọi thứ hai, kể cả từ hook khác, luôn thấy pha này và trả `busy`. Mọi chặn trùng đều theo pha ở bảng trên.

**Thử lại đọc phiên:** `retryScopedSessionRefresh` nhận đủ `ready`, `userId`, `expectedScope`, `lockId` và các khóa. Thứ tự: (a) `!ready` hoặc thế hệ lệch → `stale`, **0 lần gọi `/me`**; (b) đọc pha của **đúng** khóa ghi đó và làm theo cột thử lại của bảng trên. Chỉ từ `session_refresh_failed` mới đi tiếp, và đặt ngay `refreshing_session` (không có `await` nào giữa đọc pha và đặt pha); (c) chạy `runSessionRefreshTail` (bước 5–7) với khóa do người gọi truyền, kèm một `onPhase` nội bộ. Callback này ghi pha vào đúng khóa **đồng bộ, sau phép kiểm thế hệ của phần đuôi**: `session_refresh_failed` khi đọc phiên lỗi cùng thế hệ, `awaiting_reload` kèm `at` (mốc mới lấy ngay sau vòng hủy, như `queries/stations.ts:283–296`) **trước** lần `invalidateQueries` đầu tiên, `idle` khi `/me` trả `null` hoặc buộc đổi mật khẩu. Sau `await` của phần đuôi **không ghi pha nữa**. Thế hệ đã đổi thì trả `stale`, giữ nguyên kho đã dọn. **Không gửi lại lệnh ghi** (08-S4). Lỗi GET dữ liệu sau khi đã làm mới thì màn chỉ thử lại GET đó.

**Dọn khi đổi phạm vi:** `clearScopedWriteState()` xóa mọi khóa và trạng thái của kho lõi. `SessionProvider.clearScope` gọi thêm `clearScopedWriteState()` ngay cạnh lời gọi `clearStationSyncState()` hiện có, **giữ nguyên** lời gọi đó (`session/SessionProvider.tsx:18,202`). Lệnh cũ hoàn tất muộn không được dựng lại trạng thái (bước 3–6 đã trả `stale`).

**Rời màn khi đang ghi:** lõi là promise độc lập với component, vẫn chạy hết bước 7. Mọi hủy và làm mới nằm trong lõi, không nằm trong callback của component.

### 3.4 `queries/settled-query.ts` – `readSettledQuery`

`readSettledQuery<T>(queryClient, queryKey): T | undefined` trả dữ liệu khi truy vấn có `status === 'success'`, `fetchStatus === 'idle'`, không `isInvalidated` và có `data !== undefined`. Các ca khác trả `undefined`.

- Đây là **điều kiện tối thiểu** cho lệnh ghi thay cả tập (vd PUT thay toàn bộ thành viên). Nó không xác minh đúng bản ghi: lớp nghiệp vụ vẫn tìm đúng id trong dữ liệu, kiểm trường cần có (vd `members` có thật, phân biệt chưa tải với `[]` có chủ ý) và đối chiếu lượt chọn hiện hành.
- Chặn bảo thủ: dữ liệu bị đánh dấu cũ thì khóa lưu và có đường tải lại đúng quyền để mở khóa.
- **Không** dùng cho ô tham chiếu bị khóa vì thiếu quyền: theo Q4, lưu trường khác không cần GET nguồn đó.
- Không áp ngược cho các chỗ đang có cách kiểm riêng: `queries/preferences.ts:292–300`, `CatalogPage.tsx:492–525`, `SettingsPage.tsx:110–115`.

### 3.5 `i18n/form-errors.ts` – `mapApiErrorToForm`

```ts
mapApiErrorToForm(t, error, opts: {
  fields: readonly string[];               // các ô màn đang hiển thị
  codeToField?: Record<string, string>;    // mã không có details.field → ô cố định
}): { fieldErrors: Record<string, string>; general: string | null }
```

- Thứ tự: đường dẫn hợp lệ từ `details.field` hoặc `details.issues[].path` **có trong `fields`** → `codeToField` → `general`. Dựa trên `extractFieldErrors` và `translateApiError` (`i18n/api-error.ts:108–162`). 429 chờ khóa dùng đúng bản dịch hiện có (`i18n/api-error.ts:108–116`).
- Mã lạ ra `errors:UNKNOWN`. **Không in `details`, `message` hay id** (K10). Lỗi chỉ có `details.user_id` (vd 409 đổi nhóm) về `general`.
- Màn lưu **lỗi gốc** và gọi lại hàm khi đổi ngôn ngữ, không lưu chuỗi đã dịch.
- Lỗi theo dòng (danh mục) và lỗi kiểm ở giao diện vẫn do từng màn xử lý.

### 3.6 Thành phần giao diện – `components/admin/`

Mỗi thành phần một tệp `PascalCase.tsx`, xuất cả kiểu props. Chữ hiển thị do màn truyền vào **đã dịch**, trừ các khóa chung đã có: `common:close`, `common:retry`, `common:clearFilters`. 7K không thêm khóa vào `i18n/*/common.json`.

| Tệp | Việc | Bắt buộc |
|---|---|---|
| `AdminAlert.tsx` | Khối thông báo theo token `alert-danger`, `alert-warning`, `alert-success` (`theme/tokens.gen.ts`) | Không dùng `color="red"` |
| `ListStates.tsx` | Chọn `LoadingState`, `ErrorState` (thử lại), `EmptyState` (nút xóa lọc khi đang lọc) hoặc nội dung. Khi lỗi mà còn dữ liệu cũ, chỉ hiện dữ liệu kèm `AdminAlert` nếu màn truyền `keepStaleData={true}`. Mặc định là không | Dùng ba thành phần có sẵn trong `components/`. Màn chỉ được giữ dữ liệu cũ khi còn quyền, còn đúng phạm vi và lỗi không phải 401, 403 hay 404. Gặp 403/404 thì màn xóa dữ liệu khỏi cache (`removeQueries` đúng khóa) và giao diện, chặn phản hồi muộn dựng lại nó, trước khi chuyển cho `ListStates` (vd EQ-02 liên hệ máy ra ngoài phạm vi, Task 13) |
| `ResponsiveRecords.tsx` | Từ 48em trở lên là bảng có tiêu đề ghim. Dưới 48em là thẻ xếp dọc. Cột khai một lần `{ key, header, render, mobile: 'title' \| 'meta' \| 'hidden' }`, thao tác dòng có nhãn trợ năng do màn truyền | Nhận danh sách cột **đang hiển thị** từ màn (đã qua `useListPreferences`). Không tự xử lý Q5. Vùng bấm dùng token `touch-target`, cấm viết cứng `48px` |
| `FormModalShell.tsx` | Hộp sửa: tiêu đề, `AdminAlert` lỗi chung, chân hộp có nút lưu và hủy (nhãn do màn truyền), chặn đóng khi đang lưu ở mọi đường (nút X, Esc, bấm nền, nút hủy). Dưới 48em hiện toàn màn hình, nút lưu và ô cuối không bị che | Màn đặt `key` theo bản ghi và lượt mở, state khởi tạo một lần, **không** đồng bộ bản nháp từ truy vấn bằng `useEffect` |

**Quy tắc bản nháp:** cho phép mở hộp và chọn bản ghi để tải chi tiết. **Khóa nút lưu** đến khi dữ liệu gốc đúng khóa, đúng id và đọc được qua `readSettledQuery`. Giữ bản gốc và bản nháp riêng. Callback của bản ghi A bị từ chối khi đang mở B, kể cả khi cache A còn tốt (so id và lượt mở). Tải nền không ghi đè bản nháp. Mẫu: `StationFormModal.tsx:91–106,416–427`.

### 3.7 Ranh giới bí mật (K10)

Khung **không bao giờ chở bí mật**. Áp cho mật khẩu tạm (Task 8: tạo người, cấp lại mật khẩu) và BIOS (Task 13).

- Kiểu `T` của `runScopedWrite` và dữ liệu của `useScopedQuery` **không được chứa bí mật**. Kho module của khung không giữ `data` (mục 3.3).
- Đường có bí mật gọi client trực tiếp trong `request`, tách bí mật ra ngay, trả `T` đã loại bí mật. Bí mật chỉ được giao cho đúng lượt mở còn sống (so id bản ghi, lượt mở và thế hệ) qua biến cục bộ của thành phần đang mở. Không đưa vào khóa, biến hay kết quả của Query/Mutation, kho module, closure thử lại, URL, storage hay log. Xóa khi đóng, đổi bản ghi, rời màn hoặc kết thúc phiên.
- Đọc BIOS là thao tác riêng theo quyền, không qua Query cache. Vẫn làm mới `equipment` và `audit` theo task.
- Giữ nguyên các ca 08-15, 08-21 và ca BIOS của Task 13. Khung có ca KC-19 chứng minh lõi không giữ `data`.

### 3.8 Hợp đồng tương thích khi chuyển mã cũ

| Hook | Giữ nguyên | Cách chuyển |
|---|---|---|
| `useGetSettings` | Khóa `settingsKeys.getSettings`, tham số `enabled`, quyền `settings.manage`, truyền `signal` | Thân dùng `useScopedQuery` |
| `useUpdateSettings` | `useMutation` **không** khai `mutationKey`. Biến `{ patch, expectedScope }`. Kiểu `SettingsWriteResult` (`succeeded` + `data` hoặc `stale`). Không khóa module, không đọc lại phiên | `mutationFn` gọi `runScopedWrite` không `lockId`, `refreshSession: 'never'`, hủy `['settings']`, làm mới `SETTINGS_INVALIDATION_KEYS`. Kết quả `error` thì ném lại nguyên lỗi |
| `useUpsertCatalog` | `useMutation` với `mutationKey` `['org','upsertCatalog']` và biến `{ group, input, expectedScope }`, vì `usePendingCatalogGroups` đọc `variables.group` theo khóa này (`queries/settings.ts:118–125`). Kiểu `SettingsWriteResult`. Không khóa module, không đọc lại phiên | `mutationFn` gọi `runScopedWrite` không `lockId`, `refreshSession: 'never'`, hủy `['org','listCatalog']`, làm mới `CATALOG_INVALIDATION_KEYS`. Kết quả `error` thì ném lại nguyên lỗi |

**Kiểm lại sau khi lõi trả kết quả (bổ sung 21/12/2026, theo mã đã gộp ở PR #140).** `useUpdateSettings` và `useUpsertCatalog` không chuyển thẳng kết quả của `runScopedWrite`. Sau `await runScopedWrite(...)`, **trước khi** đổi kết quả sang `SettingsWriteResult`, hai hook kiểm lại `deps.getScopeGeneration() !== expectedScope || !deps.isSessionReady()`. Lệch một trong hai thì trả `{ status: 'stale' }`, kể cả khi lõi trả `succeeded` hoặc `error`: không trả `data`, không ném lỗi (`queries/settings.ts:82–84`, `115–117`). Lý do: giữa lúc lõi kiểm lần cuối và lúc kết quả về tới hook, phạm vi có thể đã đổi hoặc phiên có thể đang đăng xuất hay xác thực lại. Khi đó màn của phiên cũ không được báo "đã lưu" hay lỗi. Ca kiểm: `queries/scoped-write.test.tsx` "R3: both adapters discard settled data and errors before mapping when scope or readiness changes".

- Đây là phần của hai hook này, **không** thuộc lõi `runScopedWrite`. Không xóa khi sửa hai hook, không chuyển vào lõi.
- **Hook ghi mới dùng khung (7B trở đi) chỉ kiểm lại thế hệ phạm vi**: sau `await runScopedWrite(...)` (hoặc `await retryScopedSessionRefresh(...)`), nếu `deps.getScopeGeneration() !== expectedScope` thì trả `{ status: 'stale' }`, bỏ `data` và `error`, không ném lỗi. **Không** kiểm `!deps.isSessionReady()` ở bước này. Lý do: hook có `lockId` có pha trong kho lõi (`awaiting_reload`, `session_refresh_failed`), mà kho không giữ `data` hay `error` (mục 3.3). Nếu trả `stale` khi phiên chỉ tạm `isLoggingOut`/`isRevalidating` trong **cùng** thế hệ, màn sẽ lệch pha với kho, nuốt kết quả "thành công một phần" (lần lưu sau gửi lại `POST` tạo trùng) và nuốt lỗi ghi cùng thế hệ (409/422/429). Chặn phiên chưa sẵn sàng trước HTTP và trước `/me` đã do lõi làm. Khi thế hệ đổi, `clearScopedWriteState()` đã dọn kho nên trả `stale` không lệch pha. Mỗi hook mới có một ca kiểm tương tự R3 cho nhánh đổi thế hệ, kèm bằng chứng đỏ khi bỏ bước kiểm. Hai hook settings giữ thêm vế `isSessionReady` vì không có `lockId`, không có pha.

## 4. Cách một màn mới dùng khung

Theo quy ước tệp Task 6–14. Ví dụ AD-06:

1. `queries/teams.ts`: khai `teamsKeys` và các danh sách tiền tố làm mới theo bảng trạng thái của 7B. `useListTeams` dùng `useScopedQuery` với `ready` từ `useSessionReady({ permission: ['team.view', 'team.manage'] })`. Hook ghi dùng `runScopedWrite` với `lockId: 'teams'`, quyền ghi `team.manage`, `refreshSession: (result) => <tư cách của me.id trong nhóm đích thay đổi>`. Kết quả thành công một phần định nghĩa ở đây.
2. `pages/teams/TeamsPage.tsx`: `useListPreferences` + `ListPreferences` (Task 6, bắt buộc cho mọi danh sách theo quy ước tệp). AD-06 có một bảng, bỏ `tableKey`, `allowedFilters: {}`, không lưu `station_id` vào `filters_json`. Cột tùy chọn chốt khi giao 7B. Sau đó `ListStates` + `ResponsiveRecords`.
3. `pages/teams/TeamFormModal.tsx`: `FormModalShell`, lỗi qua `mapApiErrorToForm`.
4. **Kiểm thử:** giữ **mọi** ca bắt buộc của bảng tiêu chí và bảng trạng thái của task. Ngoài ra, mỗi lệnh ghi có thêm một ca nối chứng minh màn truyền đúng `lockId`, quyền, `expectedScope`, `cancelKeys`, `invalidateKeys` và chính sách đọc lại phiên. Ca nối là phần bổ sung, không thay ca nào. Hook ghi cũng phải kiểm lại thế hệ phạm vi sau `await` lõi, kèm ca kiểm như R3 (cuối mục 3.8).

## 5. Bảng tiêu chí đạt cho Task 7K

Viết kiểm thử trước. Với KC-1–KC-17, KC-19 và KC-20: viết kiểm thử theo đúng giao diện gọi của mục 3, viết mã cho xanh, rồi bỏ riêng đúng điều kiện sản phẩm ghi ở cột cuối, chạy Vitest một tệp, dán dòng `FAIL` thật, khôi phục và chạy xanh. Lỗi import, thiếu module hay sửa kiểm thử không tính là bằng chứng đỏ. KC-18 là hồi quy, không đòi đỏ.

Mốc chờ chung: dùng `createDeferred`. Chờ tín hiệu yêu cầu đã bắt đầu, rồi chờ chính promise của lệnh và các GET liên quan về `idle`. So `getQueryData` với dữ liệu phân biệt được trước/sau và đếm số lần gọi, không chỉ đọc cờ `isInvalidated`.

| ID | Ca bắt buộc | Khẳng định bắt buộc | Tầng | Bỏ riêng điều kiện này thì phải đỏ |
|---|---|---|---|---|
| KC-1 | `useSessionReady`: từ phiên đúng, lần lượt đổi từng vế; không truyền quyền; quyền đơn; mảng chỉ có quyền thứ hai; không có quyền nào; `extra=false` | Mỗi vế sai làm `ready=false`. Mảng đạt khi có một quyền | Vitest hook | Từng vế; đổi `some` thành `every` |
| KC-2 | `useScopedQuery`: (a) thiếu quyền, `enabled` mặc định; (b) đủ quyền, `enabled=false`; (c) thiếu quyền rồi gọi `refetch()`; (d) đối chứng đủ quyền | (a), (b): `isEnabled === false` và truy vấn không tự bắt đầu tải (`fetchStatus` giữ `idle`, 0 lần gọi `queryFn`). (c): 0 lần gọi client. (d): đúng 1 lần | Vitest đếm gọi `queryFn` và client riêng | (a) bỏ `ready`, chỉ giữ `enabled`. (b) bỏ tùy chọn `enabled` của người gọi, chỉ giữ `ready`. (c) bỏ chặn quyền trong `queryFn` trước HTTP. Mỗi phép bỏ làm đỏ đúng ca của nó |
| KC-3 | Cùng khóa, cùng quyền, signal chưa hủy; đổi thế hệ (giữ quyền) sau khi GET bắt đầu, rồi thả kết quả. Tách thêm: GET lỗi muộn sau đổi thế hệ | Dữ liệu cũ không vào cache, lỗi cũ không hiện | Vitest `createDeferred`, `getQueryData` | So thế hệ sau `await` |
| KC-4 | `runScopedWrite`: `ready=false` cùng thế hệ; `ready=true` nhưng thế hệ lệch | `stale`, 0 yêu cầu | Vitest | Từng vế của bước 1 |
| KC-5 | Hai lần gọi cùng khóa từ **hai hook khác nhau** cùng client và phạm vi khi lệnh đầu còn chờ; khác `lockId`; lệnh đầu thành công rồi gọi lại trước và sau `acknowledgeScopedReload` | Lần hai `busy`, đúng 1 yêu cầu. Khác `lockId` cả hai chạy. Sau thành công: gọi lại trước xác nhận tải → `busy`; sau `acknowledgeScopedReload` → gửi được | Vitest `createDeferred` | (1) Chuyển **toàn bộ** trạng thái của khóa (cờ giữ khóa và pha) vào từng hook: hook B gửi yêu cầu thứ hai. (2) Bỏ riêng kiểm pha ở bước 2, giữ cờ khóa: lần gọi trước xác nhận tải được gửi |
| KC-6 | Lỗi cùng thế hệ; lỗi sau đổi thế hệ | Đúng đối tượng lỗi / `stale`. 0 đọc phiên, 0 hủy, 0 làm mới. Khóa cũ đã nhả | Vitest | `finally`; so thế hệ trong nhánh lỗi |
| KC-7 | Thành công, `'never'`: (a) giữ một GET cũ và promise hủy chưa xong; (b) hai tiền tố trong `cancelKeys`, giữ lần hủy thứ nhất, đổi thế hệ rồi thả | (a) Chưa làm mới khi hủy chưa xong. Hủy đúng `cancelKeys`. Làm mới đúng `invalidateKeys`, nhánh khác nguyên. Thả GET cũ sau GET mới thì dữ liệu cuối là bản mới. (b) `stale`, 0 lần hủy tiền tố thứ hai, 0 lần làm mới | Vitest `getQueryData`, `expectK7Invalidated`, `expectK7Untouched` | (a) `await` của bước 6, thứ tự hủy/làm mới, một tiền tố; (b) dời phép kiểm thế hệ ra sau cả vòng hủy |
| KC-8 | `'always'` và hàm trả `true`/`false`; `/me` giữ chờ | Khi `/me` chờ: 0 hủy, 0 làm mới. Thả ra mới hủy rồi làm mới. Hàm trả `false` thì không gọi `/me` | Vitest `createDeferred` | `await` của bước 5; nhánh hàm |
| KC-9 | `/me` ném lỗi cùng thế hệ, remount, rồi `retryScopedSessionRefresh` (gọi kép; lỗi rồi thành công) | `session_refresh_failed`, chưa làm mới. Trong lúc lần thử đầu chờ `/me`: pha là `refreshing_session`, lần gọi thứ hai `busy`. Thử lại chỉ gọi `/me`, 0 lần gửi lại lệnh ghi; gọi kép chỉ một `/me`; thành công thì làm mới đúng tiền tố | Vitest đếm yêu cầu, đọc `useScopedWriteState` | (1) Bỏ riêng bước đặt `refreshing_session` trên đường thử lại: lần gọi thứ hai cũng gọi `/me`. (2) Dùng khóa cố định thay cho khóa người gọi truyền: sai tiền tố làm mới |
| KC-10 | `/me` trả `null`; buộc đổi mật khẩu; phiên hợp lệ nhưng thế hệ lệch; `/me` ném sau khi thế hệ lệch | `stale`, 0 hủy, 0 làm mới | Vitest | Từng điều kiện của bước 5 |
| KC-11 | Ghi hai bước, `request` của kiểm thử gọi `ctx.assertScope()`, đổi thế hệ giữa hai bước | Bước hai 0 lần gửi, `stale` | Vitest đếm bước hai | Biến thân `assertScope` của **sản phẩm** thành không làm gì |
| KC-12 | Bước hai lỗi cùng thế hệ, `request` của kiểm thử trả kết quả một phần (không ném) | Kết quả `succeeded` mang đúng dữ liệu một phần. Lõi đọc phiên (nếu có), hủy và làm mới **đúng một lần** | Vitest đếm hủy, làm mới | Bỏ lời gọi làm mới chung ở bước 7. Ở 7B có thêm đối chứng riêng: đổi nhánh xử lý lỗi PUT thật thành ném lỗi thì K7 và lần lưu kế tiếp phải đỏ |
| KC-13 | Rời màn sau khi yêu cầu đã gửi, giữ provider và client, rồi ghi thành công | Vẫn hủy và làm mới đủ khóa. Quay lại thấy dữ liệu mới | Vitest | Đưa làm mới vào callback chỉ chạy khi còn mount |
| KC-14 | `SessionProvider` thật, `clearScope` khi đang giữ khóa; dựng lại cùng id; lệnh cũ hoàn tất muộn | Khóa và trạng thái bị xóa **trước** khi thả yêu cầu cũ. Phạm vi mới ghi được ngay. Lệnh cũ không dựng lại trạng thái | Vitest, theo mẫu `StationsPage.test.tsx:937–999` | Lời gọi `clearScopedWriteState` trong provider |
| KC-15 | `readSettledQuery` với trạng thái dựng độc lập bằng `setQueryData` và `setState`: success + idle + chưa đánh dấu; success + đang tải nền; success + idle + đã đánh dấu; tạm dừng; **lỗi + idle + chưa đánh dấu + còn dữ liệu**; success với `data` là `undefined`; không có khóa | Dữ liệu ở ca đầu, `undefined` ở các ca còn lại | Vitest | Mỗi điều kiện có một ca chỉ nó chặn: `status` (ca lỗi còn dữ liệu), `fetchStatus`, `isInvalidated`, `data !== undefined`. Không đòi đỏ cho phép kiểm thừa có đầu ra tương đương |
| KC-16 | `mapApiErrorToForm`: `details.field` có trong `fields`; đường dẫn có chỉ số; đường dẫn không có trong `fields`; `codeToField`; mã lạ; 429 chờ khóa; 409 chỉ có `details.user_id`; đổi vi ↔ en | Đúng ô hoặc `general`. Không chuỗi nào chứa id hay `message` | Vitest `expectSafe` | Lọc theo `fields`; `codeToField`; gán mọi 409 vào một ô |
| KC-17 | `FormModalShell` khi đang lưu: nút X, Esc, bấm nền, nút hủy; hết lưu thì thử lại. `ResponsiveRecords` với media query thật ngay dưới và đúng 48em; cột `hidden`; nhãn thao tác vi/en. `ListStates` lỗi khi còn dữ liệu với `keepStaleData` đúng và sai; xóa lọc; thử lại | Đếm `onClose` từng đường. Bảng từ 48em, thẻ dưới 48em. Cột ẩn không có trên thẻ. `keepStaleData=false` (mặc định): không có dòng dữ liệu cũ nào trong DOM | Vitest | Chặn từng đường đóng; ngưỡng 48em; mặc định của `keepStaleData` |
| KC-18 | `[Hồi quy]` Sau khi chuyển ba hook `settings.ts` và thêm lời gọi dọn vào `SessionProvider` | Mọi ca của `station-mutations.test.tsx`, `StationsPage.test.tsx`, `CatalogPage.test.tsx`, `SettingsPage.test.tsx` xanh, **bốn tệp nguyên vẹn**. `e2e:real` trạm, danh mục, cấu hình xanh trong lệnh B. Diff cho thấy ba hook đã gọi khung, không còn đường cũ song song, `queries/stations.ts` không đổi | Vitest, lệnh B | — |
| KC-19 | Lõi với `T` chứa dấu kiểm tự dựng: đang chờ, sau thành công, sau lỗi đọc phiên, sau `clearScopedWriteState` | Kho module và trạng thái đồng bộ không chứa dấu kiểm | Vitest `expectSafe` câu cố định, không đổ kho ra khi đỏ | Lưu `data` vào trạng thái |
| KC-20 | Bảng chuyển trạng thái: (a) khóa A ở `session_refresh_failed`, `ready=true`, getter giả tăng thế hệ **mà chưa dọn** A, rồi gọi callback thử lại của A; (b) đang có lần thử lại chờ `/me`, gọi ghi cùng khóa; (c) ghi A thành công, `/me` lỗi, thử lại thành công, GET còn chờ, rồi gọi thử lại lần nữa và gọi ghi B; (d) thử lại ở pha `idle` | (a) `stale`, 0 lần gọi `/me` (đếm ngay khi gọi), pha của A không đổi. (b) Ghi `busy`; thử lại xong thì làm mới đúng một lần. (c) Ngay khi vào `invalidateQueries` lần đầu của lần thử lại thành công: pha đã là `awaiting_reload` với mốc mới. Thử lại lần hai `busy`, 0 lần gọi thêm `/me`, 0 hủy, 0 làm mới, pha và mốc giữ nguyên; ghi B `busy` đến khi `acknowledgeScopedReload`. (d) `stale`, 0 gọi | Vitest | (a) Bỏ kiểm thế hệ đầu vào: phát sinh `/me`. (b) Bỏ kiểm pha ở bước 2 của ghi. (c) Cho thử lại ở `awaiting_reload`; dời ghi pha xuống sau `await runSessionRefreshTail(...)`. (d) Cho thử lại từ `idle`. KC-14 kiểm dọn thật |

Đo bố cục bằng e2e (`expectNoOverflowInPageAndDialogs`, `expectInViewport`, `expectAllTouchTargets`) làm ở 7B, vì đến đó mới có trang dùng `ResponsiveRecords` và `FormModalShell`.

**Vị trí kiểm thử:** ca có DOM hoặc React đặt trong `src/**/*.test.tsx` cạnh tệp được kiểm. `vitest.config.ts` không thu `test/helpers/*.test.tsx`. Trợ giúp mới đặt ở `apps/web/test/helpers/`:

- `session.ts`: `makeMe(overrides)`. Tách hai loại: wrapper giả điều khiển `getScopeGeneration` cho ca lõi, và provider thật dùng client chung (`session/SessionProvider.tsx:17,203–205`) cho KC-14. Khi kiểm `clearScope`, quan sát đúng client mà provider xóa.
- `media.ts`: `mockMediaWidth(widthEm)` dựa trên media query thật, không trả cứng một giá trị.
- `query.ts`: `createTestQueryClient()`, `hookWrapper(queryClient)`. Dùng `createElement` nếu cần dựng provider trong tệp `.ts`.
- Khôi phục mock và gọi `clearScopedWriteState()` giữa các ca.
- Tiếp tục dùng `deferred.ts`, `safe-expect.ts`, `k7.ts`, `e2e/helpers-core.ts`. Không sửa tệp kiểm thử cũ.

## 6. Bẫy đã biết (từ các lượt soát 7A, Task 9 và lượt soát thiết kế này)

- Ca "chặn trước HTTP" phải giữ quyền mà chỉ đổi thế hệ, để phép so thế hệ được thử riêng.
- Không chỉ so cờ `isInvalidated`. So `getQueryData` và số lần gọi.
- Không đọc trạng thái từ lần render cũ trong callback. Luôn đọc `getScopeGeneration()` lúc gọi và `readSettledQuery` ngay trước khi ghi.
- Chuyển hook cũ không được đổi hành vi: danh mục, cấu hình không đọc lại phiên và không khóa ở hook. 7K không đụng `queries/stations.ts`.
- Đổi trạm hoặc khách hàng trên form **không đổi thế hệ phiên**. Xóa lựa chọn, danh sách và lỗi cũ ngay khi đổi, đối chiếu id cha và lượt chọn trước khi áp kết quả là việc của màn (7B, 08-S2), khung không tự làm.
- Chỉ đổi `team_id` của chính mình có thể không làm tăng thế hệ phiên. 7B phải tự so tư cách của `me.id` trước và sau với nhóm đích để quyết định đọc lại phiên.
- `clearScope` xóa cả mutation cache (có từ trước, #136). Khung không đổi điều này.

## 7. Câu hỏi còn mở

Không có quyết định nghiệp vụ mới. Chỗ nào worker thấy khung không khớp với màn có sẵn thì dừng và hỏi, không tự mở rộng khung hay sửa trang cũ.

## Phụ lục A. Task 7K-2 – chuyển lõi trạm (chưa lên lịch, 7K không làm)

Ghi lại thiết kế đã qua soát để dùng khi làm 7K-2. Khi lên lịch, trưởng nhóm đối chiếu lại với mã lúc đó trước khi giao.

- **Thêm vào `ScopedWriteOptions<T>`:** `onPhase?: (e: { phase: ScopedSyncPhase; data?: T; at?: number; error?: unknown }) => void`. Xuất thêm `runSessionRefreshTail` và `registerScopedWriteCleanup(fn)`. `clearScopedWriteState()` gọi các hàm dọn đã đăng ký. `queries/stations.ts` đăng ký `clearStationSyncState` khi nạp tệp, `SessionProvider` chỉ còn gọi `clearScopedWriteState()`.
- Có `onPhase` thì lõi gọi nó **đồng bộ** tại mỗi điểm đổi pha, **sau** phép kiểm thế hệ của bước đó, dù có `lockId` hay không: `refreshing_session` kèm `data` (bước 5, trước khi chờ `/me`); `session_refresh_failed` kèm `data` và `error` (đọc phiên lỗi cùng thế hệ); `awaiting_reload` kèm `data` và `at` **bắt buộc** (bước 7, luôn **trước** các lời gọi làm mới); `idle` khi kết thúc ở nhánh khác. `at` là `writeCompletedAt` ở lần ghi đầu. Trong `runSessionRefreshTail` không có `data`, còn `at` là mốc mới lấy ngay sau vòng hủy (như `queries/stations.ts:283–296`). Lõi chỉ chuyển tiếp các giá trị này, không lưu `data` hay `error` vào kho.

**Hợp đồng tương thích của trạm:**

| Hook | Giữ nguyên | Cách chuyển |
|---|---|---|
| `useStationMutations` | Mọi export của `queries/stations.ts:9–56,106–114`: `STATION_INVALIDATION_KEYS`, `invalidateAfterStationWrite`, `StationSyncState` (kể cả tên phase `awaiting_tree_reload` và trường `station`), `StationWriteResult`, `StationSessionRetryResult`, `StationMutationsState`, `clearStationSyncState`. **Giữ nguyên kho khóa và trạng thái riêng của trạm** (`queries/stations.ts:58–112`), cờ `isSaving`, `isRetryingSession`, snapshot ổn định. Giữ nguyên hành vi thử lại hiện nay, kể cả nhánh không có trạm đã lưu (`queries/stations.ts:237–303`). `acknowledgeTreeReloaded` chỉ xóa phase chờ | Trạm **không dùng kho lõi** (không truyền `lockId`), nên không chịu bảng chuyển trạng thái của màn mới. Cả `runScopedWrite` và `runSessionRefreshTail` nhận `expectedScope: capturedScopeGen` chụp ở lần render tạo callback (`queries/stations.ts:119–121`), chỉ dùng getter hiện hành để đối chiếu. Callback cũ trả `stale`, 0 yêu cầu trên cả hai đường (`queries/stations.ts:149–153,237–240`). `executeWrite` giữ bước khóa và đặt `writing` của mình, phần còn lại gọi `runScopedWrite` với `refreshSession: 'always'`, hủy `listStationsPrefix()`, làm mới 8 tiền tố, và `onPhase` để đặt `refreshing_session` (kèm `station` lấy từ `data`), `session_refresh_failed` (kèm `station`, `error`), `awaiting_tree_reload` (kèm `station`, `at`) vào kho của trạm đúng thời điểm như hiện nay. Khi thử lại, lớp trạm tự giữ `station` đã lưu, nhận `at` mới từ `runSessionRefreshTail`. `retrySessionRefresh` giữ logic chọn trạm đã lưu và pha, phần đọc phiên, hủy, làm mới gọi `runSessionRefreshTail`. `clearStationSyncState` giữ nguyên và được đăng ký làm hàm dọn |

Các tệp kiểm thử cũ còn gọi `clearStationSyncState` (`pages/stations/StationsPage.test.tsx`, `pages/stations/station-mutations.test.tsx`) nên tên này phải còn chạy đúng.

**Ca bổ sung của 7K-2:** `clearScope` thật khi kho trạm đang giữ `station`, dựng lại cùng id và cùng số thế hệ → kho trạm trống (đối chứng: bỏ đăng ký hàm dọn, theo mẫu `StationsPage.test.tsx:937–999`). Bốn tệp kiểm thử của KC-18 vẫn nguyên vẹn và xanh.
