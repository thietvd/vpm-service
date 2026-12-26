# Task 05 – Màn `EM-01` và chi tiết thư

**Đọc trước:** [phần chung](README.md) K7, K9, "Ràng buộc chung"; [khung-crud.md](../../../thiet-ke/giao-dien/khung-crud.md) §3, §4; `DESIGN.md`; mẫu `pages/customers/CustomersPage.tsx`, `CustomerDetailPage.tsx`, `e2e/real/customers.spec.ts`.

## Phạm vi

| Tệp | Việc |
|---|---|
| `packages/api-client/src/endpoints/mailbox.ts` (mới), `index.ts` | `listEmailMessages`, `getEmailMessage`, `getEmailSource` |
| `apps/web/src/queries/mailbox.ts` (mới) | Khóa và hook đọc |
| `apps/web/src/queries/preferences.ts`, `preferences.test.tsx` | `useListView` nhận thêm `'EM-01'`, `'EM-02'`; `Q5_ENUM_FILTER_KEYS` thêm `state`, `reason`, `lifecycle`. Thiếu thì bộ lọc lưu bị loại sạch mà không báo |
| `apps/web/src/queries/scoped-query.ts`, kiểm thử của nó | `UseScopedQueryOptions` thêm `gcTime?: number`, chuyển thẳng cho `useQuery`; không truyền thì như cũ. Đây là thay đổi khung duy nhất của task |
| `apps/web/test/build-no-mock.test.ts` | Bỏ `'/hop-thu'`, `'/emails'` khỏi `FORBIDDEN_STRINGS` và `LIVE_IN_DEMO` (bản thật nay có hai chuỗi này); thêm `mailbox.tsx` vào `REQUIRED_ROUTE_MODULES`. Các chuỗi cấm khác giữ nguyên |
| `apps/web/src/routes/management.test.tsx` | Thêm hai màn vào `EXPECTED_SCREENS` và thứ tự menu |
| `apps/web/e2e/real/phan-quyen-gd1.spec.ts`, `quan-tri-gd1.spec.ts` | Hai tệp khóa cứng menu của `ADMIN`, `COORD`: thêm nhãn "Hộp thư" (vi, en) |
| `apps/web/src/pages/mailbox/` (mới): `MailboxPage.tsx`, `EmailDetailPage.tsx`, `EmailSourcePanel.tsx`, `mailbox-columns.ts`, `mailbox-format.ts` | Hai màn |
| `apps/web/src/routes/management/mailbox.tsx` (mới) | `/hop-thu`, `/hop-thu/:id` |
| `apps/web/src/i18n/{vi,en}/mailbox.json` (mới), `nav.json`, `index.ts` | Chữ |
| `apps/web/e2e/real/mailbox.fixture.ts`, `mailbox.spec.ts` (mới), `route.spec.ts` | e2e; bỏ `/hop-thu` khỏi danh sách đường dẫn không có và `/api/v1/emails` khỏi `FORBIDDEN_REAL_API_PREFIXES` |

Không sửa: `pages/emails/**`, `queries/emails.ts`, `email.json`, `mock/**`, `routes/coord.tsx` (K9).

## Hợp đồng riêng

```ts
// queries/mailbox.ts
export const mailboxKeys = {
  list:   (userId: number | null, query?: Partial<ListEmailMessagesQuery>) => ['mailbox', 'list', userId, query ?? null] as const,
  detail: (userId: number | null, id: number | null) => ['mailbox', 'detail', userId, id] as const,
  source: (userId: number | null, id: number | null) => ['mailbox', 'source', userId, id] as const,
};
export function useListEmailMessages(query?: Partial<ListEmailMessagesQuery>, enabled?: boolean): UseQueryResult<Page<EmailListItemDto>, Error>;
export function useEmailMessage(id: number | null, enabled?: boolean): UseQueryResult<EmailDetailDto, Error>;
export function useEmailSource(id: number | null, enabled?: boolean): UseQueryResult<EmailSourceDto, Error>;   // gcTime: 0
```

Cả ba dùng `useScopedQuery`, quyền `email.handle`.

**Route:** `/hop-thu` (menu "Hộp thư", `order: 5`), `/hop-thu/:id`; đều cần `email.handle`.

Khóa chữ của menu và tiêu đề là `nav:mailbox`, `nav:mailboxDetail` (mới). `nav:inbox` là của bản mẫu, không dùng lại, không sửa.

**`MailboxPage`**
- Cột (`ListPreferences`, mã màn `EM-01`): Giờ nhận, Tiêu đề (tên thẻ trên điện thoại), Trạng thái kèm lý do, Mã sự cố, Bước, Máy (terminal và trạm), Người gửi (ẩn trên điện thoại). Trạng thái dùng màu như `EmailListPage` của bản mẫu, chép hàm vào `mailbox-format.ts`.
- Bộ lọc: trạng thái, lý do, ô tìm, từ ngày, đến ngày, và công tắc **"Thư TMS không khớp ticket"** gửi `lifecycle=TMS_KHONG_KHOP`. Đổi lọc thì về trang 1. Lọc lưu theo `useListPreferences`; **không lưu** ô tìm và ngày.
- Bấm dòng mở `/hop-thu/:id`; quay lại giữ bộ lọc, trang (`useListView('EM-01')`).
- `/hop-thu?state=<mã>` mở sẵn bộ lọc trạng thái (Task 08 dùng). Thứ tự ưu tiên lúc mở: `?state=` hợp lệ → bản nhớ của `useListView` → lọc đã lưu. Có `?state=` thì **chỉ** lọc theo nó, các ô khác về mặc định, và không ghi vào lọc đã lưu. Mã lạ thì bỏ qua. Người dùng đổi bộ lọc thì bỏ `?state=` khỏi địa chỉ (`replace`).

**`EmailDetailPage`**, từ trên xuống:

| Khối | Nội dung |
|---|---|
| Đầu trang | Tiêu đề, trạng thái, lý do, giờ nhận, người gửi, khách hàng; chỗ cho nút thao tác của Task 06 (`allowed_actions`), task này chưa hiện nút |
| Kết quả máy đọc | Mã sự cố, bước, giờ lỗi, mã máy, tên và địa chỉ máy, mô tả lỗi (giữ xuống dòng), tháp kèm ghi chú "suy luận", nhánh dự kiến, cảnh báo lặp, cờ cảnh báo. `parsed` null thì một câu theo `state`, gồm cả `HANG_DOI_TAY` với `LOI_HE_THONG` ("Hệ thống không đọc được thư này") |
| Máy | Máy hiệu lực và trạm; không có thì "Chưa khớp máy" |
| Liên hệ | Các dòng của ô `Contact` |
| Bản sửa của điều phối viên | Chỉ khi `manual` khác null: các trường đã sửa, người và giờ. `equipment_hidden` đúng → "Máy đã chọn thuộc trạm khác" |
| Đã bỏ qua | Chỉ khi `ignored` khác null: ghi chú, người, giờ |
| Xác thực, xử lý | SPF, DKIM, DMARC; số lần thử, mã lỗi cuối |
| Thư gốc | Nút "Xem thư gốc"; bấm mới gọi `/source` |

**`EmailSourcePanel`**: `text` → mỗi dòng một đoạn; `table` → bảng, dòng đầu là tiêu đề, cuộn ngang trong khung; `hidden_table` → "Đã ẩn một bảng ({{count}} dòng)". `truncated` → báo thư dài quá, chỉ hiện phần đầu. **Cấm** `dangerouslySetInnerHTML`; không tự biến chữ thành liên kết.

**Trạng thái đọc:** 403, 404 → `useDeniedQuery`: xóa dữ liệu đang hiện, báo không có quyền hoặc không tìm thấy. `useDeniedQuery` chỉ lo đúng một khóa, nên chi tiết bị từ chối thì màn còn phải: tắt `enabled` của `useEmailSource`, đóng khung thư gốc và gọi `dropEmail(queryClient: QueryClient, userId: number | null, id: number): Promise<void>` trong `queries/mailbox.ts`. Hàm này `cancelQueries` rồi `removeQueries` (`exact: true`) **cả hai khóa** `detail` và `source` của thư; Task 06 dùng lại. Lỗi khác giữ nút thử lại. `source` lỗi không làm mất phần còn lại của trang.

## Tiêu chí đạt

| ID | Ca | Khẳng định | Tầng | Bỏ gì để đỏ |
|---|---|---|---|---|
| T05-01 | Không có `email.handle` | Không menu, vào thẳng thì "không có quyền", 0 GET | Vitest, e2e | Bỏ `ready` |
| T05-02 | Mỗi bộ lọc, công tắc TMS, xóa lọc | Đúng tham số gửi đi, về trang 1 | Vitest | Giữ trang cũ |
| T05-03 | Đổi phạm vi khi GET danh sách đang chờ, rồi thả | Dữ liệu cũ không hiện | Vitest `createDeferred` | Dùng `useQuery` thường |
| T05-04 | Đang xem chi tiết, tải lại nhận 404: (a) thư gốc đã hiện; (b) `GET /source` còn đang chờ, thả sau 404 | Nội dung và thư gốc biến mất khỏi màn và cache; phản hồi muộn không vào cache | Vitest | Giữ dữ liệu cũ |
| T05-05 | Mở chi tiết | 0 GET `/source` tới khi bấm nút; rời trang thì cache `source` bị xóa (`gcTime: 0` dọn bằng hẹn giờ nên ca phải `vi.waitFor`, không kiểm ngay sau `unmount`) | Vitest | Tải sẵn; bỏ `gcTime: 0` |
| T05-06 | `source` có chữ `<b>x</b>`, `https://example.com` | Hiện đúng ký tự, không có thẻ `b`, không có thẻ `a` | Vitest | Dùng `dangerouslySetInnerHTML` |
| T05-07 | `parsed` null với `MOI`, `LOI`, `BO_QUA`, `HANG_DOI_TAY`; thư gốc không có (`has_source` sai) | Câu đúng từng trạng thái; nút thư gốc không hiện | Vitest | – |
| T05-12 | `?state=LOI` khi đang có bản nhớ và lọc đã lưu khác; `?state=XYZ` | Chỉ gửi `state=LOI`, 0 lần ghi lọc đã lưu; như không có tham số | Vitest | Đảo thứ tự ưu tiên |
| T05-13 | Lưu lọc `state`, `reason`, `lifecycle` rồi mở lại màn | Thân `PUT /me/preferences` có đủ ba khóa; mở lại đúng lọc | Vitest | Bỏ khóa khỏi danh sách cho phép |
| T05-08 | API thật, 6 thư mẫu qua `seedEmails`, `COORD` theo trạm | Tập id trên màn khớp API (`expectUiIdsMatchApi`); mở chi tiết, xem thư gốc, không có `TOTAL CASH` | e2e | – |
| T05-09 | 390×844, 360×740 | Không tràn ngang; vùng bấm đủ 48×48 | e2e `[Bố cục]` | – |
| T05-10 | vi và en | Đủ khóa, không lộ mã thô như `KHONG_KHOP_MAU` | Vitest | Thiếu khóa |
| T05-11 | `[Hồi quy]` e2e bản mẫu (`trang-mau`, `dieu-phoi`, `luong-tron-ven`) | Xanh, không sửa | e2e | – |

## Bẫy

- Nội dung thư mẫu trong kiểm thử vẫn đi qua `expectSafe`; không chụp màn hình khi đỏ.
- `lifecycle`, `reason` là mã: mọi mã lạ hiện câu "Không rõ", không hiện mã.
- `collectManagementRoutes` tự nhặt tệp mới, không sửa `management.tsx`. Ở bản mẫu cả hai route `/hop-thu` cùng có mặt: màn mẫu phải vẫn thắng (T05-11). Không thắng thì `mailbox.tsx` xuất mảng rỗng khi `VITE_MOCK_API === '1'`.

## Bằng chứng trong PR

Dòng `FAIL` của T05-01 đến 06, 10, 12, 13; kết quả `pnpm --filter @vpm/web test:build`; ảnh hai màn ở 1440 và 390 với dữ liệu mẫu ẩn danh.
