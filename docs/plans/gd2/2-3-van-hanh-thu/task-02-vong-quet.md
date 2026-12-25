# Task 02 – Vòng quét hộp thư và trạng thái kết nối

**Đọc trước:** [phần chung](README.md) K1–K3, "Kiểu nguồn thư"; thiết kế bộ đọc email §3, §4, §12.3 phần Thu nhận; [Task 07](../2-1-duong-ong-xu-ly-thu/task-07-thu-nhan.md) đợt 2.1 (`ingest`, `FileMailSource`); `apps/api/src/worker.ts`.

## Phạm vi

| Tệp (trong `apps/api/src/modules/m5-tickets/email/` trừ khi ghi khác) | Việc |
|---|---|
| `mail-source.ts` | Kiểu ở phần chung |
| `mail-sweep.service.ts` (mới) | Vòng quét |
| `mail-source-state.service.ts` (mới), `schema.ts`, `migrations/` | Trạng thái |
| `email.module.ts` | `MAIL_SOURCE` mặc định `null` |
| `apps/api/src/worker.ts` | Khởi động vòng quét sau khi đăng ký việc |
| `docs/thiet-ke/bo-doc-email.md` §4, §12.1 | Vòng quét, bảng mới |

Không làm: lớp nối Gmail, IMAP; nhãn; màn hình.

## Hợp đồng riêng

**Bảng `mail_source_state`**, một dòng cho mỗi nguồn:

| Cột | Kiểu |
|---|---|
| `source` | text, khóa chính, `^[a-z0-9][a-z0-9-]{0,30}$` |
| `first_started_at` | timestamptz, not null, không đổi sau lần đầu |
| `last_started_at` | timestamptz, not null. Ghi ở đầu mỗi lượt và ít nhất 60 giây một lần trong lượt dài |
| `last_success_at` | timestamptz, null. Lượt chạy hết, không lỗi nào |
| `last_error` | text, null, thuộc `MAIL_SOURCE_ERRORS` |
| `last_error_at` | timestamptz, null |
| `failure_count` | integer, not null, mặc định 0. Số lượt lỗi liên tiếp |

Check: `last_error` và `last_error_at` cùng null hoặc cùng khác null.

```ts
export interface SweepResult { seen: number; saved: number; failed: number; error: MailSourceErrorCode | null }
class MailSweepService implements BeforeApplicationShutdown {
  /** Không có nguồn → không làm gì. Gọi lần hai → không mở vòng thứ hai. */
  start(): void;
  /** Dừng sau thư đang làm; trả về khi vòng đã dừng hẳn. Tối đa `SWEEP_STOP_TIMEOUT_MS = 8_000`. */
  stop(): Promise<void>;
  sweepOnce(): Promise<SweepResult>;
}
export function nextDelayMs(failureCount: number): number;   // 0 → 60_000; 1 → 60_000; 2 → 120_000; 3 → 240_000; từ 4 → 300_000
class MailSourceStateService {
  markStarted(source: string, now: Date): Promise<void>;
  markSuccess(source: string, now: Date): Promise<void>;      // xóa lỗi, failure_count = 0
  markFailure(source: string, code: MailSourceErrorCode, now: Date): Promise<void>;
  get(tx?: Db): Promise<MailSourceStateRow | null>;           // nhiều dòng thì lấy last_started_at mới nhất
}
```

**`sweepOnce`**

1. `markStarted`.
2. Duyệt `source.list()`. Mỗi thư: `ingest` → `settle(mail, outcome)`.
3. `ingest` **ném lỗi**: `settle(mail, 'THAT_BAI')`, ghi nhận lỗi `MAIL_INGEST_FAILED`, sang thư kế tiếp. Ba thư **liên tiếp** ném lỗi thì dừng lượt (CSDL đang hỏng).
4. `ingest` trả `LOI` (tải hoặc lưu tệp hỏng): `settle(mail, 'LOI')`, đếm `failed`, lượt vẫn tính là thành công về kết nối. Số thư `LOI` đã có ở `EM-05`.
5. `settle` ném lỗi: ghi nhận `MAILBOX_SETTLE_FAILED`, đi tiếp; thư đó sẽ được đưa lại và `ingest` trả `DA_CO`.
6. `list` ném `MailSourceError` → dùng mã của nó; ném lỗi khác → `MAILBOX_LIST_FAILED`. Dừng lượt.
7. Có lỗi ở bước 3, 5, 6 → `markFailure` với lỗi **đầu tiên**; không thì `markSuccess`.

**Vòng đời**

| Pha | `stop()` | Lỗi |
|---|---|---|
| Đang nghỉ giữa hai lượt | Hủy hẹn giờ, xong ngay | – |
| Đang `list` chờ mạng | Gọi `return()` của bộ lặp; quá 8 giây thì trả về, ghi log một mã | – |
| Đang `ingest` | Chờ thư đó xong, không lấy thư kế tiếp | – |
| Ghi trạng thái hỏng (CSDL) | – | Ghi log mã, vòng vẫn tiếp tục sau `nextDelayMs`; **không để vòng chết** |

- Tắt: dừng vòng quét **trước** khi dừng pg-boss, vì `ingest` còn gửi việc. Đặt `stop()` của vòng quét vào chỗ mà `BossService.beforeApplicationShutdown` chờ được, và có ca giữ thứ tự. Tiến trình nền có chốt chặn 40 giây kể từ tín hiệu tắt (PR #209, `SHUTDOWN_HARD_LIMIT_MS`), pg-boss dùng tối đa 30 giây, nên vòng quét chỉ được 8 giây. Dừng giữa chừng một thư thì không mất: `ingest` gọi lại được.
- Log mỗi lượt có việc: `seen`, `saved`, `failed`, mã lỗi. Lượt không có thư thì không log.

## Tiêu chí đạt

| ID | Ca | Khẳng định | Bỏ gì để đỏ |
|---|---|---|---|
| T02-01 | Nguồn giả đưa ba thư; chạy hai lượt, nguồn đưa lại cả ba | Ba dòng thư, ba việc; `settle` nhận `DA_LUU` ×3 rồi `DA_CO` ×3 | – |
| T02-02 | Nguồn ném `MAILBOX_UNREACHABLE` sau thư thứ hai; lượt sau được | Hai thư đã lưu; `failure_count` 1, đúng mã; lượt sau đủ ba thư, không trùng, lỗi được xóa, `last_success_at` có | Bỏ xóa lỗi |
| T02-03 | Thư thứ hai làm `ingest` ném lỗi | Thư một, ba được lưu; `settle` thư hai nhận `THAT_BAI`; `MAIL_INGEST_FAILED`; `last_success_at` không đổi | Dừng ở lỗi đầu; coi lượt là thành công |
| T02-04 | Năm thư đều ném lỗi | `ingest` gọi đúng ba lần. Xen một thư thành công ở giữa thì không dừng | Đếm tổng thay vì liên tiếp |
| T02-05 | `settle` ném lỗi ở một thư | Các thư khác vẫn làm; `MAILBOX_SETTLE_FAILED` | Để lỗi thoát ra |
| T02-06 | `nextDelayMs` 0 đến 5; vòng chạy với đồng hồ giả, một lượt dài 90 giây | Đúng bảng; lượt sau bắt đầu 60 giây sau khi lượt trước **xong**; không bao giờ có hai lượt cùng lúc | Dùng `setInterval` |
| T02-07 | Lượt dài 5 phút (đồng hồ giả) | `last_started_at` được làm mới ít nhất mỗi 60 giây | Chỉ ghi đầu lượt |
| T02-08 | `stop()` ở từng pha của bảng, chặn bằng `createDeferred` | Đúng bảng; sau `stop()` không còn `ingest` nào; hẹn giờ đã hủy | Bỏ cờ dừng; bỏ hủy hẹn giờ |
| T02-09 | Tắt tiến trình khi đang `ingest` | Thư lưu xong và có việc; thứ tự đóng: vòng quét, pg-boss, kho CSDL | Đảo thứ tự |
| T02-10 | `markStarted` ném lỗi CSDL ba lần rồi bình thường | Vòng tự chạy lại, không có unhandled rejection | Bỏ bắt lỗi |
| T02-11 | `MAIL_SOURCE` null | `start()` không làm gì, 0 dòng trạng thái, tiến trình nền vẫn chạy | – |
| T02-12 | Nguồn ném lỗi có địa chỉ thư, mật khẩu giả trong `message`, `cause` | Không có trong log, CSDL | Ghi lỗi gốc |
| T02-13 | `start()` hai lần | Một vòng | Bỏ kiểm |

## Bẫy

- `for await` tự gọi `return()` khi `break`, nhưng không khi đang chờ `next()`: phải giữ bộ lặp để gọi tay lúc `stop()`.
- Gọi `return()` trên hàm sinh bất đồng bộ đang chờ thì lệnh đó cũng xếp hàng chờ: giới hạn 8 giây là bắt buộc.
- `AppModule` nhập `EmailApiModule`, không nhập `EmailModule`: vòng quét không được chạy trong API. Có ca kiểm.

## Bằng chứng trong PR

Dòng `FAIL` của T02-02 đến 10, 12, 13.
