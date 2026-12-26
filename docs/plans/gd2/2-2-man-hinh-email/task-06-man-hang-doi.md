# Task 06 – Màn `EM-02` và ba thao tác

**Đọc trước:** [phần chung](README.md) K4, K5; [Task 03](task-03-api-xu-ly.md); [khung-crud.md](../../../thiet-ke/giao-dien/khung-crud.md) §3.3–3.6; mẫu `pages/customers/{useRecordModal,CustomerFormModal,WriteFeedback}`, `queries/customers.ts`; `api/stale-version.ts`.

## Phạm vi

| Tệp | Việc |
|---|---|
| `packages/api-client/src/endpoints/mailbox.ts` | `listEmailQueue`, `updateEmailManual`, `ignoreEmail`, `reprocessEmail` |
| `apps/web/src/queries/mailbox.ts` | `useListEmailQueue`, `useEmailActions` |
| `apps/web/src/pages/mailbox/`: `EmailQueuePage.tsx`, `EmailManualModal.tsx`, `EmailIgnoreModal.tsx`, `EmailActionBar.tsx`, `EmailEquipmentPicker.tsx`, `manual-form.ts` (mới); `EmailDetailPage.tsx` | Màn và hộp |
| `routes/management/mailbox.tsx`, `routes/management.test.tsx`, `e2e/real/phan-quyen-gd1.spec.ts`, `e2e/real/quan-tri-gd1.spec.ts`, `mailbox.json`, `nav.json`, `e2e/real/email-queue.spec.ts` | Route, menu (`nav:mailboxQueue`), chữ, e2e |

## Hợp đồng riêng

```ts
export const emailLockId = (id: number) => `mailbox-email:${id}` as const;
export const MAILBOX_CANCEL_KEYS = [['mailbox']] as const;
export const MAILBOX_INVALIDATION_KEYS = [['mailbox'], ['audit']] as const;

export interface EmailActionsHandle extends CustomerWriteBase {      // dùng lại kiểu có sẵn
  updateManual(p: { input: UpdateEmailManualInput; expectedScope: number }): Promise<ScopedWriteResult<EmailActionResultDto>>;
  ignore(p: { input: IgnoreEmailInput; expectedScope: number }): Promise<ScopedWriteResult<EmailActionResultDto>>;
  reprocess(p: { expectedScope: number }): Promise<ScopedWriteResult<EmailActionResultDto>>;
}
/** onHidden: màn đặt cờ từ chối cho đúng thư `id`, đồng bộ, không ném lỗi. */
export function useEmailActions(id: number, opts: { onHidden: (id: number) => void }): EmailActionsHandle;      // lockId = emailLockId(id), refreshSession 'never'

// manual-form.ts
export interface ManualDraft {
  equipment_id: number | null; reference_no: string; fault_start_time: string; fault_description: string;
  tower: 'LEFT' | 'RIGHT' | ''; contact_name: string; contact_phone: string;      // '' = dùng bản máy đọc
}
export function draftFrom(email: EmailDetailDto): ManualDraft;
export function toManualInput(draft: ManualDraft, email: EmailDetailDto, opts: { canViewEquipment: boolean }): { ok: true; input: UpdateEmailManualInput } | { ok: false; errors: Partial<Record<keyof ManualDraft, string>> };
```

**Thư không còn thấy sau khi lưu (`{ email: null }`)** xử lý **trong hàm `request`** của `useEmailActions`, trước khi trả kết quả cho `runScopedWrite`: `ctx.assertScope()` → `opts.onHidden(id)` → `await dropEmail(…)` → trả kết quả. Lý do: ngay sau `request`, `runScopedWrite` đổi pha khóa (màn vẽ lại) rồi làm mới `['mailbox']`. Lúc đó màn còn bật truy vấn thì sẽ gọi lại `GET /emails/{id}` và nhận 404. Cờ lưu theo `id` (`deniedId === id`) để kết quả của thư A không chặn thư B.

`equipment_id` gửi đi: `canViewEquipment` đúng → `draft.equipment_id`; sai → `email.manual?.equipment?.id ?? null`, bỏ qua bản nháp.

**`EmailQueuePage`** (`/hang-doi-thu`, menu "Hàng đợi thư", `order: 6`, `email.handle`)
- Hai thẻ "Chờ xử lý" (`handled=false`) và "Đã sửa" (`handled=true`), mỗi thẻ hiện `total`.
- Cột: Thời gian chờ (từ giờ nhận tới lúc tải, "2 giờ 15 phút"), Lý do, Tiêu đề, Mã sự cố, Mã máy, Bước, Máy. Cột Máy hiện `equipment`, kèm nhãn "đã chọn tay" khi `equipment_from = 'MANUAL'`, "theo thư giao đầu" khi `'INCIDENT'`. Lọc lý do và ô tìm. Bấm dòng mở `/hop-thu/:id?tu=hang-doi`, nút quay lại về đúng thẻ, trang.
- Số thư chờ trên 10 (không lọc) thì hiện `AdminAlert` cảnh báo (đặc tả 11.4). Phần quá 15 phút làm việc ở đợt 2.3.

**`EmailActionBar`** trên `EmailDetailPage`: nút theo đúng `allowed_actions`, thứ tự Sửa gợi ý, Chạy lại, Bỏ qua. `EDIT` gọi hộp sửa; `IGNORE` hộp ghi chú (bắt buộc, có dòng "Không hoàn tác được"); `REPROCESS` gửi luôn, nút quay trong lúc chờ.

**`EmailManualModal`**: mỗi ô có dòng phụ "Máy đọc: …" lấy từ `parsed`. Ô trống nghĩa là dùng bản máy đọc. Nút "Dùng lại bản máy đọc" xóa mọi ô; thiếu quyền `equipment.view` mà thư đang có máy chọn tay thì nút này giữ máy đó và ghi rõ "Máy đã chọn được giữ lại, cần quyền xem thiết bị để bỏ". `parsed` null thì không có dòng phụ, ô tìm máy để trống. Giờ lỗi nhập theo giờ Việt Nam, gửi `+07:00`.

**`EmailEquipmentPicker`**: tìm bằng `GET /equipment` có sẵn, luôn gửi `customer_id` của thư; ô tìm theo mã máy hoặc S/N, điền sẵn `parsed.terminal_no`. Mỗi dòng: S/N, mã máy, loại máy, chi nhánh, trạm. Thiếu quyền `equipment.view` thì ô máy khóa, hiện quyền còn thiếu, vẫn lưu được ô khác và **giữ** `equipment_id` cũ.

**Trạng thái × thao tác** (pha của khóa `emailLockId`):

| Pha | Ba nút và hai hộp | Đóng hộp |
|---|---|---|
| `idle` | Theo `allowed_actions` | Được |
| `writing` | Khóa cả ba nút; nút đang chạy quay | Không |
| `awaiting_reload` | Khóa tới khi `useReloadAck` thấy bản mới của chi tiết | Hộp đã đóng khi thành công |
| Tải lại lỗi | Khóa, hiện nút tải lại | – |
| Chi tiết bị 403, 404 | Ẩn hết cùng nội dung thư; không hiện nút tải lại của `needsReload` (cờ này vẫn đúng khi `isDenied`, xem cách `ConfigPanel.tsx` chặn) | Tự đóng |

**Kết quả của lệnh ghi:**

| Kết quả | Màn làm |
|---|---|
| Thành công, `email` khác null | Đóng hộp, báo đã lưu. Sau `reprocess`, báo theo `state` mới: `DA_PHAN_TICH` "Đã phân tích xong"; `HANG_DOI_TAY` "Vẫn cần xử lý tay" kèm lý do; `BO_QUA` "Thư không còn thuộc nguồn theo dõi" kèm lý do; `MOI` "Chưa phân tích được, thử lại sau". Mã khác: câu chung |
| Thành công, `email` null (K11) | Cờ từ chối (tắt `enabled` của `useEmailMessage` và `useEmailSource`) và `dropEmail` đã xong trong `request`. Màn gọi `acknowledgeReload(expectedScope)` để nhả khóa, đóng hộp, về danh sách trước đó, báo "Đã lưu. Thư này thuộc trạm khác nên không còn trong danh sách của bạn" |
| 409 `STALE_VERSION` | Giữ bản nháp; báo thư vừa được người khác xử lý; nút "Tải bản mới" (bỏ nháp) |
| 422 `EMAIL_STATE_NOT_ALLOWED`, `EMAIL_TEMPLATE_OFF` | Báo câu của mã, tải lại chi tiết để cập nhật nút |
| 422 `EMAIL_EQUIPMENT_INVALID` | Lỗi ở ô máy, giữ nháp |
| 403, 404 | Đặt cùng cờ từ chối đó, rồi `dropEmail`, đóng hộp, "Không tìm thấy" hoặc "Không có quyền"; gọi `invalidateQueries(['mailbox'])` trong cùng thế hệ phiên, vì `runScopedWrite` **không** làm mới gì khi lệnh ghi lỗi |
| 503 | Báo câu của mã, giữ nút; bấm lại được |
| 429, mất mạng | Câu chung có sẵn, giữ nháp, không tự gửi lại |
| `stale` | Bỏ kết quả, không báo |

## Tiêu chí đạt

| ID | Ca | Khẳng định | Tầng | Bỏ gì để đỏ |
|---|---|---|---|---|
| T06-01 | `toManualInput`: để trống hết; sửa một ô; giờ lỗi 21/12/2026 09:00; SĐT sai; `canViewEquipment` sai với `draft.equipment_id` null và `manual.equipment.id` 9; `canViewEquipment` đúng với cùng dữ liệu | Bảy null; một ô khác null; `2026-12-21T09:00:00+07:00` ở mọi múi giờ máy; lỗi ở ô SĐT; gửi 9; gửi null | Vitest | Dùng giờ máy; gửi null khi thiếu quyền |
| T06-02 | `useEmailActions`: từng lệnh | Đúng endpoint, `lockId`, `cancelKeys`, `invalidateKeys`, không đọc lại phiên; `email` khác null thì `onHidden` không được gọi | Vitest | Đổi từng tham số |
| T06-03 | Đổi phạm vi khi lệnh đang chờ rồi thả, cả ca thành công và ca 409 | `stale`; không báo, không đóng hộp của phiên mới | Vitest `createDeferred` | Bỏ kiểm thế hệ sau `await` |
| T06-04 | Bấm Chạy lại hai lần; bấm Bỏ qua khi Chạy lại đang chờ | Một POST | Vitest | Bỏ khóa |
| T06-05 | 409 khi lưu gợi ý | Nháp còn; "Tải bản mới" thay nháp bằng dữ liệu mới; lưu lại gửi `base_version` mới | Vitest | Đóng hộp khi 409 |
| T06-06 | Mở thư A, lưu chậm, chuyển sang thư B, thả kết quả A | Màn B không đổi, không báo | Vitest | Không so lượt mở và id |
| T06-07 | Từng dòng còn lại của bảng kết quả | Như bảng | Vitest | Gộp mọi lỗi vào câu chung |
| T06-15 | Lệnh ghi trả `{ email: null }`, cho cả ba lệnh | Khóa về `idle`; `getQueryData` của `detail` và `source` là `undefined`; 0 lời gọi `GET /emails/{id}` và `/source` kể từ lúc gửi lệnh ghi; danh sách tải lại; không có câu "Không tìm thấy" | Vitest | Chuyển cờ và `dropEmail` ra sau `runScopedWrite`; trong `request` bỏ riêng `onHidden`; bỏ riêng `dropEmail` |
| T06-16 | Lệnh ghi trả 404 | Danh sách hàng đợi tải lại, thư đó không còn; `getQueryData` của `detail`, `source` là `undefined`; 0 lời gọi `GET /emails/{id}` sau đó | Vitest | Bỏ `invalidateQueries`; `dropEmail` chỉ xóa một khóa; bỏ cờ từ chối |
| T06-17 | `reprocess` trả lần lượt bốn `state` | Đúng bốn câu; chỉ `DA_PHAN_TICH` có "Đã phân tích xong" | Vitest | Báo xong khi hết ở hàng đợi |
| T06-18 | Cột Máy với ba giá trị `equipment_from` và null | Đúng nhãn; máy tự khớp không mang nhãn "đã chọn tay" | Vitest | Bỏ `equipment_from` |
| T06-08 | `allowed_actions` rỗng, từng phần tử, đủ ba | Đúng nút, đúng thứ tự | Vitest | Suy nút từ `state` |
| T06-09 | Chọn máy: `customer_id` luôn có trong yêu cầu; phản hồi tìm cũ về muộn | Đúng tham số; kết quả mới không bị ghi đè | Vitest | Bỏ `customer_id` |
| T06-10 | API thật: thư không thấy máy → chọn máy → sang thẻ "Đã sửa"; dùng lại bản máy đọc → về "Chờ xử lý" | Tập id hai thẻ khớp API | e2e | – |
| T06-11 | API thật: thêm máy đúng mã rồi Chạy lại; bỏ qua một thư có ghi chú | Thư đầu hết ở hàng đợi; thư hai hiện khối "Đã bỏ qua", không còn nút | e2e | – |
| T06-12 | API thật, hai phiên cùng sửa một thư | Người sau thấy cảnh báo, nháp còn | e2e | – |
| T06-13 | 11 thư chờ; 10 thư chờ; 11 thư nhưng đang lọc còn 2 | Có cảnh báo; không; có | Vitest | Đếm theo `total` đã lọc |
| T06-14 | 390×844, 360×740: danh sách, chi tiết, hai hộp | Không tràn; vùng bấm đủ; nút lưu không bị che | e2e `[Bố cục]` | – |

## Bẫy

- T06-13 cần số chưa lọc: gọi thêm `useListEmailQueue({ page_size: 1 })` khi đang lọc, không lọc thì dùng `total` có sẵn.
- `GET /equipment` tách tham số `serial_no` và `terminal_no`: hai chế độ tìm, không gửi cả hai.
- Bản nháp chốt một lần khi mở hộp; GET nền không ghi đè.

## Phần đã chạy thử

26/12/2026, với `runScopedWrite` và `useScopedQuery` thật, màn rút gọn có chi tiết, thư gốc, danh sách. T06-15 xanh khi đặt cờ rồi xóa cache trong `request`. Ba cách khác đều gọi thừa một `GET` chi tiết và một `GET` thư gốc: làm sau `runScopedWrite`; trong `request` chỉ xóa cache; trong `request` chỉ đặt cờ. Kết quả giống nhau khi bật và tắt môi trường `act`.

## Bằng chứng trong PR

Dòng `FAIL` của T06-01 đến 09, 13, 15 đến 18; ảnh hàng đợi, hộp sửa ở 1440 và 390.
