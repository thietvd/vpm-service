# Task 09 – Sao lưu, phục hồi CSDL

> Đối chiếu mã ở `dev` `3c19f5e`. Chia hai phần: **09a** (chi tiết dưới đây) làm được ngay, **phải xong trước lần nâng cấp có đổi cấu trúc CSDL**. **09b** (cuối tệp, mới là khung) chờ chỗ đặt máy chủ và nơi để bản sao lưu (Q8). **Xong 09a chưa phải là an toàn khi hỏng đĩa**: bản sao lưu vẫn nằm cùng máy.

**Đã chốt 29/12/2026 (Q9):** tự khóa tài khoản lệch, như viết dưới đây.

**Đọc trước:** [phần chung](README.md); đặc tả D29, D32, 11.5, 11.9; `deploy/README.md`, `deploy/compose.yaml`, `deploy/postgres-init.sh`, `deploy/smoke.sh`; PR #283 mục "Sau soát lượt 3".

**Mã tham khảo:** `1540ab8` (`deploy/db-backup.sh`, `deploy/db-restore.sh`, khối T06-13 của `deploy/smoke.sh`, mục nâng cấp của `deploy/README.md`). Bản đó đã xanh trên CI, dùng làm gốc rồi sửa sáu chỗ ở bảng "Khác bản tham khảo".

# 09a – Sao lưu, phục hồi bằng tay

## Phạm vi

| Tệp | Việc |
|---|---|
| `deploy/db-backup.sh`, `deploy/db-restore.sh` (mới) | Hai script |
| `deploy/smoke.sh` | Khối T09, đặt ngay trước khối T06-08 |
| `deploy/README.md` | Sao lưu, phục hồi, nâng cấp có đổi cấu trúc CSDL, dựng lại trên máy mới |

**Không làm:** lịch tự chạy, chép ra nơi khác, mã hóa tệp, tự xóa bản cũ, cảnh báo (09b); sao lưu kho S3; đổi `compose.yaml`, `.github/`, mã ứng dụng, migration; tách vai trò chạy migration. Thấy cần thì dừng và hỏi. Soát nêu rủi ro phải thêm tính năng mới mới đóng được thì mở issue, không làm trong vòng sửa.

## Khác bản tham khảo

| # | Lỗi còn mở ở #283 | Cách làm đã chốt |
|---|---|---|
| 1 | Khóa theo tệp của từng bản checkout | Khóa bằng `flock -n` trên **thư mục chứa tệp biến môi trường** (tệp đầu tiên trong `COMPOSE_ENV_FILES`, qua `realpath`). Mọi checkout của cùng một bản cài dùng chung tệp này. Khóa thư mục chứ không khóa tệp, vì sửa tệp có thể đổi inode. Không tạo tệp mới |
| 2 | Giá trị trong câu lỗi chính vào nhật ký PostgreSQL | Ngay sau khi tạo CSDL tạm, tài khoản `postgres` đặt `log_min_messages = panic` và `log_min_error_statement = panic` **cho riêng CSDL tạm** (`alter database … set`; vai trò `vpm` không tự đặt được). Nạp xong thì `alter database … reset all` **trước khi** đổi tên, vì thiết lập đi theo CSDL chứ không theo tên. Lỗi phía `pg_restore` vẫn vào tệp `600` |
| 3 | So tài khoản thiếu `locked_until` | Thêm phần `khóa tạm`: chỉ tính khi `locked_until` còn ở tương lai, để lần khóa đã hết hạn không bị báo. Lấy giờ **một lần** ở đầu pha 3 và dùng cho cả hai CSDL; mỗi bên tự gọi `now()` thì lần khóa hết hạn giữa hai câu bị báo nhầm |
| 4 | Quản trị duy nhất nằm trong danh sách phải khóa | Script **tự khóa** tài khoản lệch, không để người vận hành làm tay; tạo quản trị phục hồi bằng CLI khi `web` còn dừng. Xem "Tài khoản lệch" |
| 5 | Hai lần sao lưu cùng giây ở ca kiểm | Ca phục hồi hỏng dùng thư mục riêng |
| 6 | Phiên bản trong tên tệp lấy theo `VPM_VERSION` của phiên làm việc | Lấy từ thẻ ảnh của container `api` (kể cả container đang dừng). Không có container thì ghi `khong-ro` |

## Hợp đồng riêng

Hai script cần `COMPOSE_FILE`, `COMPOSE_ENV_FILES`; thiếu thì dừng, nêu tên biến. `COMPOSE_ENV_FILES` có nhiều tệp thì cách nhau bằng dấu phẩy; đường dẫn tương đối tính từ thư mục đang đứng.

| | `db-backup.sh <thư mục>` | `db-restore.sh <tệp .dump>` |
|---|---|---|
| Điều kiện | `postgres` đang chạy. Dịch vụ khác chạy hay dừng đều được | `web`, `api`, `worker` đã dừng; nếu không thì từ chối. Kiểm lại ngay trước khi đổi tên |
| Đầu ra màn hình | Dòng cuối là đường dẫn tệp | Danh sách tài khoản lệch, tên CSDL cũ được giữ |
| Tệp | `vpm-<YYYYMMDD-HHMMSS>-<phiên bản>.dump`, quyền `600`, thư mục `700` | – |
| Mã thoát 0 | Tệp đọc lại được trọn vẹn | Xong, và đã so được tài khoản, hoặc CSDL cũ không có bảng nào |
| Mã thoát 1 | Không có bản sao lưu mới dùng được, bản cũ nguyên vẹn. Tệp nào không gỡ được thì nêu tên | CSDL đang dùng nguyên vẹn và dùng được. CSDL tạm có thể còn sót, lần chạy sau tự xóa. Còn sót, hoặc chưa trả lại được giới hạn kết nối, thì câu báo phải nói ra |
| Mã thoát 3 | – | Đã phục hồi nhưng phải kiểm tài khoản trước khi mở `web`: **không so được** tài khoản (kể cả CSDL cũ mất bảng `user` mà còn bảng khác); hoặc bản sao lưu có ít migration hơn CSDL cũ, hay không đọc được số migration, vì API chạy sau có thể cấp lại quyền đã thu. Trường hợp sau vẫn khóa tài khoản lệch |
| Mã thoát 4 | – | Không rõ đã đổi tên CSDL chưa |

**Sửa sau soát lượt 1 của PR #322 (29/12/2026)**, thắng các dòng khác trong tệp này:
- **Tên có mã lần chạy** `<YYYYMMDD_HHMMSS>_<8 ký tự ngẫu nhiên>`: CSDL tạm `vpm_phuc_hoi_<mã>`, CSDL cũ `vpm_truoc_<mã>`. Lệnh đến muộn của lần trước chỉ đụng được CSDL mang mã của nó.
- **Giới hạn kết nối:** trước khi đọc CSDL cũ để so thì `alter database vpm connection limit 0` và ngắt mọi kết nối, để không ai ghi được từ lúc so tới lúc đổi tên. Mã 1 thì trả lại giới hạn cũ. CSDL cũ giữ giới hạn 0 sau khi đổi tên.
- **Ngoại lệ dùng `postgres`:** đọc CSDL cũ để so thì nối bằng `postgres`, trong giao dịch chỉ đọc, vì `vpm` đã bị chặn. Đọc giờ và danh sách CSDL thì dùng `vpm`.

**Sửa sau soát lượt 2 của PR #322 (29/12/2026)**, thắng cả đoạn lượt 1:
- **Khởi động lại `postgres`:** một lần ở pha 1, một lần khi hỏng ở pha 2–4, trước khi kết luận và dọn dẹp. Dừng container là dừng hẳn mọi lệnh đã gửi, nên không còn lệnh đến muộn.
- **Thứ tự pha 1:** khóa → ba dịch vụ đã dừng → khởi động lại `postgres` → đọc giới hạn kết nối, đang là 0 thì trả về `-1` ngay → rồi mới kiểm tệp, quyền, tham số. Thoát trước khi đọc được giới hạn thì báo là chưa kiểm được, kèm lệnh xem và lệnh mở.
- **Đã thay CSDL hay chưa chỉ xét bằng OID:** ghi OID của CSDL tạm khi tạo. Giao dịch đổi tên kiểm ngay bên trong rằng CSDL cũ có giới hạn 0 và `vpm` mang đúng OID đó, sai thì hủy cả giao dịch.
- **Mất liên lạc lúc kết luận:** ở pha 4 là mã 4. Ở pha 2, 3 là mã 1, vì chắc chắn chưa đổi tên, kèm câu "chưa xác nhận được" và các lệnh chạy tay. Lệnh đổi tên báo hỏng mà OID cho thấy đã đổi thì coi là xong.
- **So xong tài khoản thì in `Đã so xong tài khoản với CSDL cũ.` sau khi đổi tên.** Không có dòng này, hoặc mã 3, mã 4, hoặc CSDL cũ trống, thì phải kiểm tài khoản trước khi mở `web`.
- **`db-backup.sh`:** đã đặt tên tệp mà không xác nhận được là đã gỡ thì báo đường dẫn kèm chữ "đừng dùng".

**Sửa sau soát lượt 3 của PR #322 (29/12/2026, chủ dự án đồng ý)**, thắng các đoạn trên:
- **Chủ CSDL:** lúc chặn kết nối thì chuyển chủ `vpm` sang `postgres` trong cùng giao dịch, để chính vai trò `vpm` không mở lại được. Chưa đổi tên mà dừng thì trả chủ và giới hạn cùng lúc; lần chạy sau thấy còn lệch thì trả ngay ở pha 1.
- **Giá trị đọc từ PostgreSQL có dấu kết thúc**, thiếu dấu là không đọc được. OID so ngay trong PostgreSQL.
- **Một luật bỏ kiểm tài khoản:** mã 0, có dòng `Đã so xong tài khoản với CSDL cũ.`, và mọi lần chạy trước đều mã 1. Không có ngoại lệ khác.

**Sửa sau soát lượt 4 của PR #322 (30/12/2026)**, thắng các đoạn trên:
- **CSDL tạm** cũng thuộc `postgres`, giới hạn 0 từ đầu pha 3 tới lúc đổi tên; giao dịch đổi tên mới trả chủ `vpm` và giới hạn của CSDL cũ.
- **Mọi đầu ra** dùng để quyết định đều có dấu kết thúc hoặc được hỏi lại độc lập. Người vận hành so bằng từ, không so số.
- **Giới hạn kết nối đã biết** được giữ, kể cả khi chạy tay.

**Sửa sau soát lượt 5 của PR #322 (30/12/2026)**: số và danh sách người vận hành chép lại có `HET`; khóa tài khoản và thu hồi phiên được đọc lại trước khi đổi tên, sai thì mã 1. **Sau lượt 6**: đọc lại **mọi** tài khoản, tài khoản nào cũng phải giống hệt CSDL cũ hoặc đang bị khóa; chỉ in danh sách `id` khi cả hai phép đọc lại đều đạt.

Lỗi chi tiết của PostgreSQL chỉ nằm ở tệp `loi-sao-luu.*`, `loi-phuc-hoi.*` quyền `600`, màn hình chỉ có đường dẫn. Xong việc mà không lỗi thì xóa tệp này.

**`db-backup.sh`:** khóa → kiểm thư mục → `pg_dump -Fc` vào tệp tạm cùng thư mục → đọc lại toàn bộ bằng `pg_restore -f /dev/null` → `sync` → đặt tên bằng `ln -T` (từ chối khi tên đã có) → xóa tệp tạm.

**`db-restore.sh`**

| Pha | Việc | Hỏng thì |
|---|---|---|
| 1 Kiểm | Khóa; ba dịch vụ đã dừng; tệp đọc được | Mã 1, chưa đụng gì |
| 2 Nạp | Xóa CSDL tạm sót lại, tạo `vpm_phuc_hoi` với `owner vpm template template0`, tắt ghi lỗi, nạp bằng vai trò `vpm` với `--exit-on-error --single-transaction`; nạp xong phải có bảng `user` | Xóa CSDL tạm, mã 1 |
| 3 Chỉnh | Thu hồi mọi phiên; so tài khoản; khóa tài khoản lệch; bật lại ghi lỗi | Thu hồi, khóa hoặc bật lại hỏng: xóa CSDL tạm, mã 1. Chỉ phép **đọc để so** hỏng, ở CSDL nào cũng vậy: đi tiếp, nhớ mã 3 (bản sao lưu có cấu trúc cũ hơn script vẫn phải phục hồi được) |
| 4 Đổi tên | Một giao dịch: `vpm` → `vpm_truoc_<giờ>` (chủ là `postgres`, bỏ quyền nối của `public`), `vpm_phuc_hoi` → `vpm` | Cả hai tên giữ như cũ; xóa CSDL tạm; mã 1 |

Bị ngắt (Ctrl-C, mất điện) ở pha 1–3: CSDL đang dùng nguyên vẹn, CSDL tạm sót lại bị xóa ở lần chạy sau. Chỉ pha 4 mới đổi CSDL đang dùng.

**Tài khoản lệch.** Phục hồi đưa mật khẩu, vai trò, phạm vi, trạng thái khóa về lúc sao lưu: người đã bị khóa hoặc bị thu quyền sau lúc đó sẽ có lại quyền. So CSDL cũ với CSDL vừa nạp theo năm phần: `khóa`, `khóa tạm`, `mật khẩu`, `vai trò`, `phạm vi`. Câu `ACCESS` của bản tham khảo đã đủ, chỉ thêm `khóa tạm`:

| Phần | Gồm |
|---|---|
| `khóa` | `locked` |
| `khóa tạm` | `locked_until` khi còn ở tương lai |
| `mật khẩu` | `password_hash`, `must_change_password` |
| `vai trò` | Mã các vai trò **và** bộ quyền của từng vai trò (`role_permission`) |
| `phạm vi` | `all_stations`; trạm được gán kèm trạm con, như API; `customer_id` và `user_branch`; `team_id`; các nhóm đang làm trưởng |

| Trường hợp | Làm |
|---|---|
| Có ở cả hai, khác ít nhất một phần | Trong `vpm_phuc_hoi` đang `locked = false`: `locked = true`, `version + 1`, `updated_at`, một dòng `audit_log` (`entity = 'user'`, `field = 'locked'`, `source = 'SYSTEM'`). Đang khóa sẵn: không ghi gì. In `id <số>: <các phần>` |
| Chỉ có ở CSDL cũ | In `id <số>: không có trong bản sao lưu` |
| Chỉ có ở bản sao lưu | Khóa như trên, in `id <số>: không có ở CSDL cũ` |
| CSDL cũ chưa có bảng `user` (máy mới dựng) | Không so, không khóa ai, nói rõ, mã 0 |
| Câu so hỏng (ví dụ một trong hai CSDL ở cấu trúc khác) | Không khóa ai, in câu cảnh báo, mã 3 |

Chỉ in `id` và tên phần, không in tên đăng nhập, mã băm. Cuối cùng đếm tài khoản vai trò `ADMIN` chưa khóa; bằng 0 thì in câu "không còn quản trị nào đăng nhập được, tạo quản trị phục hồi trước khi mở web".

## Hướng dẫn trong `deploy/README.md`

Khối lệnh theo quy ước sẵn có: nối bằng `&&`, biến phải điền ở đầu khối, để trống thì dừng.

**Nâng cấp có đổi cấu trúc CSDL** (thay câu "chưa được nâng cấp" hiện nay; bước 1, 2 giữ nguyên, bước 2 in "đã đổi" thì đi đường này; **không kiểm được** thì vẫn dừng):
1. Lấy mã mới, `docker compose build` trước, để thời gian ngừng ngắn.
2. Dừng `web`, `worker`, `api` → sao lưu, chép lại đường dẫn tệp.
3. `docker compose up -d --wait api`: API tự migrate. Chưa chạy `worker`, `web`.
4. Đạt thì chạy `worker`, `web`, rồi "Kiểm sau khi chạy".

**Quay lại bản trước khi cấu trúc đã đổi:** dừng ba dịch vụ → `db-restore.sh` với tệp ở bước 2 → `git checkout "$OLD"`, đặt `VPM_VERSION` cũ → `up -d --no-build --wait api` → `worker`, `web`. Chưa mở `web` cho người dùng thì không mất gì, và mã 3 chấp nhận được vì chưa ai đổi được tài khoản. **Đã mở `web`** thì dữ liệu ghi từ lúc sao lưu sẽ mất: phải hỏi chủ dự án trước.

**Phục hồi vì sự cố:**
1. Dừng ba dịch vụ, sao lưu hiện trạng nếu còn đọc được, rồi phục hồi.
2. `up -d --wait api`, `web` vẫn dừng. Không còn quản trị nào chưa khóa thì tạo quản trị phục hồi tên mới: `docker compose exec api node apps/api/dist/cli/create-admin.js`.
3. Mã 3: chỉ mở `web` sau khi đã tự kiểm mọi tài khoản; không kiểm được thì khóa hết trừ quản trị phục hồi, bằng câu SQL ghi sẵn trong README.
4. Mở `web`, quản trị đăng nhập, xem từng tài khoản trong danh sách, chỉnh vai trò, phạm vi, cấp lại mật khẩu rồi mới mở khóa. Xong thì khóa tài khoản phục hồi nếu không dùng nữa.
5. Chạy `worker`.

Ghi rõ ba điều: phục hồi cần đúng `DATA_KEYS` của lúc sao lưu; bản sao lưu và CSDL `vpm_truoc_*` có dữ liệu cá nhân, xóa khi không cần; **thư nhận sau lúc sao lưu** không còn trong CSDL mà hộp thư có thể đã đánh dấu là đã đọc, nên Task 07 (nối hộp thư) phải có cách đọc lại từ một thời điểm.

Kho tệp sau khi phục hồi không cần làm gì: dòng thư trỏ tới tệp đã xóa vì hết hạn thì lượt 02:00 kế tiếp sửa lại (xóa tệp không có được coi là xong); tệp không còn dòng thư thì [Task 10](task-10-don-tep-khong-co-dong-thu.md) dọn khi quá hạn.

## Tiêu chí đạt

Ca chạy trong `smoke.sh` ở job `docker`. Giữ các ca của T06-13 cũ, đổi mã.

| ID | Ca | Khẳng định | Bỏ gì để đỏ |
|---|---|---|---|
| T09-01 | Sao lưu, đổi dữ liệu, tạo thêm bảng, phục hồi, chạy lại mọi dịch vụ | Dữ liệu đúng lúc sao lưu, bảng thêm không còn; API, `worker` khỏe; CSDL cũ được giữ, `vpm` không nối, không xóa được; phiên cũ nhận 401 | Bỏ câu thu hồi phiên |
| T09-02 | Tệp bị cắt nửa; `postgres` dừng lúc sao lưu; tên tệp đã có | Mã 1; CSDL và mọi bản sao lưu cũ nguyên từng byte; không còn `vpm_phuc_hoi`, không còn tệp tạm | Đổi `ln -T` thành `mv` |
| T09-03 | Chép thư mục `deploy/` sang chỗ khác, giữ khóa từ bản này, chạy cả hai script từ bản kia; rồi thả khóa chạy lại | Từ chối trước khi chạm CSDL, trước khi tạo tệp; thả khóa thì chạy được | Quay về khóa `compose.yaml` cạnh script |
| T09-04 | Bản sao lưu nạp hỏng vì CHECK, giá trị giả nằm ở `DETAIL`; bản khác nạp hỏng với giá trị giả **ngay trong câu lỗi chính** (ví dụ hàm trong CHECK ép kiểu chuỗi sang số) | Màn hình và nhật ký `postgres` không có giá trị giả; tệp lỗi `600` có giá trị đó (chứng tỏ phép kiểm có thứ để bắt) | Bỏ `log_min_messages` |
| T09-05 | Sau khi phục hồi xong | CSDL `vpm` không còn thiết lập riêng nào trong `pg_db_role_setting`; một câu lỗi cố ý lại hiện trong nhật ký | Bỏ `reset all` |
| T09-06 | Sau lúc sao lưu, mỗi tài khoản đổi đúng **một** thứ: khóa, khóa tạm còn hạn, khóa tạm đã hết hạn, mật khẩu, vai trò, quyền của vai trò, trạm, trạm con của trạm được gán, nhóm, làm trưởng nhóm, chi nhánh của người ký phía ngân hàng; một tài khoản đang khóa trong bản sao lưu mà nay đã mở; một tài khoản không đổi; một tài khoản tạo mới; một tài khoản chỉ có ở bản sao lưu | In đúng tập `id` và đúng phần; đúng các tài khoản phải khóa bị khóa, mỗi tài khoản vừa bị khóa một dòng nhật ký, `version` tăng 1; tài khoản khóa sẵn không tăng `version`, không có nhật ký; tài khoản không đổi và tài khoản có khóa tạm hết hạn không bị khóa | Bỏ từng phần trong câu so, mỗi lần một phần |
| T09-07 | Quản trị duy nhất nằm trong danh sách lệch | Script báo không còn quản trị; `web` dừng, `api` chạy: CLI tạo được quản trị phục hồi; mở `web`: người này đăng nhập, đổi mật khẩu tạm, mở khóa được quản trị cũ qua API; quản trị cũ bị từ chối đăng nhập trước lúc đó | Bỏ câu khóa |
| T09-08 | CSDL cũ thiếu cột mà câu so cần; CSDL cũ không có bảng nào; tệp sao lưu của một CSDL trống | Mã 3, có cảnh báo, đã phục hồi; mã 0, không khóa ai; mã 1, CSDL đang dùng nguyên vẹn | Bỏ nhánh |
| T09-09 | Phục hồi khi `api` đang chạy; chạy lại khi `vpm_phuc_hoi` còn sót | Từ chối, không đổi gì; phục hồi được | Bỏ kiểm dịch vụ |
| T09-10 | Quyền thư mục `700`, tệp `600`; thư mục có sẵn quyền khác | Đúng; từ chối, không tự đổi quyền | Bỏ `umask 077`; bỏ kiểm quyền thư mục |

Hai đường trong README (nâng cấp có đổi cấu trúc, quay lại) chưa có hai bản thật khác cấu trúc để thử trong CI: người làm giả lập bằng một migration thử trên nhánh tạm, dán log vào PR, không gộp migration đó.

## Bẫy

- Câu khóa tài khoản và dòng `audit_log` chạy trong **một** giao dịch ở `vpm_phuc_hoi`, bằng vai trò `vpm`. `audit_log.at` không có mặc định, `user_id` để trống, `old_value`, `new_value` ghi `false`, `true` như `auditDiff`.
- `alter database … rename` chạy được trong một giao dịch (đã xanh trên `postgres:17` ở CI của `1540ab8`); `create database`, `drop database` thì không. Trùng tên `vpm_truoc_<giờ>` vì hai lần phục hồi cùng giây thì cả giao dịch hủy, mã 1.
- Lấy container `api` bằng `docker compose ps -aq api`: thiếu `-a` thì không thấy container đã dừng, mà lúc nâng cấp `api` đã dừng trước khi sao lưu.
- `ln -T` là chốt chặn duy nhất cho tên trùng. Thêm bước kiểm "tệp đã có" trước đó thì cách làm đỏ của T09-02 không còn tác dụng.
- Máy làm việc không có Docker: đẩy nhánh sớm để CI kiểm. Trước đó chạy `bash -n`.
- `pg_restore` chạy bằng vai trò `vpm`; chỉ tạo, đặt thiết lập, đổi tên, xóa CSDL mới dùng `postgres`.
- `set -e` không dừng trong lệnh đứng sau `if`, `&&`, `||`; `export X=$(…)` che mất lỗi. Mỗi phép kiểm "không có" phải phân biệt "không thấy" với "lệnh hỏng" (dùng `lacks`, `no_secret`).
- `sort | uniq -u` chỉ tìm được dòng khác khi mỗi bên không có dòng lặp; giữ khóa `id|phần`.
- Đổi tên CSDL khi còn kết nối thì lỗi: `api`, `worker` phải dừng hẳn, và phiên `psql` của chính script phải nối vào `postgres`.
- Khối T09 làm `postgres` dừng, chạy lại; các khối sau của `smoke.sh` cần đủ bốn dịch vụ.
- Không in `docker compose config`, tên đăng nhập, mật khẩu tạm của CLI vào log CI (`::add-mask::`, tệp `$TMP/secrets`).

## Bằng chứng trong PR

Log job `docker`; dòng đỏ của T09-01 tới 10 theo cách của #283 (tệp vá trong nhánh, chạy một lần trên CI rồi hoàn lại); bảng sáu lỗi của #283 → ca; thời gian sao lưu, phục hồi và dung lượng tệp đo ở CI. Soát: Codex `gpt-6.3-astra` `high`, thêm lượt bảo mật.

**Chưa chạy thử khi viết kế hoạch:** mọi thứ khác bản tham khảo, nhất là hai thiết lập ghi lỗi theo CSDL (mục 2) và khóa thư mục (mục 1).

# 09b – Sao lưu tự động, để nơi khác (khung)

**Chờ:** chỗ đặt máy chủ (đặc tả 16.1 dòng 21) và Q8 ở [phần chung](README.md#câu-hỏi-chờ-chủ-dự-án). Đã chốt 29/12/2026: Q6 phương án A, Q7 phương án 1. **Phải xong trước khi chạy thật.**

Yêu cầu đã có ở đặc tả 11.5: mất tối đa 1 giờ dữ liệu, dựng lại trong 4 giờ; bản sao lưu để ở nơi khác, có mã hóa; giữ 30 bản ngày, 12 bản tháng; thử phục hồi mỗi quý.

## Thư gốc trong bản sao lưu (D29, Q6)

Bản sao lưu CSDL **không có** nội dung thư gốc: thư nằm ở kho S3, CSDL chỉ có đường dẫn và các trường đã trích, là phần D29 cho giữ. Câu hỏi chỉ về **bản sao của kho tệp**. Hệ thống xóa thư ở kho chính khi đủ 24 tháng, nhưng bản sao vẫn còn thư đó cho tới khi chính bản sao hết hạn.

| Phương án | Thư gốc tồn tại lâu nhất | Mất kho tệp chính thì | Ghi chú |
|---|---|---|---|
| **A. Sao lưu thư gốc, chỉ giữ bản ngày 30 ngày (đề xuất)** | 24 tháng + 30 ngày | Lấy lại được hết | Sửa D29, 11.5, 11.9 một câu: "bản sao lưu giữ thêm tối đa 30 ngày" |
| B. Không sao lưu thư gốc | Đúng 24 tháng | Chỉ tải lại được thư còn trong hộp thư; các trường đã trích vẫn còn trong CSDL | Rẻ nhất. Xem lại thư cũ hoặc chạy lại mẫu có thể không được |
| C. Giữ như mọi tệp khác: 30 bản ngày và 12 bản tháng | Khoảng 36 tháng | Lấy lại được hết | Trái D29, phải đổi quyết định |

Đề xuất A: vẫn cứu được thư khi hỏng kho, phần giữ thêm ngắn và nói rõ được với ngân hàng. Ảnh hiện trường, chữ ký (GĐ3 trở đi) theo 11.5, không theo giới hạn này; nên để thư gốc ở bucket hoặc tiền tố riêng để đặt hạn riêng.

## Cách đạt "mất tối đa 1 giờ" (Q7)

| Phương án | Ưu | Nhược |
|---|---|---|
| **1. Bản đầy đủ mỗi 30 phút bằng `db-backup.sh`, chép ra nơi khác (đề xuất lúc đầu)** | Dùng lại 09a, dễ thử, ít thứ hỏng. CSDL còn nhỏ | Khác chữ của 11.5 ("nhật ký giao dịch liên tục"). CSDL lớn lên thì phải chuyển sang 2 |
| 2. Bản đầy đủ hằng ngày kèm nhật ký giao dịch | Đúng chữ 11.5, phục hồi được tới từng phút | Thêm công cụ, thêm bước phục hồi. Tra 28/12/2026: pgBackRest (MIT) từng dừng bảo trì tháng 4/2026 rồi chạy lại, WAL-G (Apache) nguồn nói còn, nguồn nói ngừng: phải tra lại ở kho gốc |

Đề xuất 1 kèm ngưỡng chuyển sang 2: một lần sao lưu quá 5 phút, hoặc tệp quá 2 GB. Hai số này là ước lượng, đo thật rồi chỉnh.

## Việc khác của 09b
Công cụ mã hóa và chép ra ngoài (ứng viên `restic`, BSD-2, có kho S3; tra lại phiên bản, lỗ hổng, lệnh xóa bản cũ lúc viết chi tiết); chỗ cất khóa giải mã và `DATA_KEYS` ngoài máy chủ; cảnh báo khi quá 2 giờ không có bản mới; Uptime Kuma; phiếu thử phục hồi mỗi quý; kiểm bản tệp và bản CSDL lệch giờ nhau.
