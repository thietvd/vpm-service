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
class MailSweepService implements OnModuleDestroy {      // onModuleDestroy() gọi stop()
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

Phần "Mã nháp" ở cuối tệp là lõi đã chạy; dùng làm gốc.

**`sweepOnce`**

1. `markStarted`, rồi nhịp tim `setInterval` 60 giây gọi lại `markStarted` cho tới khi lượt xong. Nhịp theo giờ, không theo thư: một thư lớn tải lâu vẫn không bị coi là tiến trình chết. Nhịp lỗi thì bỏ qua.
2. Duyệt `source.list()`. Mỗi thư: `ingest` → `settle(mail, outcome)`.
3. `ingest` **ném lỗi**: `settle(mail, 'THAT_BAI')`, ghi nhận lỗi `MAIL_INGEST_FAILED`, sang thư kế tiếp. Ba thư **liên tiếp** ném lỗi thì dừng lượt (CSDL đang hỏng). Một `ingest` quá 10 phút (`INGEST_TIMEOUT_MS`) tính như ném lỗi; lệnh cũ còn chạy dở không sao, vì `ingest` gọi lại được.
4. `ingest` trả `LOI` (tải hoặc lưu tệp hỏng): `settle(mail, 'LOI')`, đếm `failed`, lượt vẫn tính là thành công về kết nối. Số thư `LOI` đã có ở `EM-05`.
5. `settle` ném lỗi: ghi nhận `MAILBOX_SETTLE_FAILED`, đi tiếp; thư đó sẽ được đưa lại và `ingest` trả `DA_CO`. Quá 2 phút (`SETTLE_TIMEOUT_MS`) cũng vậy.
6. `list` ném `MailSourceError` → dùng mã của nó; ném lỗi khác → `MAILBOX_LIST_FAILED`. Dừng lượt. Chờ thư kế tiếp quá 2 phút cũng là `MAILBOX_LIST_FAILED`; không có ba hạn ở bước 3, 5, 6 thì một kết nối treo làm vòng quét đứng mãi mà nhịp tim vẫn đập, màn vẫn báo bình thường. Ghi trạng thái mà treo thì nhịp tim cũng ngừng nên `EM-05` báo `STALE`, không cần hạn riêng.
7. Có lỗi ở bước 3, 5, 6 → `markFailure` với lỗi **đầu tiên**. Không lỗi và nguồn đã đưa hết → `markSuccess`. Không lỗi nhưng bị `stop()` cắt ngang → không ghi gì.

**Vòng đời**

| Pha | `stop()` | Lỗi |
|---|---|---|
| Đang nghỉ giữa hai lượt | Hủy hẹn giờ, xong ngay | – |
| Đang `list` chờ mạng | Bỏ chờ ngay, gọi `return()` của bộ lặp mà **không đợi** | Lỗi đến sau khi dừng: nuốt, không thành unhandled rejection |
| Đang `ingest`, `settle` | Chờ thư đó xong, không lấy thư kế tiếp. Quá 8 giây thì trả về, ghi log `SWEEP_STOP_TIMEOUT` | – |
| Ghi trạng thái hỏng (CSDL) | – | Ghi log mã, vòng vẫn tiếp tục sau `nextDelayMs`; **không để vòng chết** |

- Tắt: dừng vòng quét **trước** khi dừng pg-boss, vì `ingest` còn gửi việc. Gọi `stop()` trong `onModuleDestroy`: NestJS chờ xong `onModuleDestroy` của mọi module rồi mới tới `beforeApplicationShutdown` (`BossService`), sau cùng là `onApplicationShutdown` (kho CSDL). Không cài `beforeApplicationShutdown` cho vòng quét, vì khi đó thứ tự tùy bậc module. Không sửa `boss.service.ts`. Có ca giữ thứ tự. Tiến trình nền có chốt chặn 40 giây kể từ tín hiệu tắt (PR #209, `SHUTDOWN_HARD_LIMIT_MS`), pg-boss dùng tối đa 30 giây, nên vòng quét chỉ được 8 giây. Dừng giữa chừng một thư thì không mất: `ingest` gọi lại được.
- Log mỗi lượt có việc: `seen`, `saved`, `failed`, mã lỗi. Lượt không có thư thì không log.

## Tiêu chí đạt

| ID | Ca | Khẳng định | Bỏ gì để đỏ |
|---|---|---|---|
| T02-01 | Nguồn giả đưa ba thư; chạy hai lượt, nguồn đưa lại cả ba | Ba dòng thư, ba việc; `settle` nhận `DA_LUU` ×3 rồi `DA_CO` ×3 | – |
| T02-02 | Nguồn ném `MAILBOX_UNREACHABLE` sau thư thứ hai; lượt sau được | Hai thư đã lưu; `failure_count` 1, đúng mã; lượt sau đủ ba thư, không trùng, lỗi được xóa, `last_success_at` có | Bỏ xóa lỗi |
| T02-03 | Thư thứ hai làm `ingest` ném lỗi | Thư một, ba được lưu; `settle` thư hai nhận `THAT_BAI`; `MAIL_INGEST_FAILED`; `last_success_at` không đổi | Dừng ở lỗi đầu; coi lượt là thành công |
| T02-04 | Năm thư đều ném lỗi | `ingest` gọi đúng ba lần. Xen một thư thành công ở giữa thì không dừng | Đếm tổng thay vì liên tiếp |
| T02-05 | `settle` ném lỗi ở một thư | Các thư khác vẫn làm; `MAILBOX_SETTLE_FAILED`. `list` ném `MAILBOX_UNREACHABLE` sau đó trong cùng lượt thì vẫn ghi `MAILBOX_SETTLE_FAILED` | Để lỗi thoát ra; ghi lỗi cuối |
| T02-06 | `nextDelayMs` 0 đến 5; vòng chạy với đồng hồ giả, một lượt dài 90 giây | Đúng bảng; lượt sau bắt đầu 60 giây sau khi lượt trước **xong**; không bao giờ có hai lượt cùng lúc | Dùng `setInterval` |
| T02-07 | Lượt dài 5 phút (đồng hồ giả) | `last_started_at` được làm mới ít nhất mỗi 60 giây; `first_started_at` giữ mốc của lần gọi đầu, kể cả sau khi khởi động lại | Chỉ ghi đầu lượt; ghi đè `first_started_at` |
| T02-08 | `stop()` ở từng pha của bảng, chặn bằng `createDeferred` | Đúng bảng; sau `stop()` không còn `ingest` nào; hẹn giờ đã hủy | Bỏ cờ dừng; bỏ hủy hẹn giờ |
| T02-09 | Tắt tiến trình khi đang `ingest` | Thư lưu xong và có việc; thứ tự đóng: vòng quét, pg-boss, kho CSDL | Đảo thứ tự |
| T02-10 | `markStarted` ném lỗi CSDL ba lần rồi bình thường | Vòng tự chạy lại, không có unhandled rejection | Bỏ bắt lỗi |
| T02-11 | `MAIL_SOURCE` null | `start()` không làm gì, 0 dòng trạng thái, tiến trình nền vẫn chạy | – |
| T02-12 | Nguồn ném lỗi có địa chỉ thư, mật khẩu giả trong `message`, `cause` | Không có trong log, CSDL | Ghi lỗi gốc |
| T02-13 | `start()` hai lần; `start()` sau `stop()` | Một vòng; không mở vòng mới | Bỏ kiểm |
| T02-14 | `list` đưa một thư rồi treo | Sau 2 phút lượt kết thúc, `MAILBOX_LIST_FAILED`, thư đầu đã lưu | Bỏ hạn chờ |
| T02-15 | `list` lỗi **sau** khi `stop()` đã trả về | 0 unhandled rejection | Bỏ nhánh nuốt lỗi |
| T02-17 | `ingest` của thư đầu treo; thư sau bình thường. Rồi lệnh treo ném lỗi muộn | Sau 10 phút: thư đầu `THAT_BAI`, thư sau vẫn lưu, `MAIL_INGEST_FAILED`; 0 unhandled rejection | Bỏ hạn chờ |
| T02-18 | `settle` của thư đầu treo | Sau 2 phút: `MAILBOX_SETTLE_FAILED`, thư sau vẫn lưu | Bỏ hạn chờ |
| T02-19 | Dừng lúc `list` treo; `list` treo quá 2 phút. `return()` của bộ lặp ném lỗi | `return()` được gọi đúng một lần mỗi ca; 0 unhandled rejection | Bỏ lệnh gọi `return()`; không nuốt lỗi |
| T02-16 | Một thư `LOI`, một thư được | `failed` 1, vẫn `markSuccess` | Coi `LOI` là lỗi kết nối |

## Bẫy

- `for await` tự gọi `return()` khi `break`, nhưng không khi đang chờ `next()`: phải giữ bộ lặp để gọi tay lúc `stop()`.
- Gọi `return()` trên hàm sinh bất đồng bộ đang chờ thì lệnh đó cũng xếp hàng chờ: không được `await` nó.
- `AppModule` nhập `EmailApiModule`, không nhập `EmailModule`: vòng quét không được chạy trong API. Có ca kiểm.

## Bằng chứng trong PR

Dòng `FAIL` của T02-02 đến 10, 12 đến 19.

## Mã nháp

Đã chạy 26/12/2026 với đồng hồ giả của `node:test`: 23 ca xanh, bỏ từng điều kiện trong 22 điều kiện thì ca tương ứng đỏ. Người làm chuyển sang TypeScript, tách trạng thái ra `MailSourceStateService`. Chưa chạy: nối vào `BossService`, ghi CSDL thật, tiến trình thật.

```js
const HEARTBEAT_MS = 60_000, NEXT_TIMEOUT_MS = 120_000, STOP_TIMEOUT_MS = 8_000, MAX_CONSECUTIVE = 3,
  INGEST_TIMEOUT_MS = 600_000, SETTLE_TIMEOUT_MS = 120_000;
const swallow = (p) => { Promise.resolve(p).catch(() => undefined); };
/** Quá hạn thì ném; promise gốc vẫn được nuốt lỗi khi về muộn. */
const bounded = (p, ms) => new Promise((resolve, reject) => {
  const t = setTimeout(() => reject(new Error('TIMEOUT')), ms);
  Promise.resolve(p).then(resolve, reject).finally(() => clearTimeout(t));
});

export class Sweep {
  constructor({ name, source, ingest, state, log }) { Object.assign(this, { name, source, ingest, state, log }); this.ac = new AbortController(); this.loop = null; this.failures = 0; }

  start() {
    if (!this.source || this.loop || this.ac.signal.aborted) return;
    this.loop = this.run();
  }

  async run() {
    while (!this.ac.signal.aborted) {
      let error = null;
      try { ({ error } = await this.sweepOnce()); }
      catch { error = 'SWEEP_STATE_FAILED'; this.log('SWEEP_STATE_FAILED'); }
      this.failures = error === null ? 0 : this.failures + 1;
      await this.wait(nextDelayMs(this.failures));
    }
  }

  /** Nghỉ, dậy ngay khi dừng. */
  wait(ms) {
    return new Promise((resolve) => {
      if (this.ac.signal.aborted) return resolve();
      const done = () => { clearTimeout(t); this.ac.signal.removeEventListener('abort', done); resolve(); };
      const t = setTimeout(done, ms);
      this.ac.signal.addEventListener('abort', done);
    });
  }

  /** Chờ thư kế tiếp, có hạn và dậy khi dừng. Promise thua cuộc không thành unhandled rejection. */
  next(it) {
    return new Promise((resolve) => {
      const end = (v) => { clearTimeout(t); this.ac.signal.removeEventListener('abort', onAbort); resolve(v); };
      const onAbort = () => end({ kind: 'stop' });
      const t = setTimeout(() => end({ kind: 'error', code: 'MAILBOX_LIST_FAILED' }), NEXT_TIMEOUT_MS);
      this.ac.signal.addEventListener('abort', onAbort);
      it.next().then((r) => end(r.done ? { kind: 'done' } : { kind: 'mail', mail: r.value }),
        (e) => end({ kind: 'error', code: e instanceof MailSourceError ? e.code : 'MAILBOX_LIST_FAILED' }));
    });
  }

  async sweepOnce() {
    const res = { seen: 0, saved: 0, failed: 0, error: null };
    const fail = (code) => { res.error ??= code; };
    await this.state.markStarted(this.name, new Date());
    // Nhịp tim chạy theo giờ, không theo thư: lượt dài hay thư lớn vẫn báo tiến trình còn sống.
    const beat = setInterval(() => swallow(this.state.markStarted(this.name, new Date())), HEARTBEAT_MS);
    let it = null, finished = false, consecutive = 0;
    try {
      try { it = this.source.list()[Symbol.asyncIterator](); }
      catch (e) { fail(e instanceof MailSourceError ? e.code : 'MAILBOX_LIST_FAILED'); }
      while (it && !this.ac.signal.aborted) {
        const r = await this.next(it);
        if (r.kind === 'done') { finished = true; break; }
        if (r.kind === 'stop') break;
        if (r.kind === 'error') { fail(r.code); break; }
        res.seen++;
        let outcome;
        try { outcome = await bounded(this.ingest(r.mail), INGEST_TIMEOUT_MS); consecutive = 0; }
        catch { outcome = 'THAT_BAI'; consecutive++; res.failed++; fail('MAIL_INGEST_FAILED'); }
        if (outcome === 'DA_LUU') res.saved++;
        if (outcome === 'LOI') res.failed++;
        try { await bounded(this.source.settle?.(r.mail, outcome), SETTLE_TIMEOUT_MS); } catch { fail('MAILBOX_SETTLE_FAILED'); }
        if (consecutive >= MAX_CONSECUTIVE) break;
      }
      // Bộ lặp chưa hết thì báo đóng, không chờ: nguồn đang treo sẽ không trả lời.
      if (it && !finished) { try { swallow(it.return?.()); } catch { /* bỏ qua */ } }
    } finally { clearInterval(beat); }
    if (res.error !== null) await this.state.markFailure(this.name, res.error, new Date());
    else if (finished) await this.state.markSuccess(this.name, new Date());
    if (res.seen > 0 || res.error !== null) this.log(`seen=${res.seen} saved=${res.saved} failed=${res.failed} error=${res.error}`);
    return res;
  }

  async stop() {
    this.ac.abort();
    if (!this.loop) return;
    await new Promise((resolve) => {
      const t = setTimeout(() => { this.log('SWEEP_STOP_TIMEOUT'); resolve(); }, STOP_TIMEOUT_MS);
      this.loop.then(() => { clearTimeout(t); resolve(); });
    });
  }
}
```
