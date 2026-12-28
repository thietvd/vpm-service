#!/usr/bin/env bash
# Đưa CSDL về đúng lúc sao lưu. Dữ liệu ghi sau lúc đó không còn trong CSDL đang dùng.
#
#   bash deploy/db-restore.sh <tệp .dump>
#
# Cần COMPOSE_FILE, COMPOSE_ENV_FILES như ở deploy/README.md, và phải dừng web, api, worker trước.
# Phục hồi vào một CSDL mới, xong trọn vẹn mới đổi tên thay cho CSDL cũ. CSDL cũ được giữ lại.
# Mọi phiên đăng nhập bị thu hồi. In id các tài khoản có quyền khác với CSDL cũ để người vận hành sửa.
set -euo pipefail
umask 077

die() {
  echo "db-restore: $1" >&2
  exit 1
}

file=${1:?Usage: db-restore.sh <dump file>}
[ -s "$file" ] || die "không có tệp $file"

# Khóa chung với db-backup.sh, tự nhả khi script kết thúc.
exec 9<"$(dirname "${BASH_SOURCE[0]}")/compose.yaml"
flock -n 9 || die 'đang có lần sao lưu hoặc phục hồi khác, chưa làm gì'

running=$(docker compose ps --services --status running) || die 'không hỏi được tình trạng dịch vụ'
if grep -qxE 'web|api|worker' <<<"$running"; then
  die 'phải dừng web, api, worker trước: docker compose stop web api worker'
fi

# Lỗi của PostgreSQL có thể kèm giá trị của dòng dữ liệu, nên không in ra màn hình.
errors=$(mktemp "$(dirname "$file")/loi-phuc-hoi.XXXXXX")
trap 'rm -f "$errors"' EXIT
failed() {
  trap - EXIT
  die "$1, CSDL đang dùng vẫn nguyên. Chi tiết, có thể kèm dữ liệu thật, ở $errors"
}
in_postgres() { docker compose exec -T postgres "$@" 2>>"$errors"; }
# sql <vai trò> <CSDL> <câu lệnh>
sql() { in_postgres psql -U "$1" -d "$2" -v ON_ERROR_STOP=1 -Atqc "$3"; }

# Mỗi tài khoản bốn dòng `id|phần|mã băm`. Phạm vi trạm tính cả trạm con, như API.
ACCESS="
with recursive scoped (user_id, station_id) as (
  select user_id, station_id from user_station
  union
  select p.user_id, s.id from station s join scoped p on s.parent_id = p.station_id
)
select u.id || '|' || part.name || '|' || md5(coalesce(part.value, ''))
from \"user\" u cross join lateral (values
  ('khóa', u.locked::text),
  ('mật khẩu', row(u.password_hash, u.must_change_password)::text),
  ('vai trò', (
    select array_agg(row(r.code, (
      select array_agg(p.permission order by p.permission) from role_permission p where p.role_id = r.id
    ))::text order by r.code)
    from user_role x join role r on r.id = x.role_id where x.user_id = u.id
  )::text),
  ('phạm vi', row(u.all_stations, u.customer_id, u.team_id,
    (select array_agg(s.station_id order by s.station_id) from scoped s where s.user_id = u.id),
    (select array_agg(b.branch_id order by b.branch_id) from user_branch b where b.user_id = u.id),
    (select array_agg(t.id order by t.id) from team t where t.lead_user_id = u.id)
  )::text)
) part (name, value)"

docker compose up -d --wait postgres
in_postgres pg_restore --list <"$file" >/dev/null || failed 'tệp sao lưu không đọc được'

# Tên này chỉ script dùng: còn sót lại nghĩa là lần phục hồi trước hỏng giữa chừng.
sql postgres postgres 'drop database if exists vpm_phuc_hoi' || failed 'không xóa được CSDL tạm'
sql postgres postgres 'create database vpm_phuc_hoi owner vpm template template0' ||
  failed 'không tạo được CSDL tạm'

in_postgres pg_restore -U vpm -d vpm_phuc_hoi --exit-on-error --single-transaction <"$file" ||
  failed 'phục hồi hỏng'

# Phiên đã thu hồi sau lúc sao lưu sẽ sống lại theo bản cũ, nên thu hồi hết. Bảng không có cột lý do.
sql vpm vpm_phuc_hoi 'update user_session set revoked_at = now() where revoked_at is null' ||
  failed 'không thu hồi được phiên đăng nhập'

# Dịch vụ đã dừng nên hai CSDL không đổi nữa. Đọc trước khi đổi tên thì vai trò `vpm` còn đọc được cả
# hai, không phải chạy bằng tài khoản quản trị trên dữ liệu của ứng dụng.
compared=no
if before=$(sql vpm vpm "$ACCESS") && after=$(sql vpm vpm_phuc_hoi "$ACCESS"); then
  compared=yes
  # Dòng giống nhau ở hai bên thì có hai lần, `uniq -u` bỏ đi.
  changed=$(printf '%s\n' "$before" "$after" | LC_ALL=C sort | LC_ALL=C uniq -u |
    cut -d'|' -f1,2 | LC_ALL=C sort -u | sort -s -t'|' -k1,1n)
fi

old=vpm_truoc_$(date +%Y%m%d_%H%M%S)
# Các lệnh trong một lần gọi là một giao dịch: không có lúc nào thiếu CSDL `vpm`, hay CSDL cũ còn mở
# cho vai trò `vpm`.
sql postgres postgres "
  alter database vpm rename to $old;
  alter database $old owner to postgres;
  revoke connect on database $old from public;
  alter database vpm_phuc_hoi rename to vpm" || failed 'không đổi được tên CSDL'

echo 'Đã phục hồi. Mọi phiên đăng nhập đã bị thu hồi.'
if [ "$compared" = no ]; then
  trap - EXIT
  echo "KHÔNG so được tài khoản với CSDL cũ, chi tiết ở $errors."
  echo 'Tự kiểm trạng thái khóa, mật khẩu, vai trò, phạm vi của mọi tài khoản trước khi mở cho người dùng.'
elif [ -n "$changed" ]; then
  echo 'Tài khoản khác với CSDL cũ:'
  sed 's/^\([0-9]*\)|/  id \1: /' <<<"$changed"
  echo 'Áp lại các thay đổi này trước khi mở cho người dùng.'
else
  echo 'Không tài khoản nào khác với CSDL cũ.'
fi
echo "CSDL cũ giữ ở $old, khi chắc chắn không cần nữa thì xóa bằng:"
echo "  docker compose exec postgres dropdb -U postgres $old"
