#!/usr/bin/env bash
# Đưa CSDL về đúng lúc sao lưu. Cách dùng, cách xử lý từng mã thoát ở deploy/README.md.
#
#   bash deploy/db-restore.sh <tệp .dump>
#
# Nạp vào một CSDL tạm, xong trọn vẹn mới đổi tên thay cho CSDL đang dùng; CSDL cũ được giữ lại. Mọi phiên
# đăng nhập bị thu hồi. Tài khoản khác với CSDL cũ bị khóa tới khi quản trị xem lại, để người đã bị khóa
# hay bớt quyền sau lúc sao lưu không có lại quyền.
#
# Mã thoát: 0 xong; 1 chưa phục hồi, CSDL đang dùng vẫn nguyên; 3 đã phục hồi nhưng phải kiểm tài khoản
# trước khi mở `web`; 4 không rõ đã đổi tên CSDL chưa.
set -euo pipefail
umask 077

# Pha quyết định mã thoát, xem `finish`: KIEM, NAP, SO, DOI, XONG.
phase=KIEM
reason='bị ngắt hoặc gặp lỗi ngoài dự kiến'
result=3
errors=
created= # có thể đã tạo CSDL tạm
limited= # CSDL đang dùng có thể đang bị chặn kết nối

# Không in được ra màn hình thì vẫn làm tiếp, không đổi mã thoát.
say() { printf '%s\n' "$@" 2>/dev/null || :; }
warn() { say "$@" >&2; }
fail() {
  reason=$1
  exit 1
}

# Lỗi của PostgreSQL có thể kèm giá trị của dòng dữ liệu, nên không in ra màn hình.
in_postgres() { docker compose exec -T postgres "$@" 2>>"$errors"; }
# sql <vai trò> <CSDL> <câu lệnh>
sql() { in_postgres psql -U "$1" -d "$2" -v ON_ERROR_STOP=1 -Atqc "$3" </dev/null; }

# Chỗ duy nhất dọn dẹp và chọn mã thoát.
finish() {
  trap - EXIT
  trap : INT TERM HUP
  set +e
  local code=1 by_hand='  docker compose exec postgres psql -U postgres'
  case $phase in
    XONG) code=$result ;;
    DOI)
      code=4
      warn "db-restore: không rõ đã đổi tên CSDL chưa. ĐỪNG mở dịch vụ, ĐỪNG chạy lại script. Chạy lệnh này trước:" \
        "$by_hand -c 'drop database $temp with (force)'" \
        'Xóa được là chắc chắn chưa đổi: chạy lệnh dưới đây, rồi phục hồi lại từ đầu.' \
        "$by_hand -c '$reopen'" \
        'Báo không có CSDL đó thì xem danh sách CSDL:' \
        "$by_hand -lqt" \
        "Có $old là đã phục hồi xong, làm tiếp như mã thoát $result." \
        'Mọi trường hợp khác: giữ nguyên, không mở dịch vụ, hỏi người phụ trách.'
      ;;
    *)
      if [ "$phase" = KIEM ]; then
        warn "db-restore: $reason. Chưa làm gì."
      else
        warn "db-restore: $reason. CSDL đang dùng vẫn nguyên."
      fi
      if [ -n "$limited" ] && ! sql postgres postgres "$reopen"; then
        warn 'CSDL đang dùng CÒN BỊ CHẶN KẾT NỐI. Chạy lệnh này xong mới mở được dịch vụ:' \
          "$by_hand -c '$reopen'"
      fi
      if [ -n "$created" ] && ! sql postgres postgres "drop database if exists $temp with (force)"; then
        warn "Chưa xóa được CSDL tạm $temp. Lần chạy sau tự xóa, muốn xóa ngay thì chạy:" \
          "$by_hand -c 'drop database if exists $temp with (force)'"
      fi
      ;;
  esac
  if [ "$code" = 0 ]; then
    rm -f "$errors"
  elif [ -n "$errors" ]; then
    warn "Chi tiết, có thể kèm dữ liệu thật, ở $errors"
  fi
  exit "$code"
}
trap finish EXIT
# `finish` chọn lại mã thoát. Chỉ khi tín hiệu đến đúng lúc `finish` vừa bắt đầu thì 130 mới lọt ra ngoài: là
# "bị giết giữa chừng", không được là mã 1.
trap 'exit 130' INT TERM HUP
trap '' PIPE

for name in COMPOSE_FILE COMPOSE_ENV_FILES; do
  [ -n "${!name:-}" ] || fail "thiếu biến $name, xem deploy/README.md"
done
[ $# -eq 1 ] || fail 'cách dùng: db-restore.sh <tệp .dump>'

# Mỗi lần chạy dùng tên CSDL riêng: lệnh của lần trước đến muộn không đụng được CSDL của lần này.
run=$(date +%Y%m%d_%H%M%S)_$(od -An -N4 -tx1 /dev/urandom | tr -d ' \n')
[[ $run =~ ^[0-9]{8}_[0-9]{6}_[0-9a-f]{8}$ ]] || fail 'không tạo được mã lần chạy'
temp=vpm_phuc_hoi_$run
old=vpm_truoc_$run
say "Mã lần chạy: $run"

# --- KIEM: không đụng gì, chỉ mở lại CSDL đang dùng nếu lần trước để nó bị chặn ---

# Khóa chung với db-backup.sh, tự nhả khi script và mọi lệnh con của nó kết thúc. Khóa thư mục của tệp
# biến môi trường vì mọi bản mã của cùng một bản cài đều dùng tệp đó.
env_file=$(realpath -e "${COMPOSE_ENV_FILES%%,*}") || fail 'không thấy tệp ở COMPOSE_ENV_FILES'
exec 9<"$(dirname "$env_file")"
flock -n 9 || fail 'đang có lần sao lưu hoặc phục hồi khác'

# Người khác ghi được vào thư mục thì thay được tệp giữa lúc kiểm và lúc nạp.
file=$(realpath -e "$1") || fail "không có tệp $1"
[ -s "$file" ] || fail "tệp $file trống"
dir=$(dirname "$file")
owner=$(stat -c %u "$file") || fail "không đọc được quyền của $file"
access=$(stat -c '%a %u' "$dir") || fail "không đọc được quyền của $dir"
[ "$access" = "700 $EUID" ] ||
  fail "thư mục chứa tệp sao lưu phải có quyền 700 và thuộc tài khoản đang chạy script: $dir"
[ "$owner" = "$EUID" ] || fail "tệp sao lưu phải thuộc tài khoản đang chạy script: $file"

# Chỉ nhận trạng thái chắc chắn đã dừng. Container đang khởi động lại liên tục cũng là đang chạy.
check_services() {
  local ids states state
  ids=$(docker compose ps -aq web api worker) || fail 'không hỏi được trạng thái dịch vụ'
  [ -n "$ids" ] || return 0
  # shellcheck disable=SC2086 # mỗi ID một đối số
  states=$(docker inspect -f '{{.State.Status}}' $ids) || fail 'không hỏi được trạng thái dịch vụ'
  for state in $states; do
    case $state in
      exited | created | dead) ;;
      *) fail 'phải dừng web, api, worker trước: docker compose stop web api worker' ;;
    esac
  done
}
check_services

errors=$(mktemp "$dir/loi-phuc-hoi.XXXXXX") || fail 'không tạo được tệp ghi lỗi'
# Không dựng lại container có sẵn: bản mã đang mở có thể khác bản đang chạy.
docker compose up -d --no-recreate --wait postgres || fail 'không chạy được postgres'
limit=$(sql vpm postgres "select datconnlimit from pg_database where datname = 'vpm'") ||
  fail 'không đọc được giới hạn kết nối của CSDL vpm'
[[ $limit =~ ^(-1|[0-9]+)$ ]] || fail 'không đọc được giới hạn kết nối của CSDL vpm'
# Giới hạn 0 thì API không chạy được, nên chỉ có thể do một lần phục hồi bị ngắt để lại: trả về -1 dù lần
# này dừng ở đâu.
if [ "$limit" = 0 ]; then
  reopen='alter database vpm connection limit -1'
  limited=1
else
  reopen="alter database vpm connection limit $limit"
fi
in_postgres pg_restore --list <"$file" >/dev/null || fail 'tệp sao lưu không đọc được'

# --- NAP: nạp vào CSDL tạm ---

phase=NAP
leftovers=$(sql vpm postgres "
  select datname from pg_database
  where datname ~ '^vpm_phuc_hoi_[0-9]{8}_[0-9]{6}_[0-9a-f]{8}\$'") ||
  fail 'không tìm được CSDL tạm còn sót'
for name in $leftovers; do
  sql postgres postgres "drop database if exists $name with (force)" ||
    fail 'không xóa được CSDL tạm còn sót'
done
created=1
sql postgres postgres "create database $temp owner vpm template template0" || fail 'không tạo được CSDL tạm'
# Câu lỗi lúc nạp có thể kèm dữ liệu, nên CSDL tạm không ghi lỗi vào nhật ký của postgres.
sql postgres postgres "
  alter database $temp set log_min_messages = panic;
  alter database $temp set log_min_error_statement = panic" || fail 'không tắt được việc ghi lỗi'
in_postgres pg_restore -U vpm -d "$temp" --exit-on-error --single-transaction <"$file" || fail 'phục hồi hỏng'
has_users=$(sql vpm "$temp" "select to_regclass('public.\"user\"') is not null") ||
  fail 'không đọc được CSDL tạm'
[ "$has_users" = t ] || fail 'bản sao lưu không có bảng tài khoản'

# --- SO: thu hồi phiên, khóa tài khoản lệch ---

phase=SO
sql vpm "$temp" 'update user_session set revoked_at = now() where revoked_at is null' ||
  fail 'không thu hồi được phiên đăng nhập'
# Một mốc giờ cho cả hai CSDL, để lần khóa tạm hết hạn giữa hai câu không bị coi là khác.
at=$(sql vpm postgres 'select now()') || fail 'không lấy được giờ'

# Từ đây tới lúc đổi tên không ai được ghi vào CSDL đang dùng, nếu không thì thay đổi quyền ghi sau lúc
# so sẽ mất mà không ai biết. Giới hạn 0 chặn mọi vai trò trừ quản trị `postgres`, và đi theo CSDL sau khi
# đổi tên. Ba lệnh riêng: giới hạn phải có hiệu lực rồi mới ngắt, ngắt xong mới đếm lại.
limited=1
sql postgres postgres 'alter database vpm connection limit 0' || fail 'không chặn được kết nối mới'
sql postgres postgres "
  select pg_terminate_backend(pid, 10000) from pg_stat_activity where datname = 'vpm'" >/dev/null ||
  fail 'không ngắt được kết nối đang có'
connections=$(sql postgres postgres "
  select count(*) from pg_stat_activity where datname = 'vpm' and backend_type = 'client backend'") ||
  fail 'không đếm được kết nối còn lại'
[ "$connections" = 0 ] || fail 'còn kết nối tới CSDL đang dùng'

# Đọc CSDL cũ: vai trò `vpm` đã bị chặn nên phải nối bằng `postgres`, rồi chỉ dùng quyền của `vpm`.
sql_old() {
  sql postgres vpm "begin isolation level repeatable read, read only; set local role vpm; $1; commit"
}

# Mỗi tài khoản năm dòng `id|phần|mã băm`, rồi dòng `HET|<số tài khoản>` để biết đã đọc trọn vẹn. Phạm vi
# trạm tính cả trạm con, như API.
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
order by u.id, part.n;
select 'HET|' || count(*) from \"user\""

# list_ok <danh sách>: đủ năm phần cho từng tài khoản, đúng dạng, không lặp, có dòng kết thúc đúng số.
list_ok() {
  local code=0
  awk -F'|' '
    BEGIN { split("khóa,khóa tạm,mật khẩu,vai trò,phạm vi", names, ","); for (i in names) known[names[i]] }
    ended { bad = 1; next }
    $1 == "HET" && NF == 2 { ended = 1; total = $2; next }
    NF != 3 || $1 == "" || $1 ~ /[^0-9]/ || !($2 in known) { bad = 1; next }
    length($3) != 32 || $3 ~ /[^0-9a-f]/ || (($1, $2) in seen) { bad = 1; next }
    { seen[$1, $2]; parts++; if (!($1 in ids)) { ids[$1]; count++ } }
    END { exit (bad || !ended || total "" != (count + 0) "" || parts != 5 * count) ? 3 : 0 }' <<<"$1" || code=$?
  [ "$code" = 0 ] || [ "$code" = 3 ] || fail 'không kiểm được danh sách tài khoản'
  return "$code"
}

# compare <danh sách ở CSDL cũ> <danh sách ở CSDL tạm>: dòng đầu `0|<số dòng sau đó>`, rồi mỗi tài khoản
# lệch một dòng `id|các phần`. Nối thêm "" để awk so mã băm như chữ: mã chỉ gồm chữ số, hay dạng 1e5, thì
# awk so như số.
compare() {
  awk -F'|' '
    function report(id, text) { print id "|" text; n++ }
    $1 == "HET" { ended++; next }
    !ended { old[$1, $2] = $3; in_old[$1]; next }
    { in_new[$1] }
    $1 in in_old && old[$1, $2] "" != $3 "" { parts[$1] = parts[$1] (parts[$1] ? ", " : "") $2 }
    END {
      for (id in in_old) if (!(id in in_new)) report(id, "không có trong bản sao lưu")
      for (id in in_new) if (!(id in in_old)) report(id, "không có ở CSDL cũ")
      for (id in parts) report(id, parts[id])
      print "0|" n + 0
    }' <<<"$1"$'\n'"$2" | sort -t'|' -k1,1n
}

# Có bảng tài khoản không, và có bao nhiêu bảng.
SHAPE="
select (to_regclass('public.\"user\"') is not null)::text || ' ' || count(*)
from pg_class c join pg_namespace n on n.oid = c.relnamespace
where c.relkind in ('r', 'p') and n.nspname !~ '^pg_' and n.nspname <> 'information_schema'"
MIGRATIONS='select count(*) from drizzle.__drizzle_migrations'

# Chỉ các phép đọc để so được phép hỏng, vì bản sao lưu có thể có cấu trúc cũ hơn: khi đó mã 3. Mọi thứ cần
# báo thì in trước khi đổi tên, để không mất nếu bước đó hỏng.
warning=
not_compared() { warning="KHÔNG so được tài khoản với CSDL cũ ($1), chưa khóa ai."; }
if ! shape=$(sql_old "$SHAPE"); then
  not_compared 'không đọc được CSDL cũ'
elif [ "$shape" = 'false 0' ]; then
  say 'CSDL cũ chưa có bảng nào: không so, không khóa ai.' \
    'Trước khi mở web: làm mục "Kiểm tài khoản trước khi mở web" ở deploy/README.md.'
elif [[ $shape != 'true '* ]]; then
  not_compared 'CSDL cũ có dữ liệu nhưng không có bảng tài khoản'
elif ! before=$(sql_old "$ACCESS") || ! list_ok "$before"; then
  not_compared 'không đọc được trọn vẹn tài khoản ở CSDL cũ'
elif ! after=$(sql vpm "$temp" "$ACCESS") || ! list_ok "$after"; then
  not_compared 'không đọc được trọn vẹn tài khoản ở bản sao lưu'
else
  changed=$(compare "$before" "$after") || fail 'không so được hai danh sách tài khoản'
  mapfile -t lines <<<"$changed"
  [ "${lines[0]}" = "0|$((${#lines[@]} - 1))" ] || fail 'không so được trọn vẹn hai danh sách tài khoản'
  if [ "${#lines[@]}" -eq 1 ]; then
    say 'Không tài khoản nào khác với CSDL cũ.'
  else
    ids=
    for line in "${lines[@]:1}"; do ids+=${ids:+,}${line%%|*}; done
    # Nhật ký ghi như `auditDiff` của API: `version` không ghi.
    sql vpm "$temp" "
      with newly_locked as (
        update \"user\"
        set locked = true, version = version + 1, updated_at = now(), updated_by = null
        where id in ($ids)
          and not locked
        returning id
      )
      insert into audit_log (entity, entity_id, field, old_value, new_value, user_id, at, source)
      select 'user', id::text, 'locked', 'false', 'true', null, now(), 'SYSTEM'
      from newly_locked" || fail 'không khóa được tài khoản lệch'
    say 'Tài khoản khác với CSDL cũ, bị khóa trong bản phục hồi:'
    for line in "${lines[@]:1}"; do say "  id ${line%%|*}: ${line#*|}"; done
  fi
  # Hai bên giống nhau vẫn chưa đủ: migration chạy sau lúc phục hồi có thể cấp lại quyền đã thu.
  if ! done_old=$(sql_old "$MIGRATIONS") || ! done_new=$(sql vpm "$temp" "$MIGRATIONS") ||
    ! [[ "$done_old $done_new" =~ ^[0-9]+\ [0-9]+$ ]]; then
    warning='không đọc được số migration, nên không biết API có chạy thêm migration không.'
  elif [ "$done_new" -lt "$done_old" ]; then
    warning='bản sao lưu thiếu migration mà CSDL cũ đã chạy.'
  fi
  if [ -n "$warning" ]; then
    warning+=' API bản mới sẽ chạy migration, có thể cấp lại quyền đã thu: phải xem lại quyền của từng vai trò sau khi api chạy xong.'
  fi
fi
if [ -z "$warning" ]; then
  result=0
else
  say "CẢNH BÁO: $warning" 'Trước khi mở web: làm mục "Kiểm tài khoản trước khi mở web" ở deploy/README.md.'
fi

# <quản trị chưa khóa> <trong đó không bị khóa tạm>
admins=$(sql vpm "$temp" "
  select count(*) || ' ' || count(*) filter (where u.locked_until is null or u.locked_until <= now())
  from \"user\" u
  where not u.locked
    and exists (
      select from user_role x join role r on r.id = x.role_id
      where x.user_id = u.id and r.code = 'ADMIN'
    )") || admins=
case $admins in
  '') say 'CẢNH BÁO: không đếm được quản trị chưa khóa, tự kiểm trước khi mở web.' ;;
  '0 0') say 'CẢNH BÁO: không còn quản trị nào đăng nhập được, tạo quản trị phục hồi trước khi mở web.' ;;
  *' 0') say 'CẢNH BÁO: mọi quản trị chưa khóa đều đang bị khóa tạm, chờ hết hạn hoặc tạo quản trị phục hồi.' ;;
esac

# Thiết lập đi theo CSDL chứ không theo tên, nên phải bỏ trước khi đổi tên.
sql postgres postgres "alter database $temp reset all" || fail 'không bật lại được việc ghi lỗi'
check_services

# --- DOI: chỉ pha này thay CSDL đang dùng ---

phase=DOI
# Các lệnh trong một lần gọi là một giao dịch: không lúc nào thiếu CSDL `vpm`. Kiểm lại giới hạn kết nối vì
# lệnh trả giới hạn của một lần chạy trước có thể đến muộn và mở cửa cho người khác ghi.
if sql postgres postgres "
  do \$\$ begin
    if (select datconnlimit from pg_database where datname = 'vpm') is distinct from 0 then
      raise exception 'vpm is open for connections';
    end if;
  end \$\$;
  alter database vpm rename to $old;
  alter database $old owner to postgres;
  revoke connect on database $old from public;
  alter database $temp rename to vpm"; then
  phase=XONG
# Mất kết nối sau khi máy chủ đã ghi thì lệnh trên cũng báo hỏng. Lệnh xóa không có `if exists` phải chờ
# giao dịch đang dở, nên xóa được là chắc chắn chưa đổi và không đổi được nữa.
elif sql postgres postgres "drop database $temp with (force)"; then
  phase=SO
  created=
  fail 'không đổi được tên CSDL'
elif found=$(sql vpm postgres "select count(*) from pg_database where datname = '$old'") &&
  [ "$found" = 1 ]; then
  phase=XONG
else
  exit 1
fi

say 'Đã phục hồi. Mọi phiên đăng nhập đã bị thu hồi.' \
  "CSDL cũ giữ ở $old, khi chắc chắn không cần nữa thì xóa bằng:" \
  "  docker compose exec postgres dropdb -U postgres $old"
