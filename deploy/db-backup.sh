#!/usr/bin/env bash
# Sao lưu CSDL ra một tệp mới, tên có ngày giờ và phiên bản đang chạy.
#
#   bash deploy/db-backup.sh <thư mục lưu>
#
# Cần COMPOSE_FILE, COMPOSE_ENV_FILES, VPM_VERSION như ở deploy/README.md. Ghi vào tệp tạm, đọc lại
# được trọn vẹn mới đổi tên, nên lần sao lưu hỏng không đụng tới các bản đã có.
set -euo pipefail
umask 077

die() {
  echo "db-backup: $1" >&2
  exit 1
}

dir=${1:?Usage: db-backup.sh <directory>}
version=${VPM_VERSION:?Set VPM_VERSION to the running version}

[ -d "$dir" ] || mkdir -p "$dir"
# Không tự đổi quyền: thư mục có sẵn có thể đang được chương trình khác dùng.
[ "$(stat -c %a "$dir")" = 700 ] || die "thư mục $dir phải có quyền 700, nên dùng một thư mục riêng"

tmp=$(mktemp "$dir/.dang-ghi.XXXXXX")
trap 'rm -f "$tmp"' EXIT

docker compose exec -T postgres pg_dump -U vpm -d vpm -Fc >"$tmp" || die 'pg_dump hỏng'
docker compose exec -T postgres pg_restore --list <"$tmp" >/dev/null || die 'bản sao lưu không đọc được'
# Mục lục nằm ở đầu tệp nên chưa đủ: đọc hết tệp để biết chắc không bị cắt giữa chừng.
docker compose exec -T postgres pg_restore -f /dev/null <"$tmp" || die 'bản sao lưu bị thiếu dữ liệu'

target="$dir/vpm-$(date +%Y%m%d-%H%M%S)-$version.dump"
[ ! -e "$target" ] || die "đã có tệp $target"
mv "$tmp" "$target"
sync "$target"
echo "$target"
