# Task 10 – Kiểm phiên bản khi sửa nhóm KTV và trạm

**Đọc trước:** [phần chung](README.md); đặc tả 6.2 đoạn "Phiên bản bản ghi", FR-M1-04, FR-M1-11; #134, #153; `apps/api/src/common/record-version.ts`; `apps/api/test/helpers/record-version.ts`; `apps/web/src/pages/customers/` (`CustomerFormModal.tsx`, `WriteFeedback.tsx`, `useRecordModal.ts`). Đối chiếu mã ở `3c19f5e`.

**Chốt 28/12/2026:** hai người cùng sửa một nhóm hoặc một trạm thì người lưu sau nhận `409 STALE_VERSION`, giữ phần đang nhập, như màn Khách hàng.

**Hiện trạng:** mọi lệnh ghi nhóm, trạm, người dùng đều xếp hàng qua khóa `RBAC_ADMIN` (`runAdminTx`), nên không có đua ghi thật và cây trạm không thể thành vòng do đua. Lỗi thật là **ghi đè bằng bản cũ**: `PUT` gửi cả bản ghi (nhóm gửi cả `member_ids`), người lưu sau xóa thay đổi của người lưu trước.

## Phạm vi

Một PR, vì API bắt buộc `base_version` thì web phải đổi cùng lúc. Chủ dự án duyệt (đặc tả, migration).

| Phần | Tệp |
|---|---|
| CSDL | `m1-platform/schema.ts`; migration mới và `meta/`; `apps/api/test/contracts/migrations.lock.json` |
| API | `m1-platform/{teams,stations,users}.service.ts`, `m1-platform/core/audit-diff.ts` |
| Hợp đồng | `packages/shared/src/schemas/{teams,stations}.ts` |
| Web | `pages/teams/{TeamsPage,TeamFormModal}.tsx`, `pages/stations/{StationsPage,StationFormModal}.tsx`, `queries/teams.ts`, `mock/db/seed.ts`, `mock/db/store.ts` (tăng `MOCK_DB_VERSION` thêm 1, để trình duyệt đang giữ dữ liệu mẫu cũ thiếu `version` nạp lại) |
| Tài liệu | Đặc tả 6.2, 9.1, lịch sử sửa |
| Kiểm thử | Mục "Kiểm thử phải sửa theo" và các ca T10 |

**Không làm:** `PUT /me` nhận `base_version`; `base_version` cho `POST`; tự ghép hai bản sửa; đổi luật thành viên, trưởng nhóm, mã lỗi cũ; đổi `scoped-write.ts` hay lõi ghi của `queries/stations.ts`; đổi màn Người dùng.

## Hợp đồng riêng

**CSDL:** `team.version`, `station.version`: `integer NOT NULL DEFAULT 1`, ràng buộc `team_version_check`, `station_version_check` (`>= 1`), như `0014_record_versions.sql`. Lấy số migration kế tiếp **lúc làm** (0020, 0021 đã giữ cho đợt 2.3 Task 02, 04). Sinh lại nếu `dev` có migration mới trước khi gộp.

**Kiểu dùng chung**
- `TeamDto`, `StationDto`: thêm `version: number`.
- `updateTeamSchema`, `updateStationSchema`: thêm `base_version: baseVersionSchema` (đã có, dùng như `updateRoleSchema`). Schema tạo mới giữ nguyên, tự từ chối khóa lạ.
- `UpdateTeamInput`, `UpdateStationInput` vì thế bắt buộc `base_version`.

**API:** `GET`, `POST`, `PUT` của `/teams`, `/stations` trả `version`. Lệch thì `409 STALE_VERSION`, `details` chỉ có `current_version`, không ghi gì.

| Thứ tự kiểm | `PUT /teams/{id}` | `PUT /stations/{id}` |
|---|---|---|
| 1 | Đăng nhập, quyền, thân (400) | Như bên trái, thêm 403 `WEB_SESSION_REQUIRED` với phiên `APP` |
| 2 | Không có hoặc ngoài phạm vi: 404 | Như bên trái |
| 3 | **Phiên bản: 409 `STALE_VERSION`** | **Như bên trái** |
| 4 | Trưởng nhóm 422 → phạm vi thành viên 422 → thành viên ở nhóm khác đang hoạt động 409 `CONFLICT` | Chọn chính nó làm cha 422 → trạm cha không có hoặc ngoài phạm vi 404 → thành vòng 422; chuyển lên gốc khi không có mọi trạm 403 |
| 5 | Không đổi: trả bản hiện tại, không tăng | Như bên trái |

Vị trí chèn: ngay sau đoạn trả 404 của mỗi hàm `update`. `teams.service.ts` có bước đọc trước khi khóa (`resolveExtraUserIds`); bước đó không ném lỗi nghiệp vụ nên giữ nguyên.

**Khi nào phiên bản tăng (đúng 1 cho mỗi lệnh, kèm `updated_at`, `updated_by`)**

| Lệnh | Bản ghi tăng |
|---|---|
| `PUT /teams/{id}` đổi tên, trưởng nhóm, trạng thái **hoặc chỉ đổi thành viên** | Nhóm đó. Hiện chỉ ghi `team` khi `teamFieldsChanged`, phải bỏ điều kiện này |
| `PUT /teams/{id}` thêm người đang ở nhóm khác **đã ngừng** | Cả nhóm kia, một lần dù lấy nhiều người |
| `PUT /users/{id}` đổi `team_id` | Nhóm cũ và nhóm mới (cái nào khác `null`) |
| `POST /users` có `team_id` | Nhóm đó |
| `PUT /users/{id}` không đổi `team_id`; đổi tên thành viên hay trưởng nhóm | Không nhóm nào |
| `PUT /stations/{id}` có đổi | Trạm đó, không tăng trạm cha, trạm con |

- Ba dòng giữa là hệ quả của quyết định 28/12: màn Người dùng cũng đổi được thành viên nhóm, bỏ qua thì người đang mở màn Nhóm vẫn ghi đè. Phiên bản của **người dùng** tăng như hiện nay, không đổi.
- Tăng bằng `version + 1` trong SQL, cùng giao dịch, sau khi mọi kiểm tra đạt. Người dùng ghi trước, nhóm sau, giữ thứ tự khóa ghi ở `caller-verification.service.ts`.
- Nhật ký: thêm `team`, `station` vào `ENTITIES_WITHOUT_VERSION_AUDIT`. Nhóm bị tăng kéo theo không thêm dòng nhật ký; dòng `team_id` của người dùng đã ghi.

**Đặc tả (nội dung sửa ở 6.2)**
- "bảy loại" thành **chín loại**, thêm `station`, `team`; câu "Sáu loại còn lại không nhận `null`" thành tám.
- Câu cuối về hai API không nhận phiên bản: chỉ còn `PUT /me`.
- "Khi nào tăng": thêm nội dung bảng trên. "Nhật ký": thêm hai loại mới.
- 9.1 không phải đổi nếu câu về 409 vẫn đúng; đọc lại rồi ghi kết luận vào PR. Thêm một dòng lịch sử sửa.

## Web

Dùng lại `isStaleVersionError`, `useLatestRecord`, `ConflictAlert` và chữ `customers:sync.*`. Không thêm chữ mới (mọi tệp ngôn ngữ nạp sẵn ở `i18n/index.ts`). Không chuyển hai màn sang `useRecordModal`: chúng có khóa riêng đang chạy tốt.

**Prop mới** của `TeamFormModal` và `StationFormModal`:

```ts
conflict: (LatestRecord<TeamDto> & { reload: () => void }) | null; // StationDto ở màn Trạm
onLatestLoaded: (record: TeamDto) => void;
```

Bản gốc của hộp là state (`base`), khởi tạo từ bản chốt lúc mở. `base_version` lấy từ `base.version`, **không** lấy từ `settledTeam` hay danh sách đang hiện: danh sách tải lại nền có phiên bản mới, gửi phiên bản đó cùng nháp cũ là ghi đè im lặng.

| Trạng thái hộp sửa | Nháp | Nút Lưu | Hiện |
|---|---|---|---|
| Bình thường | Sửa được | Như hiện nay | – |
| 409 `STALE_VERSION`, đang tải bản mới | Giữ nguyên | Khóa | `ConflictAlert`, nút "Tải bản mới" bị khóa |
| Đã có bản mới | Giữ nguyên | Khóa | Nút "Tải bản mới" |
| Tải bản mới lỗi, mất mạng, 5xx | Giữ nguyên | Khóa | Nút "Tải lại", chỉ gọi `GET` |
| Bản ghi không còn trong danh sách | Giữ nguyên | Khóa | Câu "không còn trong danh sách", nút Hủy đổi chữ thành "Đóng" |
| Bấm "Tải bản mới" | Thay bằng bản mới, `base` là bản mới, xóa lỗi ô | Mở | Cảnh báo mất |
| `GET` danh sách trả 403, 404 | Màn Nhóm đóng hộp như hiện nay. Màn Trạm coi như tải lỗi | | |
| 409 `CONFLICT` hoặc lỗi khác | Giữ nguyên | Mở | Như hiện nay |

Lỗi là `STALE_VERSION` thì **không** đặt `submitError`, chỉ bật xung đột; nếu không hộp hiện hai cảnh báo cùng lúc. `ConflictAlert` đặt ở chỗ đang hiện lỗi gửi của từng hộp.

**Màn Nhóm**, ba đường gửi `PUT`:

| Đường | `base_version` | Khi `STALE_VERSION` |
|---|---|---|
| Sửa nhóm | `base.version` | Bảng trên |
| `create` trong `queries/teams.ts` (POST rồi PUT thành viên) | `created.version` | Vẫn trả `created_without_members`; `TeamsPage` thấy lỗi là `STALE_VERSION` thì vào thẳng trạng thái xung đột |
| `continue-members` | `partialCreatedTeam.version` | Bảng trên. "Tải bản mới" đặt `partialCreatedTeam` là bản mới và thay cả nháp |

- `beforeTeam` gửi kèm phải là `base` sau khi tải bản mới, để `hasOwnTeamRelationChanged` so đúng.
- Đường sửa và `continue-members`: `TeamsPage` gọi `invalidateQueries({ queryKey, exact: true })` **trước** khi bật xung đột, như `useRecordModal`. Lõi ghi không làm mới danh sách khi lỗi, nên thiếu bước này thì `useLatestRecord` trả ngay bản cũ trong cache. Đường `create` không gọi: lõi ghi đã làm mới.
- Trong `TeamFormBody`, hai chỗ giữ trưởng nhóm và thành viên không có trong danh sách ứng viên đang hỏi `baseTeam`, vốn là `null` ở `continue-members`. Đổi sang `partialCreatedTeam ?? base`, nếu không người vừa được thêm ở bản mới bị cắt mất khi lưu.
- Tải bản mới không đổi `key` của `TeamFormBody`.
- Đang xung đột thì không hiện thêm cảnh báo `membersNotReady`, và `handleModalSubmit` cũng phải tự chặn, không chỉ khóa nút.
- Nguồn bản mới: `modalTarget.listQueryKey` khi sửa; `teamsQueryKey` khi tiếp tục thêm thành viên.

**Màn Trạm**
- Khi `STALE_VERSION`: `StationsPage` tự `invalidateQueries` với `listStationsPrefix()`. Lõi ghi về `idle` khi lỗi và không làm mới danh sách.
- Lúc đang ghi, truy vấn danh sách bị tắt (`treeQueryEnabled`), nên đánh dấu cũ ngay khi lệnh ghi trả về có thể chưa kích `GET`; `GET` chạy khi truy vấn bật lại. Ca T10-13 phải thấy `GET` thật được gọi.
- Danh sách trạm cha trong hộp dựng từ `editingStation`: sau "Tải bản mới" phải dựng từ `base` mới.

## Kiểm thử phải sửa theo

Các ca đang gọi `PUT` không có `base_version` sẽ ra 400. Các tệp dựng `TeamDto`, `StationDto` giả mà `pnpm typecheck` báo thiếu `version` cũng sửa, kể cả ngoài bảng. Sửa bằng phiên bản đọc từ phản hồi trước đó hoặc `versionOf`, **không** viết cứng số khi ca có nhiều lần ghi.

| Nhóm | Tệp |
|---|---|
| API | `m1/`: `teams`, `stations`, `station-tree-lock`, `app-session-admin-boundary`, `audit`, `record-version` (`putTeam`); `users` không phải sửa: ca đếm câu khóa nhóm chỉ bắt câu có `from "team"`, câu `update "team"` không dính; `m5/email-actions` |
| Migration | `record-version-migration.test.ts`: thêm khối cho migration mới, theo khối 0015 |
| Gói | `packages/shared/test/record-version.test.ts` (thêm hai loại vào `UPDATE_CASES`, `CREATE_CASES`); `packages/api-client/test/teams.test.ts` |
| Web đơn vị | `StationsPage.test.tsx`, `station-mutations.test.tsx`, `TeamsPage.test.tsx`, `queries/teams.test.tsx`, `users/temp-password.test.tsx`, `EquipmentFormModal.test.tsx`; `test/helpers/{equipment,users-form,users-tab}.tsx` |
| e2e thật | `teams.fixture.ts` (`updateTeamViaApi` nhận `base_version` bắt buộc), `teams.spec.ts`, và fixture khác mà typecheck báo |

Ca nào kiểm lỗi nghiệp vụ (422, `CONFLICT`) phải gửi phiên bản **đúng**, nếu không ca vẫn đỏ hoặc xanh nhầm vì 409. `07B-7` giữ nguyên mã `CONFLICT`: phiên kia sửa nhóm 1, phiên bản nhóm 2 không đổi.

## Tiêu chí đạt

`VersionedTable` và `TABLES` trong `helpers/record-version.ts` thêm `team`, `station`; hai loại vào `CASES` của `record-version.e2e.test.ts`.

| ID | Ca | Khẳng định | Làm sai gì để đỏ |
|---|---|---|---|
| T10-01 | Migration trên dữ liệu có sẵn | Dòng cũ thành 1, cột khác không đổi; `NOT NULL`, mặc định 1, `CHECK >= 1` | Bỏ `CHECK` |
| T10-02 | `checkVersionLifecycle`, `checkUnchangedPut`, `checkVersionNotAudited` cho `team`, `station` | Như V-A1, V-A2, V-A9; `GET` danh sách trả `version`, gồm cả người xem theo phạm vi trạm (câu SQL viết tay ở `listForUser`) | Bỏ `assertBaseVersion`; bỏ tên khỏi `ENTITIES_WITHOUT_VERSION_AUDIT`; bỏ `s.version` khỏi câu SQL |
| T10-03 | PostgreSQL: `checkConcurrentPuts` cho hai loại, hai phiên khác nhau | Một 200, một 409; dữ liệu là của người thắng | Bỏ `assertBaseVersion` |
| T10-04 | A và B mở nhóm ở phiên bản 1; A thêm KTV 1; B gửi thêm KTV 2 với bản cũ | B nhận 409, `current_version` 2; nhóm có đúng KTV 1; `team_id`, phiên bản KTV 2 không đổi; không thêm nhật ký | Chỉ tăng khi `teamFieldsChanged` |
| T10-05 | Nhóm X đang mở; `PUT /users/{id}` chuyển một người vào X, rồi ra khỏi X | Mỗi lần X tăng 1; bản cũ của X bị 409; `PUT /users/{id}` đổi tên không tăng X | Bỏ phần tăng ở `users.service.ts`, bỏ riêng nhóm cũ, rồi bỏ riêng nhóm mới |
| T10-06 | `POST /users` có `team_id` | Nhóm tăng 1 | Bỏ phần tăng khi tạo |
| T10-07 | `PUT /teams/A` lấy hai người từ nhóm B đã ngừng | A tăng 1, B tăng **đúng 1**; người dùng mỗi người tăng 1 | Bỏ phần tăng nhóm kia; tăng theo từng người |
| T10-08 | Thứ tự kiểm, phiên bản cũ | Ngoài phạm vi: 404 không có `details`. Trong phạm vi, kèm lần lượt trưởng nhóm sai, thành viên ngoài phạm vi, thành viên ở nhóm khác, trạm cha là chính nó: đều 409 `STALE_VERSION`; phiên bản đúng thì ra mã nghiệp vụ cũ | Chuyển kiểm phiên bản xuống sau quy tắc nghiệp vụ; lên trước 404 |
| T10-09 | Lệnh ghi nhóm lỗi 422, `CONFLICT` | Không phiên bản nào tăng, kể cả nhóm kia | Tăng trước khi kiểm |
| T10-10 | Web, hộp Nhóm: danh sách tải lại nền ra phiên bản 2 khi hộp mở ở phiên bản 1 | `PUT` gửi `base_version` 1 | Lấy phiên bản từ `settledTeam` |
| T10-11 | Web, hộp Nhóm nhận `STALE_VERSION` | Tên, trưởng nhóm, thành viên, trạng thái trong nháp giữ nguyên; Lưu bị khóa; đúng một `GET` danh sách. Bấm "Tải bản mới" thì cả bốn ô theo bản mới, lưu lại gửi `base_version` 2 | Bỏ `invalidateQueries`; dựng lại hộp khi xung đột; không thay `base` |
| T10-12 | Web, tạo nhóm: `PUT` thành viên trong `create` gửi `created.version`; hỏng do mạng rồi có người sửa nhóm; bấm lưu tiếp | `continue-members` gửi phiên bản lúc tạo, nhận 409, vào xung đột, "Tải bản mới" rồi lưu được. Không gọi `POST` lần hai. Bản mới có trưởng nhóm và một thành viên không nằm trong danh sách ứng viên đã tải: lưu lại vẫn gửi đủ | Không cập nhật `partialCreatedTeam` |
| T10-13 | Web, hộp Trạm: như T10-10, T10-11 với đủ sáu trường | Như trên; danh sách trạm cha dựng theo bản mới | Bỏ `invalidateQueries`; bỏ thay `base` |
| T10-14 | Web, cả hai màn: `GET` sau xung đột lỗi 500; bản ghi biến mất; phản hồi muộn sau khi đóng hộp và mở hộp khác | Lỗi: nút "Tải lại" chỉ gọi `GET`. Mất: chỉ đóng được. Muộn: hộp đang mở không bị báo xung đột | Bỏ kiểm lượt mở |
| T10-15 | `[Hồi quy]` 409 `CONFLICT` | Hiện lỗi cũ, không hiện `ConflictAlert`, Lưu vẫn bấm được. Ngược lại, `STALE_VERSION` chỉ hiện `ConflictAlert` | – |
| T10-16 | e2e thật, hai phiên cùng mở một nhóm, tiếng Việt và Anh, 1440×900 và 390×844 | Phiên sau thấy cảnh báo, máy chủ giữ thành viên của phiên trước; tải bản mới, thêm người, lưu được, nhóm có cả hai | – |

## Bẫy
- Hai yêu cầu cùng một phiên tự xếp hàng ở dòng `user_session` nên ca đồng thời xanh giả. Dùng hai phiên (`loginFresh`).
- `PUT /teams` chỉ đổi thành viên hiện không ghi bảng `team`. Quên bỏ điều kiện này thì T10-02 vẫn xanh vì nó đổi tên; T10-04 mới bắt được.
- `StationRow`, `toStationDto` và câu `SELECT` viết tay đi cùng nhau. Người xem toàn bộ trạm đi đường khác, nên kiểm cả hai loại người.
- Màn Trạm không có số thứ tự lượt mở như màn Nhóm: phản hồi muộn của hộp đã đóng đặt lỗi lên hộp đang mở. Xung đột phải gắn với đúng lượt mở; `getTargetKey` theo id không phân biệt đóng rồi mở lại cùng trạm.
- `errorOf` chỉ biết một số nhóm mã, mã lạ thành `(unknown code)`: thêm `M1_STATION_ERROR_CODES`, `M1_TEAM_ERROR_CODES` vào `PRINTABLE_CODES` cho T10-08.
- Không in tên người, tài khoản khi ca đỏ: dùng `errorOf`, `expectSafe`, `expectExactIdSet`.

- `useLatestRecord` trả `failed` khi truy vấn đang bị tắt và `reload` khi đó không làm gì. Màn Trạm tắt truy vấn lúc đang ghi hoặc đang kiểm lại phiên: không đặt trạng thái xung đột trước khi lõi ghi về `idle`.
- Câu tăng phiên bản nhóm kia trong `PUT /teams` lọc theo **tập** `team_id` cũ của `toAdd`, bỏ `null` và chính nhóm đang sửa.

## Bằng chứng trong PR
Dòng `FAIL` thật của T10-02 đến T10-14 theo cột cuối; T10-03 chạy trên PostgreSQL (job `api-postgres`); kết luận về đặc tả 9.1; ảnh hộp Nhóm và hộp Trạm lúc xung đột ở hai khổ, hai ngôn ngữ. Ghi `Closes #134`: mục kiểm vòng cha–con của issue đã được khóa `RBAC_ADMIN` và ca có sẵn ở `stations.e2e.test.ts` che.

**Hoàn tác:** quay lại PR. Cột mới có mặc định nên bản cũ vẫn chạy với CSDL đã nâng cấp; không cần gỡ cột.
