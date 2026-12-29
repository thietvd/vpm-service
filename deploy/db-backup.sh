#!/usr/bin/env bash
# Sao lưu CSDL ra một tệp mới, tên có ngày giờ và phiên bản đang chạy. Cách dùng ở deploy/README.md.
#
#   bash deploy/db-backup.sh <thư mục lưu>
#
# Ghi vào tệp tạm, đọc lại được trọn vẹn mới đặt tên thật, nên lần sao lưu hỏng không đụng tới các bản
# đã có. Mã thoát: 0 xong, dòng cuối là đường dẫn tệp; 1 không có tệp mới.
set -euo pipefail
umask 077

die() {
  echo "db-backup: $1" >&2
  exit 1
}

for name in COMPOSE_FILE COMPOSE_ENV_FILES; do
  [ -n "${!name:-}" ] || die "thiếu biến $name, xem deploy/README.md"
done
[ $# -eq 1 ] || die 'cách dùng: db-backup.sh <thư mục lưu>'
dir=$1

# Khóa chung với db-restore.sh, tự nhả khi script và mọi lệnh con của nó kết thúc. Khóa thư mục của tệp
# biến môi trường vì mọi bản mã của cùng một bản cài đều dùng tệp đó.
env_file=$(realpath -e "${COMPOSE_ENV_FILES%%,*}") || die 'không thấy tệp ở COMPOSE_ENV_FILES'
exec 9<"$(dirname "$env_file")"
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

# Phiên bản đang chạy lấy từ ảnh của container `api`, kể cả container đã dừng. Tên chỉ để dễ tìm, nên
# không biết phiên bản thì vẫn sao lưu.
running_version() {
  local ids image
  ids=$(docker compose ps -aq api 2>>"$errors") && [ -n "$ids" ] &&
    image=$(docker inspect -f '{{.Config.Image}}' "${ids%%$'\n'*}" 2>>"$errors") &&
    [[ ${image##*:} =~ ^[A-Za-z0-9_.-]+$ ]] && echo "${image##*:}"
}
version=$(running_version) || version=khong-ro

in_postgres pg_dump -U vpm -d vpm -Fc </dev/null >"$tmp" || failed 'pg_dump hỏng'
# Mục lục nằm ở đầu tệp nên phải đọc hết tệp mới biết chắc không bị cắt giữa chừng.
in_postgres pg_restore -f /dev/null <"$tmp" || failed 'bản sao lưu không đọc lại được trọn vẹn'
sync "$tmp" || failed 'không ghi được xuống đĩa'

target="$dir/vpm-$(date +%Y%m%d-%H%M%S)-$version.dump"
# `ln` từ chối khi tên đã có, trong cùng một thao tác; `mv` thì ghi đè.
ln -T "$tmp" "$target" || die "không đặt được tên $target, các bản đã có vẫn nguyên"
sync "$dir" || {
  rm -f "$target"
  failed 'không ghi được xuống đĩa'
}
echo "$target"
