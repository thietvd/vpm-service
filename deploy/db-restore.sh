#!/usr/bin/env bash
# Đưa CSDL về đúng lúc sao lưu. Dữ liệu ghi sau lúc đó không còn trong CSDL đang dùng.
#
#   bash deploy/db-restore.sh <tệp .dump>
#
# Cần COMPOSE_FILE, COMPOSE_ENV_FILES như ở deploy/README.md, và phải dừng web, api, worker trước.
# Phục hồi vào một CSDL mới, xong trọn vẹn mới đổi tên thay cho CSDL cũ. CSDL cũ được giữ lại.
set -euo pipefail

die() {
  echo "db-restore: $1" >&2
  exit 1
}

file=${1:?Usage: db-restore.sh <dump file>}
[ -s "$file" ] || die "không có tệp $file"

admin() { docker compose exec -T postgres psql -U postgres -d postgres -v ON_ERROR_STOP=1 -qc "$1"; }

running=$(docker compose ps --services --status running) || die 'không hỏi được tình trạng dịch vụ'
if grep -qxE 'web|api|worker' <<<"$running"; then
  die 'phải dừng web, api, worker trước: docker compose stop web api worker'
fi

docker compose up -d --wait postgres
docker compose exec -T postgres pg_restore --list <"$file" >/dev/null || die 'tệp sao lưu không đọc được'

# Tên này chỉ script dùng: còn sót lại nghĩa là lần phục hồi trước hỏng giữa chừng.
admin 'drop database if exists vpm_phuc_hoi'
admin 'create database vpm_phuc_hoi owner vpm template template0'
docker compose exec -T postgres \
  pg_restore -U vpm -d vpm_phuc_hoi --exit-on-error --single-transaction <"$file" ||
  die 'phục hồi hỏng, CSDL đang dùng vẫn nguyên'

old=vpm_truoc_$(date +%Y%m%d_%H%M%S)
# Hai lệnh trong một lần gọi là một giao dịch: không có lúc nào thiếu CSDL `vpm`.
admin "alter database vpm rename to $old; alter database vpm_phuc_hoi rename to vpm"
echo "Đã phục hồi. CSDL cũ giữ ở $old, khi chắc chắn không cần nữa thì xóa bằng:"
echo "  docker compose exec postgres dropdb -U postgres $old"
