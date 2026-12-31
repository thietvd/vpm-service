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
# trước khi mở `web`; 4 không rõ đã thay CSDL chưa.
set -euo pipefail
umask 077

# Pha quyết định mã thoát, xem `finish`: KIEM, NAP, SO, DOI, XONG.
phase=KIEM
reason='bị ngắt hoặc gặp lỗi ngoài dự kiến'
result=3
errors=/dev/null
open=     # đã biết chắc CSDL đang dùng không bị một lần chạy trước chặn kết nối hay đổi chủ
compared= # đã so xong tài khoản
temp_oid=
limit=
reopen=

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
# value <vai trò> <CSDL> <câu select ra đúng một giá trị>: in giá trị đó. Không có, hoặc bị cắt, thì hỏng.
value() {
  local got
  got=$(sql "$1" "$2" "select ($3)::text || '|HET'") || return 1
  [[ $got == ?*'|HET' && $got != *$'\n'* ]] || return 1
  printf '%s' "${got%|HET}"
}

# Lệnh đã gửi mà mất liên lạc thì có thể vẫn đang chờ chạy trong container. Dừng container là dừng hẳn mọi
# lệnh đó, nên điều đọc được sau hàm này là chắc chắn. Không dựng lại container có sẵn: bản mã đang mở có
# thể khác bản đang chạy.
restart_postgres() {
  docker compose stop postgres >/dev/null 2>>"$errors" &&
    docker compose up -d --no-recreate --wait postgres >/dev/null 2>>"$errors"
}

# Lệnh in ra cho người vận hành chạy tay.
by_hand='  docker compose exec postgres psql -U postgres'
restart_by_hand='  docker compose stop postgres && docker compose up -d --no-recreate --wait postgres'

# Kết luận khi hỏng ở NAP, SO, DOI. Đã thay CSDL hay chưa chỉ xét bằng OID, không bằng tên. Đặt `code`, và
# đổi pha sang XONG nếu thật ra đã xong.
settle() {
  local current=
  if restart_postgres; then
    current=$(value vpm postgres "select case when oid = ${temp_oid:-0} then 'DA_PHUC_HOI' else 'CHUA_PHUC_HOI' end from pg_database where datname = 'vpm'") || current=
  fi
  if [ "$phase" = DOI ] && [ "$current" = DA_PHUC_HOI ]; then
    phase=XONG
    return
  elif [ "$current" = CHUA_PHUC_HOI ]; then
    warn "db-restore: $reason. CSDL đang dùng vẫn nguyên."
    sql postgres postgres "$reopen" ||
      warn 'CHƯA XÁC NHẬN ĐƯỢC là đã bỏ chặn kết nối tới CSDL đang dùng. Chạy lệnh này xong mới mở dịch vụ:' \
        "$by_hand -c '$reopen'"
    sql postgres postgres "$drop" ||
      warn 'CHƯA XÁC NHẬN ĐƯỢC là đã xóa CSDL tạm. Lần chạy sau tự xóa, muốn xóa ngay thì chạy:' \
        "$by_hand -c '$drop'"
  elif [ "$phase" = DOI ]; then
    code=4
    warn "db-restore: $reason. KHÔNG RÕ đã thay CSDL chưa. ĐỪNG mở dịch vụ. Chạy lần lượt hai lệnh này:" \
      "$restart_by_hand" \
      "$by_hand -Atc \"select case when oid = $temp_oid then 'DA_PHUC_HOI' else 'CHUA_PHUC_HOI' end from pg_database where datname = 'vpm'\"" \
      'Ra đúng DA_PHUC_HOI là đã phục hồi xong: chạy api theo mục đang làm rồi làm mục "Kiểm tài khoản trước khi mở web" ở deploy/README.md.' \
      'Ra đúng CHUA_PHUC_HOI là chưa phục hồi: chạy lệnh dưới đây, rồi phục hồi lại từ đầu.' \
      "$by_hand -c '$reopen'" \
      'Ra chữ khác, thiếu chữ, hoặc không ra gì: giữ nguyên, không mở dịch vụ, hỏi người phụ trách.'
  else
    warn "db-restore: $reason. CSDL đang dùng vẫn nguyên." \
      'CHƯA XÁC NHẬN ĐƯỢC là đã bỏ chặn kết nối tới CSDL đang dùng và đã xóa CSDL tạm. Chạy lần lượt ba lệnh này:' \
      "$restart_by_hand" \
      "$by_hand -c '$reopen'" \
      "$by_hand -c '$drop'"
  fi
}

# Chỗ duy nhất kết luận, dọn dẹp và chọn mã thoát.
finish() {
  trap - EXIT
  trap : INT TERM HUP
  set +e
  local code=1
  case $phase in
    KIEM)
      warn "db-restore: $reason. Chưa làm gì."
      if [ -z "$open" ]; then
        if [ -n "$reopen" ]; then
          warn 'Chưa kiểm được CSDL có đang bị chặn kết nối không. Khi không còn lần phục hồi nào chạy thì xem bằng lệnh:' \
            "$by_hand -Atc \"select datconnlimit, pg_get_userbyid(datdba), 'HET' from pg_database where datname = 'vpm'\"" \
            'Không thấy HET ở cuối dòng: chưa kết luận được, chạy lại lệnh xem.' \
            'Ra 0 hoặc chủ không phải vpm là đang bị chặn, mở bằng lệnh:' \
            "$by_hand -c '$reopen'"
        else
          warn 'Chưa kiểm được CSDL có đang bị chặn kết nối không. Khi không còn lần phục hồi nào chạy thì xem bằng lệnh:' \
            "$by_hand -Atc \"select datconnlimit, pg_get_userbyid(datdba), 'HET' from pg_database where datname = 'vpm'\"" \
            'Không thấy HET ở cuối dòng: chưa kết luận được, chạy lại lệnh xem.' \
            'Giới hạn là 0 thì chạy:' \
            "$by_hand -c 'alter database vpm connection limit -1'" \
            'Chủ không phải vpm thì chạy:' \
            "$by_hand -c 'alter database vpm owner to vpm'"
        fi
      fi
      ;;
    NAP | SO | DOI) settle ;;
  esac
  if [ "$phase" = XONG ]; then
    code=$result
    say 'Đã phục hồi. Mọi phiên đăng nhập đã bị thu hồi.'
    [ -z "$compared" ] || say 'Đã so xong tài khoản với CSDL cũ.'
    say "CSDL cũ giữ ở $old, khi chắc chắn không cần nữa thì xóa bằng:" \
      "  docker compose exec postgres dropdb -U postgres $old"
  fi
  if [ "$errors" != /dev/null ]; then
    if [ "$code" = 0 ]; then
      rm -f "$errors"
    else
      warn "Chi tiết, có thể kèm dữ liệu thật, ở $errors"
    fi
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

run=$(date +%Y%m%d_%H%M%S)_$(od -An -N4 -tx1 /dev/urandom | tr -d ' \n')
[[ $run =~ ^[0-9]{8}_[0-9]{6}_[0-9a-f]{8}$ ]] || fail 'không tạo được mã lần chạy'
temp=vpm_phuc_hoi_$run
old=vpm_truoc_$run
drop="drop database if exists $temp with (force)"
say "Mã lần chạy: $run"

# --- KIEM: không đụng gì, chỉ mở lại CSDL đang dùng nếu lần trước để nó bị chặn ---

# Khóa chung với db-backup.sh, tự nhả khi script và mọi lệnh con của nó kết thúc. Khóa thư mục của tệp
# biến môi trường vì mọi bản mã của cùng một bản cài đều dùng tệp đó.
env_file=$(realpath -e "${COMPOSE_ENV_FILES%%,*}") || fail 'không thấy tệp ở COMPOSE_ENV_FILES'
exec 9<"$(dirname "$env_file")"
flock -n 9 || fail 'đang có lần sao lưu hoặc phục hồi khác'

# Chỉ nhận trạng thái chắc chắn đã dừng. Container đang khởi động lại liên tục cũng là đang chạy.
# Hỏi thêm một lần độc lập các trạng thái đang hoạt động để phát hiện danh sách đầu bị cắt sót.
check_services() {
  local ids states state active
  local -a services=(web api worker) id_list=() state_list=()
  ids=$(docker compose ps -aq --no-trunc "${services[@]}") || fail 'không hỏi được trạng thái dịch vụ'
  while IFS= read -r state; do
    if [ -n "$state" ]; then
      [[ $state =~ ^[0-9a-f]{64}$ ]] || fail 'không hỏi được trạng thái dịch vụ'
      id_list+=("$state")
    fi
  done <<<"$ids"
  if [ "${#id_list[@]}" -gt 0 ]; then
    states=$(docker inspect -f '{{.State.Status}}' "${id_list[@]}") || fail 'không hỏi được trạng thái dịch vụ'
    while IFS= read -r state; do
      if [ -n "$state" ]; then state_list+=("$state"); fi
    done <<<"$states"
    [ "${#state_list[@]}" -eq "${#id_list[@]}" ] || fail 'không hỏi được trạng thái dịch vụ'
    for state in "${state_list[@]}"; do
      case $state in
        exited | created | dead) ;;
        *) fail 'phải dừng web, api, worker trước: docker compose stop web api worker' ;;
      esac
    done
  fi
  active=$(docker compose ps -q --no-trunc --status running --status restarting --status paused --status removing "${services[@]}") ||
    fail 'không hỏi được trạng thái dịch vụ'
  [ -z "$active" ] || fail 'phải dừng web, api, worker trước: docker compose stop web api worker'
}
check_services

# Lệnh còn sót của lần chạy trước không được đến giữa lần này. Giới hạn kết nối và chủ CSDL phải xem trước
# mọi phép kiểm khác, vì lần trước bị ngắt có thể để CSDL đang dùng bị chặn hoặc còn do `postgres` làm chủ.
restart_postgres || fail 'không khởi động lại được postgres'
limit=$(value vpm postgres "select datconnlimit from pg_database where datname = 'vpm'") ||
  fail 'không đọc được giới hạn kết nối của CSDL vpm'
[[ $limit =~ ^(-1|[0-9]+)$ ]] || fail 'không đọc được giới hạn kết nối của CSDL vpm'
# Giới hạn 0 thì API không chạy được, chỉ có thể do một lần phục hồi bị ngắt để lại.
was_blocked=
if [ "$limit" = 0 ]; then
  limit=-1
  was_blocked=1
fi
reopen="alter database vpm owner to vpm; alter database vpm connection limit $limit"
db_owner=$(value vpm postgres "select pg_get_userbyid(datdba) from pg_database where datname = 'vpm'") ||
  fail 'không đọc được chủ của CSDL vpm'
if [ -n "$was_blocked" ] || [ "$db_owner" != vpm ]; then
  sql postgres postgres "$reopen" ||
    fail 'không bỏ được việc chặn kết nối do lần trước để lại'
fi
open=1

# Bản sao lưu có quyền cấp cho vai trò này: thiếu vai trò thì nạp giữa chừng mới hỏng.
app_role=$(value vpm postgres "select exists (select from pg_roles where rolname = 'vpm_app')") ||
  fail 'không đọc được danh sách vai trò của postgres'
[ "$app_role" = true ] ||
  fail 'postgres chưa có vai trò vpm_app, tạo theo mục "Máy đã cài trước khi có vpm_app" ở deploy/README.md'

[ $# -eq 1 ] || fail 'cách dùng: db-restore.sh <tệp .dump>'
# Người khác ghi được vào thư mục thì thay được tệp giữa lúc kiểm và lúc nạp.
file=$(realpath -e "$1") || fail "không có tệp $1"
[ -s "$file" ] || fail "tệp $file trống"
dir=$(dirname "$file")
owner=$(stat -c %u "$file") || fail "không đọc được quyền của $file"
access=$(stat -c '%a %u' "$dir") || fail "không đọc được quyền của $dir"
[ "$access" = "700 $EUID" ] ||
  fail "thư mục chứa tệp sao lưu phải có quyền 700 và thuộc tài khoản đang chạy script: $dir"
[ "$owner" = "$EUID" ] || fail "tệp sao lưu phải thuộc tài khoản đang chạy script: $file"
error_file=$(mktemp "$dir/loi-phuc-hoi.XXXXXX") || fail 'không tạo được tệp ghi lỗi'
errors=$error_file
in_postgres pg_restore --list <"$file" >/dev/null || fail 'tệp sao lưu không đọc được'
[ "$limit" = -1 ] || say "Giới hạn kết nối của CSDL vpm: $limit HET"

# --- NAP: nạp vào CSDL tạm ---

phase=NAP
leftovers=$(value vpm postgres "
  select 'DS' || coalesce(string_agg(' ' || datname, '' order by datname), '')
  from pg_database
  where datname ~ '^vpm_phuc_hoi_[0-9]{8}_[0-9]{6}_[0-9a-f]{8}\$'") ||
  fail 'không tìm được CSDL tạm còn sót'
[[ $leftovers == DS || $leftovers == 'DS '* ]] || fail 'không tìm được CSDL tạm còn sót'
IFS=' ' read -r -a leftover_list <<<"${leftovers#DS}"
for name in "${leftover_list[@]}"; do
  [[ $name =~ ^vpm_phuc_hoi_[0-9]{8}_[0-9]{6}_[0-9a-f]{8}$ ]] ||
    fail 'không tìm được CSDL tạm còn sót'
done
for name in "${leftover_list[@]}"; do
  sql postgres postgres "drop database if exists $name with (force)" ||
    fail 'không xóa được CSDL tạm còn sót'
done
# Vai trò `vpm_app` nối bằng quyền của `PUBLIC`: thu quyền đó để không ai ghi vào CSDL tạm giữa lúc nạp xong và lúc
# chặn hẳn. `vpm` là chủ nên vẫn nạp được. Tạo với giới hạn 0 để không ai kịp nối trước khi thu.
sql postgres postgres "create database $temp owner vpm template template0 connection limit 0" ||
  fail 'không tạo được CSDL tạm'
sql postgres postgres "
  revoke connect on database $temp from public;
  alter database $temp connection limit -1" || fail 'không chặn được vai trò khác nối vào CSDL tạm'
oid=$(value vpm postgres "select oid from pg_database where datname = '$temp'") ||
  fail 'không đọc được OID của CSDL tạm'
[[ $oid =~ ^[0-9]+$ ]] || fail 'không đọc được OID của CSDL tạm'
temp_oid=$oid
say "CSDL tạm: $temp, OID $temp_oid HET"
# Câu lỗi lúc nạp có thể kèm dữ liệu, nên CSDL tạm không ghi lỗi vào nhật ký của postgres.
sql postgres postgres "
  alter database $temp set log_min_messages = panic;
  alter database $temp set log_min_error_statement = panic" || fail 'không tắt được việc ghi lỗi'
in_postgres pg_restore -U vpm -d "$temp" --exit-on-error --single-transaction <"$file" || fail 'phục hồi hỏng'
has_users=$(value vpm "$temp" "select to_regclass('public.\"user\"') is not null") ||
  fail 'không đọc được CSDL tạm'
[ "$has_users" = true ] || fail 'bản sao lưu không có bảng tài khoản'

# --- SO: thu hồi phiên, khóa tài khoản lệch ---

phase=SO
# Từ đây tới lúc đổi tên không ai được ghi vào CSDL tạm hay CSDL đang dùng. Chuyển chủ sang `postgres` cùng
# giao dịch với giới hạn 0 để chính vai trò `vpm` không mở lại được kết nối. Ba lệnh riêng: chặn xong mới
# ngắt, ngắt xong mới đếm lại.
lock_db() {
  local db=$1 label=$2 connections
  sql postgres postgres "alter database $db owner to postgres; alter database $db connection limit 0" ||
    fail 'không chặn được kết nối mới'
  sql postgres postgres "
    select pg_terminate_backend(pid, 10000) from pg_stat_activity where datname = '$db'" >/dev/null ||
    fail 'không ngắt được kết nối đang có'
  connections=$(value postgres postgres "
    select count(*) from pg_stat_activity where datname = '$db' and backend_type = 'client backend'") ||
    fail 'không đếm được kết nối còn lại'
  [ "$connections" = 0 ] || fail "còn kết nối tới CSDL $label"
}
# Vai trò `vpm` đã bị chặn ở cả hai CSDL nên phải nối bằng `postgres`, rồi chỉ dùng quyền của `vpm`.
sql_in() {
  sql postgres "$1" "begin isolation level repeatable read, $2; set local role vpm; $3; commit"
}
value_in() {
  local got
  got=$(sql_in "$1" 'read only' "select ($2)::text || '|HET'") || return 1
  [[ $got == ?*'|HET' && $got != *$'\n'* ]] || return 1
  printf '%s' "${got%|HET}"
}

lock_db "$temp" 'tạm'
sql_in "$temp" 'read write' 'update user_session set revoked_at = now() where revoked_at is null' ||
  fail 'không thu hồi được phiên đăng nhập'
# Một mốc giờ cho cả hai CSDL, để lần khóa tạm hết hạn giữa hai câu không bị coi là khác.
at=$(value vpm postgres 'select now()') || fail 'không lấy được giờ'
lock_db vpm 'đang dùng'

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

# compare <danh sách ở CSDL cũ> <danh sách ở CSDL tạm>: hai danh sách đã xếp theo id. In thẳng theo thứ tự
# id: mỗi tài khoản lệch một dòng `id|các phần`, rồi dòng kết thúc `HET|<số dòng>`. Nối thêm "" để awk so
# mã băm như chữ: mã chỉ gồm chữ số, hay dạng 1e5, thì awk so như số.
compare() {
  awk -F'|' '
    function report(id, text) { print id "|" text; n++ }
    $1 == "HET" { ended++; next }
    !ended {
      if (!($1 in in_old)) { in_old[$1]; old_order[++no] = $1 }
      old[$1, $2] = $3
      next
    }
    {
      if (!($1 in in_new)) { in_new[$1]; new_order[++nn] = $1 }
      if ($1 in in_old && old[$1, $2] "" != $3 "")
        parts[$1] = parts[$1] (parts[$1] ? ", " : "") $2
    }
    END {
      i = 1; j = 1
      while (i <= no || j <= nn) {
        if (j > nn || (i <= no && old_order[i] + 0 < new_order[j] + 0)) {
          report(old_order[i++], "không có trong bản sao lưu")
        } else if (i > no || new_order[j] + 0 < old_order[i] + 0) {
          report(new_order[j++], "không có ở CSDL cũ")
        } else {
          id = old_order[i++]
          j++
          if (id in parts) report(id, parts[id])
        }
      }
      print "HET|" (n + 0)
    }' <<<"$1"$'\n'"$2"
}

# account_ids <dòng>...: các id ở đầu dòng, mỗi id một lần, cách nhau bằng dấu phẩy.
account_ids() {
  local line id ids=
  local -A seen=()
  for line in "$@"; do
    id=${line%%|*}
    [ -z "${seen[$id]-}" ] || continue
    seen[$id]=1
    ids+=${ids:+,}$id
  done
  printf '%s' "$ids"
}

# changed_ok <kết quả của compare>: có đúng một dòng `HET|n` ở cuối, `n` bằng số dòng trước nó.
changed_ok() {
  awk -F'|' '
    ended { bad = 1; next }
    $1 == "HET" && NF == 2 { ended = 1; total = $2; next }
    { n++ }
    END { exit (bad || !ended || total "" != (n + 0) "") ? 1 : 0 }' <<<"$1"
}

# read_accounts <CSDL>: đặt `accounts` là danh sách tài khoản, hỏng nếu đọc chưa trọn vẹn.
read_accounts() {
  accounts=$(sql_in "$1" 'read only' "$ACCESS") && list_ok "$accounts"
}

# find_changed: so `before` với `after`, đặt `changed` là các dòng lệch. Lần so đầu và lần đọc lại sau khi
# khóa cùng dùng hàm này.
find_changed() {
  local result
  result=$(compare "$before" "$after") || fail 'không so được hai danh sách tài khoản'
  changed_ok "$result" || fail 'không so được trọn vẹn hai danh sách tài khoản'
  mapfile -t changed <<<"$result"
  unset 'changed[-1]' # dòng kết thúc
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
lines=()
not_compared() { warning="KHÔNG so được tài khoản với CSDL cũ ($1), chưa khóa ai."; }
if ! shape=$(value_in vpm "$SHAPE"); then
  not_compared 'không đọc được CSDL cũ'
elif [ "$shape" = 'false 0' ]; then
  say 'CSDL cũ chưa có bảng nào: không so, không khóa ai.' \
    'Trước khi mở web: làm mục "Kiểm tài khoản trước khi mở web" ở deploy/README.md.'
elif [[ $shape != 'true '* ]]; then
  not_compared 'CSDL cũ có dữ liệu nhưng không có bảng tài khoản'
elif ! read_accounts vpm; then
  not_compared 'không đọc được trọn vẹn tài khoản ở CSDL cũ'
elif before=$accounts && ! read_accounts "$temp"; then
  not_compared 'không đọc được trọn vẹn tài khoản ở bản sao lưu'
else
  after=$accounts
  find_changed
  lines=("${changed[@]}")
  if [ "${#lines[@]}" -eq 0 ]; then
    say 'Không tài khoản nào khác với CSDL cũ.'
  else
    ids=$(account_ids "${lines[@]}")
    # Nhật ký ghi như `auditDiff` của API: `version` không ghi.
    sql_in "$temp" 'read write' "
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
    # Điều phải đúng khi ghi xong: tài khoản nào cũng giống hệt CSDL cũ, hoặc đang bị khóa. Đọc lại tất cả
    # chứ không chỉ các tài khoản vừa khóa, vì trigger trong bản sao lưu có thể đổi cả tài khoản khác.
    read_accounts "$temp" || fail 'không khóa được tài khoản lệch'
    after=$accounts
    find_changed
    ids=$(account_ids "${lines[@]}" "${changed[@]}")
    unlocked=$(value_in "$temp" "select count(*) from \"user\" where id in ($ids) and locked is distinct from true") ||
      fail 'không khóa được tài khoản lệch'
    [ "$unlocked" = 0 ] || fail 'không khóa được tài khoản lệch'
  fi
  compared=1
  # Hai bên giống nhau vẫn chưa đủ: migration chạy sau lúc phục hồi (lệnh `migrate`, hoặc `api` của bản chưa có
  # lệnh đó) có thể cấp lại quyền đã thu cho một vai trò của ứng dụng. Không liên quan quyền ở CSDL của `vpm_app`.
  if ! done_old=$(value_in vpm "$MIGRATIONS") || ! done_new=$(value_in "$temp" "$MIGRATIONS") ||
    ! [[ "$done_old $done_new" =~ ^[0-9]+\ [0-9]+$ ]]; then
    warning='không đọc được số migration, nên không biết còn migration nào phải chạy không.'
  elif [ "$done_new" -lt "$done_old" ]; then
    warning='bản sao lưu thiếu migration mà CSDL cũ đã chạy.'
  fi
  if [ -n "$warning" ]; then
    warning+=' Migration chạy sau lúc phục hồi có thể cấp lại quyền đã thu: phải xem lại quyền của từng vai trò sau khi api chạy xong.'
  fi
fi
# Sau lần ghi cuối vào CSDL tạm, trước khi báo đã khóa ai.
open_sessions=$(value_in "$temp" 'select count(*) from user_session where revoked_at is null') ||
  fail 'không thu hồi được phiên đăng nhập'
[ "$open_sessions" = 0 ] || fail 'không thu hồi được phiên đăng nhập'
if [ "${#lines[@]}" -gt 0 ]; then
  say 'Tài khoản khác với CSDL cũ, bị khóa trong bản phục hồi:'
  for line in "${lines[@]}"; do say "  id ${line%%|*}: ${line#*|}"; done
fi
if [ -z "$warning" ]; then
  result=0
else
  say "CẢNH BÁO: $warning" 'Trước khi mở web: làm mục "Kiểm tài khoản trước khi mở web" ở deploy/README.md.'
fi

# <quản trị chưa khóa> <trong đó không bị khóa tạm>
admins=$(value_in "$temp" "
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
# Các lệnh trong một lần gọi là một giao dịch: không lúc nào thiếu CSDL `vpm`, và không lúc nào CSDL mới
# mang tên `vpm` mà còn bị chặn. Kiểm sau khi đổi tên, vì lúc đó không ai khác sửa được hai CSDL này nữa;
# sai một điều là hủy tất cả.
sql postgres postgres "
  alter database vpm rename to $old;
  revoke connect on database $old from public;
  alter database $temp rename to vpm;
  do \$\$ begin
    if (select datconnlimit from pg_database where datname = '$old') is distinct from 0 then
      raise exception 'old database is open for connections';
    end if;
    if (select pg_get_userbyid(datdba) from pg_database where datname = '$old') is distinct from 'postgres' then
      raise exception 'old database is not owned by postgres';
    end if;
    if (select oid from pg_database where datname = 'vpm') is distinct from $temp_oid then
      raise exception 'new database is not the restored one';
    end if;
    if (select datconnlimit from pg_database where datname = 'vpm') is distinct from 0 then
      raise exception 'new database is open for connections';
    end if;
    if (select pg_get_userbyid(datdba) from pg_database where datname = 'vpm') is distinct from 'postgres' then
      raise exception 'new database is not owned by postgres';
    end if;
  end \$\$;
  alter database vpm owner to vpm;
  alter database vpm connection limit $limit" || fail 'không đổi được tên CSDL'
sql postgres postgres "grant connect on database vpm to public" || fail 'không trả được quyền nối'
phase=XONG
