#!/usr/bin/env bash
# Đưa CSDL về đúng lúc sao lưu. Cách dùng, cách xử lý từng mã thoát ở deploy/README.md.
#
#   bash deploy/db-restore.sh <tệp .dump>
#
# Nạp vào một CSDL tạm, xong trọn vẹn mới đổi tên thay cho CSDL đang dùng; CSDL cũ được giữ lại. Mọi phiên
# đăng nhập bị thu hồi. Tài khoản khác với CSDL cũ bị khóa tới khi quản trị xem lại, để người đã bị khóa
# hay bớt quyền sau lúc sao lưu không có lại quyền.
#
# Mã thoát: 0 xong; 1 chưa đổi gì, CSDL đang dùng vẫn nguyên; 3 đã phục hồi nhưng không so được tài khoản;
# 4 không rõ đã đổi tên CSDL chưa.
set -euo pipefail
umask 077

die() {
  echo "db-restore: $1" >&2
  exit 1
}

for name in COMPOSE_FILE COMPOSE_ENV_FILES; do
  [ -n "${!name:-}" ] || die "thiếu biến $name, xem deploy/README.md"
done
[ $# -eq 1 ] || die 'cách dùng: db-restore.sh <tệp .dump>'
file=$1
[ -s "$file" ] || die "không có tệp $file, hoặc tệp trống"

# --- Pha 1: kiểm ---

# Khóa chung với db-backup.sh, tự nhả khi script và mọi lệnh con của nó kết thúc. Khóa thư mục của tệp
# biến môi trường vì mọi bản mã của cùng một bản cài đều dùng tệp đó.
env_file=$(realpath -e "${COMPOSE_ENV_FILES%%,*}") || die 'không thấy tệp ở COMPOSE_ENV_FILES'
exec 9<"$(dirname "$env_file")"
flock -n 9 || die 'đang có lần sao lưu hoặc phục hồi khác, chưa làm gì'

# Chỉ nhận trạng thái chắc chắn đã dừng. Container đang khởi động lại liên tục cũng là đang chạy.
ids=$(docker compose ps -aq web api worker) || die 'không hỏi được trạng thái dịch vụ, chưa làm gì'
states=
if [ -n "$ids" ]; then
  # shellcheck disable=SC2086 # mỗi ID một đối số
  states=$(docker inspect -f '{{.State.Status}}' $ids) ||
    die 'không hỏi được trạng thái dịch vụ, chưa làm gì'
fi
for state in $states; do
  case $state in
    exited | created | dead) ;;
    *) die 'phải dừng web, api, worker trước: docker compose stop web api worker' ;;
  esac
done

# Lỗi của PostgreSQL có thể kèm giá trị của dòng dữ liệu, nên không in ra màn hình.
errors=$(mktemp "$(dirname "$file")/loi-phuc-hoi.XXXXXX") || die 'không tạo được tệp ghi lỗi'
trap 'rm -f "$errors"' EXIT
in_postgres() { docker compose exec -T postgres "$@" 2>>"$errors"; }
# sql <vai trò> <CSDL> <câu lệnh>
sql() { in_postgres psql -U "$1" -d "$2" -v ON_ERROR_STOP=1 -Atqc "$3" </dev/null; }

# Tên `vpm_phuc_hoi` chỉ script này dùng: còn sót lại nghĩa là lần phục hồi trước dở dang.
drop_temp() { sql postgres postgres 'drop database if exists vpm_phuc_hoi with (force)'; }
# Chỉ gọi khi chắc chắn CSDL đang dùng chưa đổi.
failed() {
  trap - EXIT
  drop_temp || echo 'db-restore: chưa xóa được CSDL tạm vpm_phuc_hoi, lần chạy sau sẽ xóa' >&2
  die "$1, CSDL đang dùng vẫn nguyên. Chi tiết, có thể kèm dữ liệu thật, ở $errors"
}

# Không dựng lại container có sẵn: bản mã đang mở có thể khác bản đang chạy.
docker compose up -d --no-recreate --wait postgres || failed 'không chạy được postgres'
in_postgres pg_restore --list <"$file" >/dev/null || failed 'tệp sao lưu không đọc được'

# --- Pha 2: nạp vào CSDL tạm ---

drop_temp || failed 'không xóa được CSDL tạm còn sót'
sql postgres postgres 'create database vpm_phuc_hoi owner vpm template template0' ||
  failed 'không tạo được CSDL tạm'
# Câu lỗi lúc nạp có thể kèm dữ liệu, nên CSDL tạm không ghi lỗi vào nhật ký của postgres.
sql postgres postgres '
  alter database vpm_phuc_hoi set log_min_messages = panic;
  alter database vpm_phuc_hoi set log_min_error_statement = panic' ||
  failed 'không tắt được việc ghi lỗi'
in_postgres pg_restore -U vpm -d vpm_phuc_hoi --exit-on-error --single-transaction <"$file" ||
  failed 'phục hồi hỏng'

HAS_USERS="select to_regclass('public.\"user\"') is not null"
[ "$(sql vpm vpm_phuc_hoi "$HAS_USERS")" = t ] || failed 'bản sao lưu không có bảng tài khoản'

# --- Pha 3: thu hồi phiên, khóa tài khoản lệch ---

sql vpm vpm_phuc_hoi 'update user_session set revoked_at = now() where revoked_at is null' ||
  failed 'không thu hồi được phiên đăng nhập'

# Một mốc giờ cho cả hai CSDL, để lần khóa tạm hết hạn giữa hai câu không bị coi là khác.
at=$(sql postgres postgres 'select now()') || failed 'không lấy được giờ'

# Mỗi tài khoản năm dòng `id|phần|mã băm`. Phạm vi trạm tính cả trạm con, như API.
ACCESS="
with recursive scoped (user_id, station_id) as (
  select user_id, station_id from user_station
  union
  select p.user_id, s.id from station s join scoped p on s.parent_id = p.station_id
)
select u.id || '|' || part.name || '|' || md5(coalesce(part.value, ''))
from \"user\" u cross join lateral (values
  (1, 'khóa',
    u.locked::text),
  (2, 'khóa tạm',
    case when u.locked_until > '$at' then u.locked_until::text end),
  (3, 'mật khẩu', row(
    u.password_hash,
    u.must_change_password
  )::text),
  (4, 'vai trò', (
    select array_agg(row(r.code, (
      select array_agg(p.permission order by p.permission)
      from role_permission p
      where p.role_id = r.id
    ))::text order by r.code)
    from user_role x join role r on r.id = x.role_id
    where x.user_id = u.id
  )::text),
  (5, 'phạm vi', row(
    u.all_stations,
    (select array_agg(s.station_id order by s.station_id)
      from scoped s
      where s.user_id = u.id),
    u.customer_id,
    (select array_agg(b.branch_id order by b.branch_id)
      from user_branch b
      where b.user_id = u.id),
    u.team_id,
    (select array_agg(t.id order by t.id)
      from team t
      where t.lead_user_id = u.id)
  )::text)
) part (n, name, value)
order by u.id, part.n"

# compare <kết quả ở CSDL cũ> <kết quả ở CSDL tạm>: mỗi tài khoản lệch một dòng `id|các phần`.
# Nối thêm "" để awk so mã băm như chữ: mã chỉ gồm chữ số, hay dạng 1e5, thì awk so như số.
compare() {
  awk -F'|' '
    $1 == "" { next }
    FILENAME == ARGV[1] { old[$1, $2] = $3; in_old[$1]; next }
    { in_new[$1] }
    $1 in in_old && old[$1, $2] "" != $3 "" { parts[$1] = parts[$1] (parts[$1] ? ", " : "") $2 }
    END {
      for (id in in_old) if (!(id in in_new)) print id "|không có trong bản sao lưu"
      for (id in in_new) if (!(id in in_old)) print id "|không có ở CSDL cũ"
      for (id in parts) print id "|" parts[id]
    }' <(printf '%s\n' "$1") <(printf '%s\n' "$2") | sort -t'|' -k1,1n
}

# Dịch vụ đã dừng nên hai CSDL không đổi nữa. Chỉ phép đọc để so được phép hỏng, vì bản sao lưu có thể có
# cấu trúc cũ hơn. Mọi thứ cần báo thì in trước khi đổi tên, để không mất nếu bước đó hỏng.
code=3
case $(sql vpm vpm "$HAS_USERS") in
  f)
    code=0
    echo 'CSDL cũ chưa có bảng tài khoản: không so, không khóa ai.'
    ;;
  t)
    if before=$(sql vpm vpm "$ACCESS") && after=$(sql vpm vpm_phuc_hoi "$ACCESS"); then
      code=0
      changed=$(compare "$before" "$after") || failed 'không so được hai danh sách tài khoản'
      if [ -z "$changed" ]; then
        echo 'Không tài khoản nào khác với CSDL cũ.'
      else
        changed_ids=$(cut -d'|' -f1 <<<"$changed" | paste -sd,) ||
          failed 'không lấy được danh sách tài khoản lệch'
        # Nhật ký ghi như `auditDiff` của API: `version` không ghi.
        sql vpm vpm_phuc_hoi "
          with newly_locked as (
            update \"user\"
            set locked = true, version = version + 1, updated_at = now(), updated_by = null
            where id in ($changed_ids)
              and not locked
            returning id
          )
          insert into audit_log (entity, entity_id, field, old_value, new_value, user_id, at, source)
          select 'user', id::text, 'locked', 'false', 'true', null, now(), 'SYSTEM'
          from newly_locked" || failed 'không khóa được tài khoản lệch'
        echo 'Tài khoản khác với CSDL cũ. Tài khoản nào có trong bản sao lưu thì đang bị khóa:'
        sed 's/^\([0-9]*\)|/  id \1: /' <<<"$changed"
      fi
    fi
    ;;
esac
if [ "$code" = 3 ]; then
  echo 'CẢNH BÁO: KHÔNG so được tài khoản với CSDL cũ, chưa khóa ai. Tự kiểm trạng thái khóa, mật khẩu,'
  echo "vai trò, phạm vi của mọi tài khoản trước khi mở web. Chi tiết ở $errors"
fi

admins=$(sql vpm vpm_phuc_hoi "
  select count(*) from \"user\" u
  where not u.locked
    and exists (
      select from user_role x join role r on r.id = x.role_id
      where x.user_id = u.id and r.code = 'ADMIN'
    )") || admins=
case $admins in
  '') echo 'CẢNH BÁO: không đếm được quản trị chưa khóa, tự kiểm trước khi mở web.' ;;
  0) echo 'CẢNH BÁO: không còn quản trị nào đăng nhập được, tạo quản trị phục hồi trước khi mở web.' ;;
esac

# Thiết lập đi theo CSDL chứ không theo tên, nên phải bỏ trước khi đổi tên.
sql postgres postgres 'alter database vpm_phuc_hoi reset all' || failed 'không bật lại được việc ghi lỗi'

# --- Pha 4: đổi tên. Chỉ pha này chạm vào CSDL đang dùng ---

old=vpm_truoc_$(date +%Y%m%d_%H%M%S) || failed 'không lấy được giờ'
unknown() {
  trap - EXIT
  {
    echo 'db-restore: không rõ đã đổi tên CSDL chưa. ĐỪNG mở dịch vụ, xem danh sách CSDL trước:'
    echo '  docker compose exec postgres psql -U postgres -lqt'
    echo "Có $old là đã phục hồi xong, không có là chưa đổi gì."
    echo "Chi tiết, có thể kèm dữ liệu thật, ở $errors"
  } >&2
  exit 4
}
# Các lệnh trong một lần gọi là một giao dịch: không lúc nào thiếu CSDL `vpm`, hay CSDL cũ còn mở cho vai
# trò `vpm`.
if ! sql postgres postgres "
  alter database vpm rename to $old;
  alter database $old owner to postgres;
  revoke connect on database $old from public;
  alter database vpm_phuc_hoi rename to vpm"; then
  # Mất kết nối sau khi máy chủ đã ghi thì lệnh cũng báo hỏng, nên phải hỏi lại.
  found=$(sql postgres postgres "
    select count(*) filter (where datname = 'vpm_phuc_hoi')
      || ' ' || count(*) filter (where datname = '$old')
    from pg_database") || unknown
  case $found in
    '0 1') ;;
    '1 '*)
      # Không thêm `if exists`: lệnh đổi tên còn chạy dở thì lệnh này chờ nó xong, rồi báo không có CSDL
      # tạm nếu đã đổi. Xóa được thì chắc chắn chưa đổi và không đổi được nữa.
      sql postgres postgres 'drop database vpm_phuc_hoi with (force)' || unknown
      failed 'không đổi được tên CSDL'
      ;;
    *) unknown ;;
  esac
fi

# CSDL đã đổi: từ đây không được thoát mã 1, kể cả khi không in được ra màn hình.
set +e
[ "$code" = 0 ] || trap - EXIT
echo 'Đã phục hồi. Mọi phiên đăng nhập đã bị thu hồi.'
echo "CSDL cũ giữ ở $old, khi chắc chắn không cần nữa thì xóa bằng:"
echo "  docker compose exec postgres dropdb -U postgres $old"
exit "$code"
