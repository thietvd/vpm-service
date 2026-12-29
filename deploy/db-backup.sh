#!/usr/bin/env bash
# Sao lưu CSDL ra một tệp mới, tên có ngày giờ và phiên bản đang chạy. Cách dùng ở deploy/README.md.
#
#   bash deploy/db-backup.sh <thư mục lưu>
#
# Ghi vào tệp tạm, đọc lại được trọn vẹn mới đặt tên thật, nên lần sao lưu hỏng không đụng tới các bản
# đã có. Mã thoát: 0 xong, dòng cuối là đường dẫn tệp; 1 không có bản sao lưu mới dùng được.
set -euo pipefail
umask 077

reason='bị ngắt hoặc gặp lỗi ngoài dự kiến'
complete=
tmp=
errors=
target=
placed= # có thể đã đặt tên đích

# Không in được ra màn hình thì vẫn làm tiếp, không đổi mã thoát.
say() { printf '%s\n' "$@" 2>/dev/null || :; }
warn() { say "$@" >&2; }
fail() {
  reason=$1
  exit 1
}

# Gỡ tên đích mà lần chạy này vừa đặt: cùng inode với tệp tạm thì đúng là tệp đó, không phải bản cũ trùng
# tên. Chỉ trả 0 khi gỡ xong đọc lại được thư mục và không còn tên đó. Không tra được tệp thì không có nghĩa
# là tệp đã mất.
undo_name() {
  local names
  [ "$target" -ef "$tmp" ] && rm -f "$target" && names=$(ls -A "$dir" 2>/dev/null) &&
    [[ $'\n'$names$'\n' != *$'\n'"${target##*/}"$'\n'* ]]
}

# Chỗ duy nhất dọn dẹp và chọn mã thoát.
finish() {
  trap - EXIT
  trap : INT TERM HUP
  set +e
  local code=0
  if [ -z "$complete" ]; then
    code=1
    warn "db-backup: $reason"
    [ -z "$placed" ] || undo_name ||
      warn "Chưa xác nhận được đã gỡ $target. Thấy tệp đó thì đừng dùng, vì không chắc đã xuống đĩa."
    [ -z "$errors" ] || warn "Chi tiết, có thể kèm dữ liệu thật, ở $errors"
  elif [ -n "$errors" ]; then
    rm -f "$errors"
  fi
  [ -z "$tmp" ] || rm -f "$tmp" || warn "Chưa xóa được tệp tạm $tmp, hãy tự xóa."
  exit "$code"
}
trap finish EXIT
# Mã 130 chỉ lọt ra ngoài khi tín hiệu đến đúng lúc `finish` vừa bắt đầu, còn lại `finish` chọn lại mã.
trap 'exit 130' INT TERM HUP
trap '' PIPE

for name in COMPOSE_FILE; do
  [ -n "${!name:-}" ] || fail "thiếu biến $name, xem deploy/README.md"
done
[ $# -eq 1 ] || fail 'cách dùng: db-backup.sh <thư mục lưu>'
dir=$1

# Khóa chung với db-restore.sh, tự nhả khi script và mọi lệnh con của nó kết thúc. Khóa thư mục của tệp
# biến môi trường vì mọi bản mã của cùng một bản cài đều dùng tệp đó.
env_file=$(realpath -e "${COMPOSE_ENV_FILES%%,*}") || fail 'không thấy tệp ở COMPOSE_ENV_FILES'
exec 9<"$(dirname "${BASH_SOURCE[0]}")/compose.yaml"
flock -n 9 || fail 'đang có lần sao lưu hoặc phục hồi khác, chưa làm gì'

[ -d "$dir" ] || mkdir -p "$dir"
# Không tự đổi quyền: thư mục có sẵn có thể đang được chương trình khác dùng.
access=$(stat -c '%a %u' "$dir") || fail "không đọc được quyền của thư mục $dir"
[ "$access" = "700 $EUID" ] ||
  fail "thư mục $dir phải có quyền 700 và thuộc tài khoản đang chạy script, nên dùng một thư mục riêng"

tmp=$(mktemp "$dir/.dang-ghi.XXXXXX")
errors=$(mktemp "$dir/loi-sao-luu.XXXXXX")
# Lỗi của PostgreSQL có thể kèm giá trị của dòng dữ liệu, nên không in ra màn hình.
in_postgres() { docker compose exec -T postgres "$@" 2>>"$errors"; }

# Phiên bản đang chạy lấy từ ảnh của container `api`, kể cả container đã dừng. Tên chỉ để dễ tìm, nên
# không biết phiên bản thì vẫn sao lưu.
running_version() {
  local ids image
  ids=$(docker compose ps -aq api 2>>"$errors") && [ -n "$ids" ] &&
    image=$(docker inspect -f '{{.Config.Image}}' "${ids%%$'\n'*}" 2>>"$errors") &&
    [[ ${image##*:} =~ ^[A-Za-z0-9_.-]+$ ]] && echo "${image##*:}"
}
version=${VPM_VERSION:-local} || version=khong-ro

in_postgres pg_dump -U vpm -d vpm -Fc </dev/null >"$tmp" || fail 'pg_dump hỏng'
# Mục lục nằm ở đầu tệp nên phải đọc hết tệp mới biết chắc không bị cắt giữa chừng.
in_postgres pg_restore -f /dev/null <"$tmp" || fail 'bản sao lưu không đọc lại được trọn vẹn'
sync "$tmp" || fail 'không ghi được xuống đĩa'

now=$(date +%Y%m%d-%H%M%S) || fail 'không lấy được giờ'
target="$dir/vpm-$now-$version.dump"
# `ln` từ chối khi tên đã có, trong cùng một thao tác; `mv` thì ghi đè. Mã 1 là chắc chắn chưa đặt được tên;
# mã khác, như khi bị ngắt, thì có thể đã đặt.
placed=1
ln_code=0
ln -T "$tmp" "$target" || ln_code=$?
[ "$ln_code" != 1 ] || placed=
[ "$ln_code" = 0 ] || fail "không đặt được tên $target, các bản đã có vẫn nguyên"
sync "$dir" || fail 'không ghi được xuống đĩa'
complete=1
say "$target"
