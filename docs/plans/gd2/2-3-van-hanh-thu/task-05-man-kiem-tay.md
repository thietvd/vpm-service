# Task 05 – Màn `EM-03`: kiểm tay

**Đọc trước:** [phần chung](README.md); [Task 04](task-04-api-kiem-tay.md); [Task 05](../2-2-man-hinh-email/task-05-man-hop-thu.md), [Task 06](../2-2-man-hinh-email/task-06-man-hang-doi.md) đợt 2.2; [khung-crud.md](../../../thiet-ke/giao-dien/khung-crud.md) §3, §4; `DESIGN.md`.

## Phạm vi

| Tệp | Việc |
|---|---|
| `packages/api-client/src/endpoints/email-reviews.ts` (mới), `index.ts` | `listEmailReviews`, `getEmailReviewSummary`, `saveEmailReview` |
| `apps/web/src/queries/email-reviews.ts` (mới) | Hook |
| `apps/web/src/pages/email-reviews/` (mới): `EmailReviewsPage.tsx`, `ReviewSummary.tsx`, `ReviewCard.tsx`, `review-draft.ts` | Màn |
| `routes/management/mailbox.tsx`, `routes/management.test.tsx`, `e2e/real/phan-quyen-gd1.spec.ts`, `e2e/real/quan-tri-gd1.spec.ts`, `mailbox.json`, `nav.json`, `e2e/real/email-reviews.spec.ts` | Route, menu, chữ, e2e |

Không làm: nhập tệp iService. Màn chừa chỗ, chưa hiện nút.

## Hợp đồng riêng

```ts
export const emailReviewKeys = {
  list: (userId: number | null, q?: Partial<ListEmailReviewsQuery>) => ['emailReviews', 'list', userId, q ?? null] as const,
  summary: (userId: number | null, q?: Partial<EmailReviewSummaryQuery>) => ['emailReviews', 'summary', userId, q ?? null] as const,
};
export const reviewLockId = (emailId: number) => `email-review:${emailId}` as const;
export const REVIEW_CANCEL_KEYS = [['emailReviews']] as const;
export const REVIEW_INVALIDATION_KEYS = [['emailReviews'], ['audit']] as const;
export function useListEmailReviews(q?: Partial<ListEmailReviewsQuery>, enabled?: boolean): UseQueryResult<Page<EmailReviewItemDto>, Error>;
export function useEmailReviewSummary(q?: Partial<EmailReviewSummaryQuery>, enabled?: boolean): UseQueryResult<EmailReviewSummaryDto, Error>;
export interface EmailReviewHandle extends CustomerWriteBase {
  save(p: { input: SaveEmailReviewInput; expectedScope: number }): Promise<ScopedWriteResult<EmailReviewItemDto>>;
}
export function useEmailReviewWrite(emailId: number): EmailReviewHandle;

// review-draft.ts
export type ReviewDraft = { correct: Record<ReviewField, boolean | null>; note: string; reading_hash: string; base_version: number };
export function reviewDraftFrom(item: EmailReviewItemDto): ReviewDraft;                       // chưa kiểm hoặc STALE: cả bảy null; base_version luôn là review?.version ?? 0, kể cả STALE
export function toReviewInput(d: ReviewDraft): { ok: true; input: SaveEmailReviewInput } | { ok: false; missing: ReviewField[] };
export function formatRateDown(rate: number | null): string;                                  // 0.96969 → "96,9%" (vi), "96.9%" (en); null → "–"
```

**Route:** `/kiem-tra-doc-thu` (menu "Kiểm tra đọc thư", `order: 7`), quyền `email.handle`.

**Bố cục, từ trên xuống**
1. Bộ lọc: dòng máy (mặc định CRS), từ ngày, đến ngày (mặc định 7 ngày gần nhất, giờ Việt Nam).
2. `ReviewSummary`: "Đã kiểm x/y thư"; bảy ô tỷ lệ, trường bắt buộc có dấu; kết luận "Đạt", "Chưa đạt" hoặc "Chưa có dữ liệu"; dòng "{{n}} thư giao chưa khớp được máy, không nằm trong tỷ lệ" khi khác 0, kèm liên kết sang `/hang-doi-thu`; dòng "{{n}} thư của máy chưa gán dòng CRS, VTM, CDM, không nằm trong tỷ lệ" khi `unknown_line` khác 0.
3. Ba thẻ "Chưa kiểm", "Đã kiểm", "Cần kiểm lại".
4. Danh sách thẻ thư, 10 thư mỗi trang. Mỗi `ReviewCard`: tiêu đề, giờ nhận, nút "Xem thư gốc" (dùng lại `EmailSourcePanel`), bảy dòng: tên trường, giá trị máy đọc, hai nút Đúng/Sai. Ô ghi chú. Nút "Đánh dấu đúng hết" và "Lưu".

- Nút Đúng/Sai là nhóm chọn một, dùng được bằng bàn phím, không phân biệt chỉ bằng màu.
- "Lưu" khóa khi còn trường chưa chọn; bấm vào thì chỉ ra trường thiếu.
- Thẻ "Cần kiểm lại" hiện câu "Kết quả đọc đã đổi sau lần kiểm trước" và bắt chọn lại từ đầu.

**Kết quả lệnh ghi:**

| Kết quả | Màn làm |
|---|---|
| Thành công | Thẻ rời danh sách, tiêu điểm về thẻ kế tiếp; tổng hợp tải lại |
| 409 `STALE_VERSION` | Giữ thẻ và lựa chọn, báo người khác vừa kiểm, nút "Tải bản mới". **Không** tự làm mới danh sách. Bấm nút mới bỏ nháp và `invalidateQueries(['emailReviews'])` |
| 409 `EMAIL_READING_CHANGED` | Xóa lựa chọn, tải lại, báo kết quả đọc vừa đổi |
| 422 `EMAIL_STATE_NOT_ALLOWED`, 404 | Bỏ thẻ khỏi danh sách, báo câu tương ứng |
| 429, mất mạng | Câu chung, giữ lựa chọn, không tự gửi lại |
| `stale` | Bỏ kết quả, không báo |

- `runScopedWrite` không làm mới gì khi lệnh ghi lỗi: các dòng `EMAIL_READING_CHANGED`, 422, 404 ở bảng trên tự gọi `invalidateQueries(['emailReviews'])`, trong cùng thế hệ phiên.
- Lưu được thì xóa ngay nháp của `email.id`, ở mọi thẻ. Ở "Đã kiểm" thư không rời danh sách, còn nháp cũ là còn `base_version` cũ.
- Sau khi lưu được, khóa của thư ở pha `awaiting_reload` và thẻ thường đã rời danh sách, không còn ai nhả. Màn gọi `acknowledgeReload` ngay khi lệnh ghi thành công, vì phản hồi đã là bản mới nhất. Nếu không, mở thư đó ở thẻ "Đã kiểm" rồi sửa sẽ nhận `busy`.

**Bản nháp giữa chừng:** giữ theo `email.id` khi danh sách tự tải lại. Thư đang có nháp mà không còn trong danh sách tải lại (người khác vừa kiểm, thư đổi trạng thái) thì bỏ nháp và báo. Ngoại lệ: thẻ đang báo `STALE_VERSION` giữ nguyên bằng bản chụp của nó, kể cả khi danh sách tự tải lại và không còn thư đó, cho tới khi bấm "Tải bản mới". `reading_hash` của thẻ đổi trong lúc đang chọn thì xóa nháp của thẻ đó và báo. Đổi bộ lọc, thẻ, trang hoặc rời màn khi còn nháp thì hỏi bỏ hay ở lại.

## Tiêu chí đạt

| ID | Ca | Khẳng định | Tầng | Bỏ gì để đỏ |
|---|---|---|---|---|
| T05-01 | Không có `email.handle` | Không menu, 0 GET | Vitest | Bỏ `ready` |
| T05-02 | `toReviewInput`: thiếu hai trường; đủ; ghi chú rỗng | Đúng hai trường thiếu; đủ bảy boolean; `note` null | Vitest | Coi null là đúng |
| T05-03 | `formatRateDown` 0.97, 0.96969, 1, 0, null | `97,0%`, `96,9%`, `100,0%`, `0,0%`, `–` | Vitest | Dùng `toFixed` |
| T05-04 | "Đánh dấu đúng hết", đổi một trường thành sai, lưu | Một PUT, đúng thân, đúng `reading_hash` | Vitest | – |
| T05-05 | Từng dòng bảng kết quả | Như bảng | Vitest | Gộp lỗi |
| T05-06 | Đang chọn dở thư A, danh sách tải lại; tải lại với `reading_hash` khác | Nháp còn; nháp mất, có báo | Vitest | Giữ nháp theo vị trí dòng; bỏ so dấu vân tay |
| T05-07 | Bấm Lưu hai lần; lưu A chậm rồi thao tác B | Một PUT; B không bị khóa, không mất nháp | Vitest `createDeferred` | Khóa chung cả màn |
| T05-08 | Đổi phạm vi khi lệnh đang chờ | `stale`, không báo | Vitest | Bỏ kiểm thế hệ |
| T05-09 | Đổi bộ lọc khi còn nháp | Hỏi; ở lại thì nháp và bộ lọc giữ nguyên | Vitest | Bỏ câu hỏi |
| T05-14 | Lưu xong, sang thẻ "Đã kiểm", sửa một trường của chính thư đó rồi lưu | PUT thứ hai được gửi, `base_version` 1 | Vitest | Bỏ `acknowledgeReload` |
| T05-16 | Thẻ "Chưa kiểm", lưu nhận 409 `STALE_VERSION`; sau đó danh sách tự tải lại không còn thư đó; rồi bấm "Tải bản mới" | Thẻ và bảy lựa chọn còn, 0 GET tự phát sau 409; vẫn còn; thẻ mất, danh sách tải lại | Vitest | Làm mới khi 409; áp quy tắc bỏ nháp cho thẻ xung đột |
| T05-17 | `reviewDraftFrom` với thư chưa kiểm, `DONE` bản 2, `STALE` bản 3; lưu thư `STALE` | `base_version` 0, 2, 3; bảy null, bảy đáp án cũ, bảy null; PUT gửi 3 | Vitest | Đặt 0 cho thư `STALE` |
| T05-15 | Đang chọn dở thư A, danh sách tải lại không còn A | Nháp mất, có báo; đổi bộ lọc không hỏi | Vitest | Giữ nháp mồ côi |
| T05-10 | API thật: kiểm hai thư CRS, một thư sai `tower` | Tập id ba thẻ và số tổng hợp khớp API | e2e | – |
| T05-11 | API thật, hai phiên cùng kiểm một thư | Người sau thấy cảnh báo, lựa chọn còn | e2e | – |
| T05-12 | 390×844, 360×740 | Không tràn; vùng bấm đủ 48×48 | e2e `[Bố cục]` | – |
| T05-13 | vi và en, `lifecycle` lạ | Đủ khóa; "Không rõ" | Vitest | – |

## Bẫy

- Số trang đổi khi thẻ rời danh sách: trang cuối hết thư thì lùi một trang.
- Tên và SĐT liên hệ hiện trên thẻ: không chụp màn hình khi kiểm thử đỏ.

## Bằng chứng trong PR

Dòng `FAIL` của T05-01 đến 09, 14 đến 17; ảnh màn ở 1440 và 390 với thư mẫu ẩn danh.
