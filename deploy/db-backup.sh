#!/usr/bin/env bash
# Sao lưu CSDL ra một tệp mới, tên có ngày giờ và phiên bản đang chạy.
#
#   bash deploy/db-backup.sh <thư mục lưu>
#
# Cần COMPOSE_FILE, COMPOSE_ENV_FILES, VPM_VERSION như ở deploy/README.md. Ghi vào tệp tạm, đọc lại
# được trọn vẹn mới đặt tên thật, nên lần sao lưu hỏng không đụng tới các bản đã có.
set -euo pipefail
umask 077

die() {
  echo "db-backup: $1" >&2
  exit 1
}

dir=${1:?Usage: db-backup.sh <directory>}
version=${VPM_VERSION:?Set VPM_VERSION to the running version}

# Khóa chung với db-restore.sh, tự nhả khi script kết thúc.
exec 9<"$(dirname "${BASH_SOURCE[0]}")/compose.yaml"
flock -n 9 || die 'đang có lần sao lưu hoặc phục hồi khác, chưa làm gì'

[ -d "$dir" ] || mkdir -p "$dir"
# Không tự đổi quyền: thư mục có sẵn có thể đang được chương trình khác dùng.
[ "$(stat -c %a "$dir")" = 700 ] || die "thư mục $dir phải có quyền 700, nên dùng một thư mục riêng"

tmp=
errors=
trap 'rm -f "$tmp" "$errors"' EXIT
tmp=$(mktemp "$dir/.dang-ghi.XXXXXX")
errors=$(mktemp "$dir/loi-sao-luu.XXXXXX")

# Lỗi của PostgreSQL có thể kèm giá trị của dòng dữ liệu, nên không in ra màn hình.
failed() {
  trap 'rm -f "$tmp"' EXIT
  die "$1. Chi tiết, có thể kèm dữ liệu thật, ở $errors"
}
in_postgres() { docker compose exec -T postgres "$@" 2>>"$errors"; }

in_postgres pg_dump -U vpm -d vpm -Fc >"$tmp" || failed 'pg_dump hỏng'
in_postgres pg_restore --list <"$tmp" >/dev/null || failed 'bản sao lưu không đọc được'
# Mục lục nằm ở đầu tệp nên chưa đủ: đọc hết tệp để biết chắc không bị cắt giữa chừng.
in_postgres pg_restore -f /dev/null <"$tmp" || failed 'bản sao lưu bị thiếu dữ liệu'
sync "$tmp"

target="$dir/vpm-$(date +%Y%m%d-%H%M%S)-$version.dump"
# `ln` từ chối khi tên đã có, trong cùng một thao tác; `mv` thì ghi đè.
ln -T "$tmp" "$target" || die "không đặt được tên $target, các bản đã có vẫn nguyên"
sync "$dir"
echo "$target"
