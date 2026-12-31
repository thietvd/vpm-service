#!/usr/bin/env bash
# Kiểm gói triển khai sau khi dựng (Task 06, 09a, 12 đợt 2.3). In từng dòng `T06-xx PASS/FAIL`, chạy hết các
# ca rồi mới thoát mã 1 nếu có ca hỏng. Chạy thế nào thì xem job `docker` ở .github/workflows/ci.yml.
#
#   bash deploy/smoke.sh <tệp biến môi trường>
#
# Script tạo tài khoản quản trị, dừng và dựng lại mọi dịch vụ, nên chỉ làm việc với project
# `vpm-smoke`, không đụng được vào bản chạy thật (project `vpm`). Không in giá trị bí mật.
# Đặt SMOKE_SKIP_RESTORE=true để bỏ khối T09 (sao lưu, phục hồi CSDL) khi PR không đụng phần liên quan;
# mọi giá trị khác (kể cả trống, false, TRUE, 1) đều chạy đủ.
set -uo pipefail

ENV_FILE=$(realpath "${1:?Usage: smoke.sh <env-file>}")
cd "$(dirname "${BASH_SOURCE[0]}")/.." || exit 2

env_value() { sed -n "s/^$1=//p" "$ENV_FILE"; }

COMPOSE=(docker compose -p vpm-smoke --env-file "$ENV_FILE" -f deploy/compose.yaml)
UP=("${COMPOSE[@]}" up -d --no-build --wait --wait-timeout 180)
SERVER_IMAGE=vpm-server:${VPM_VERSION:-local}
WEB_IMAGE=vpm-web:${VPM_VERSION:-local}
HTTP_PORT=$(env_value HTTP_PORT)
HTTPS_PORT=$(env_value HTTPS_PORT)
BASE_URL=$(env_value APP_ORIGIN)
SERVER_VARS=(DATABASE_URL APP_ORIGIN DATA_KEYS DATA_KEY_CURRENT
  S3_ENDPOINT S3_BUCKET S3_ACCESS_KEY_ID S3_SECRET_ACCESS_KEY)
COMPOSE_VARS=("${SERVER_VARS[@]}" POSTGRES_PASSWORD DB_PASSWORD APP_DB_PASSWORD APP_DATABASE_URL SITE_ADDRESS)
# Địa chỉ dành cho tài liệu (RFC 5737), không phải địa chỉ của ai.
FAKE_IP=203.0.113.77

TMP=$(mktemp -d)
FAILED=0

remove_extra() {
  docker rm -f vpm-smoke-web vpm-smoke-sink
  docker network rm vpm-smoke-extra
}
cleanup() {
  remove_extra >/dev/null 2>&1
  rm -rf "$TMP"
}
trap cleanup EXIT

# --- Hàm dùng chung ---------------------------------------------------------------------------

# check <mã ca> <mô tả> <lệnh...>: lệnh trả 0 là đạt.
check() {
  local id=$1 label=$2
  shift 2
  if "$@"; then
    echo "$id PASS $label"
  else
    echo "$id FAIL $label"
    FAILED=1
  fi
}

# Phần chữ có trong mọi tên đăng nhập và giá trị giả của khối T09.
printf '%s\n' t9. smoke.quantri smoke.phuchoi smoke.khac >"$TMP/private"

# In giá trị để dò lỗi: có bí mật hay tên đăng nhập thì ẩn, dài thì cắt. grep trả 1 là chắc chắn không có.
show() {
  grep -qF -f "$TMP/secrets" -f "$TMP/private" <<<"$1"
  if [ $? -eq 1 ]; then printf '%s' "${1:0:300}"; else printf '(ẩn)'; fi
}

# same <mã ca> <mô tả> <mong đợi> <nhận được>
same() {
  check "$1" "$2" test "$3" = "$4"
  [ "$3" = "$4" ] || printf '    mong đợi: %s\n    nhận được: %s\n' "$(show "$3")" "$(show "$4")"
}

# same_hidden <mã ca> <mô tả> <tệp mong đợi> <tệp nhận được>: cho dữ liệu tài khoản, nhật ký. Khác nhau thì
# chỉ in số dòng lệch, không in nội dung.
same_hidden() {
  check "$1" "$2" same_content "$3" "$4"
  same_content "$3" "$4" || printf '    số dòng lệch: %s\n' "$(diff "$3" "$4" 2>/dev/null | grep -c '^[<>]')"
}
same_content() { [ -s "$1" ] && cmp -s "$1" "$2"; }
# is_text <nội dung> <tệp>: tệp đúng y một dòng đó. prints <nội dung> <lệnh...>: lệnh đạt và in đúng y dòng đó. Dùng thay
# `same` khi lệnh có dùng mật khẩu: hỏng thì không in gì, vì `show` không nhận ra một đoạn cắt của mật khẩu.
is_text() { printf '%s\n' "$1" | cmp -s - "$2"; }
prints() {
  local want=$1
  shift
  "$@" >"$TMP/prints.out" 2>>"$TMP/sql.err" && is_text "$want" "$TMP/prints.out"
}

# private_file <tệp>: ghi stdin vào tệp chỉ chủ đọc được, để bí mật không nằm trong đối số của lệnh nào.
private_file() { (umask 077 && cat >"$1"); }

quiet() { "$@" >/dev/null 2>&1; }
not() { ! "$@"; }

# keep_secret <giá trị>: từ đây giá trị này không được có trong đầu ra nào.
keep_secret() {
  echo "$1" >>"$TMP/secrets"
  [ "${GITHUB_ACTIONS:-}" != true ] || echo "::add-mask::$1"
}

# logged <lệnh...>: hỏng thì chỉ in mã thoát. Đầu ra ở `cmd.log`, không in ra vì có thể kèm dữ liệu.
logged() {
  LAST_OK=0
  "$@" >"$TMP/cmd.log" 2>&1 && {
    LAST_OK=1
    return 0
  }
  printf '    thoát mã %s\n' "$?"
  return 1
}

# lacks <mẫu> <tệp>: chắc chắn không có. grep lỗi (mã 2) hay tệp thiếu là hỏng, không phải đạt.
lacks() {
  grep -qE -e "$1" "$2"
  [ $? -eq 1 ]
}
# absent <mã ca> <mô tả> <mẫu> <tệp>: như `lacks`, có dòng vi phạm thì in vài dòng.
absent() {
  local found
  check "$1" "$2" lacks "$3" "$4"
  if found=$(grep -m 5 -E -e "$3" "$4"); then printf '    có: %s\n' "$(show "$found")"; fi
}
# exits <mã thoát> <câu phải in> <lệnh...>: đúng mã, và in đúng câu đó. Đầu ra ở `exits.log`; hỏng thì chỉ
# in mã thoát, như `logged`.
exits() {
  local expected=$1 message=$2 code
  shift 2
  LAST_OK=0
  "$@" >"$TMP/exits.log" 2>&1
  code=$?
  if [ "$code" = "$expected" ] && grep -qF -e "$message" "$TMP/exits.log"; then
    LAST_OK=1
    return 0
  fi
  printf '    thoát mã %s, phải là %s kèm đúng câu phải in\n' "$code" "$expected"
  return 1
}
# dump_path <thư mục> <exits|cmd>: chỉ trả đường dẫn bản sao lưu ở dòng cuối log khi lệnh ngay trước đạt,
# đúng dạng tên trong đúng thư mục và tệp có thật; không thì trả đường dẫn cố định không tồn tại, không in gì.
dump_path() {
  local dir=$1 last=
  if [ "${LAST_OK:-0}" = 1 ]; then
    case $2 in
      exits) last=$(tail -n 1 "$TMP/exits.log" 2>/dev/null) ;;
      cmd) last=$(tail -n 1 "$TMP/cmd.log" 2>/dev/null) ;;
    esac
  fi
  if [ -n "$last" ] && [ "${last%/*}" = "$dir" ] &&
    [[ ${last##*/} =~ ^vpm-[0-9]{8}-[0-9]{6}-[A-Za-z0-9_.-]+\.dump$ ]] &&
    [ -f "$last" ]; then
    printf '%s' "$last"
    return 0
  fi
  printf '%s' "$TMP/khong-co.dump"
}
# no_secret <tệp>: tệp có nội dung và không chứa bí mật.
no_secret() {
  [ -s "$1" ] || return 1
  grep -qFf "$TMP/secrets" "$1"
  [ $? -eq 1 ]
}

# wait_until <số giây tối đa> <lệnh...>
wait_until() {
  local end=$((SECONDS + $1))
  shift
  until "$@"; do
    ((SECONDS < end)) || return 1
    sleep 1
  done
}

# fetch <tên> <địa chỉ> [tham số curl...]: ghi header ra <tên>.h, thân ra <tên>.b, in mã HTTP.
fetch() {
  local name=$1 url=$2
  shift 2
  : >"$TMP/$name.h"
  : >"$TMP/$name.b"
  curl -sS --max-time 10 -D "$TMP/$name.h" -o "$TMP/$name.b" -w '%{http_code}' "$@" "$url" \
    2>"$TMP/curl.log"
}
site_up() { [ "$(fetch site "$@")" = 200 ]; }

# header_of <tên> <header>: mọi giá trị của header, mỗi giá trị một dòng. Chỉ lấy phản hồi cuối: gửi
# thân lớn thì trước đó còn có phản hồi `100 Continue`.
header_of() {
  tr -d '\r' <"$TMP/$1.h" |
    awk '/^HTTP\// { block = "" } { block = block $0 "\n" } END { printf "%s", block }' |
    sed -n "s/^$2: //Ip"
}

# sql_loud <vai trò> <CSDL> <câu lệnh>. `sql_as` thì giấu câu lỗi, vì câu lỗi có thể kèm dữ liệu.
sql_loud() { "${COMPOSE[@]}" exec -T postgres psql -U "$1" -d "$2" -v ON_ERROR_STOP=1 -Atqc "$3"; }
sql_as() { sql_loud "$@" 2>>"$TMP/sql.err"; }
sql() { sql_as vpm vpm "$1"; }
sql_admin() { sql_as postgres vpm "$1"; }
# sql_private <câu lệnh>: như `sql`, nhưng câu hỏng cũng không vào nhật ký `postgres`, là thứ job in ra khi
# có ca đỏ. Cho mọi câu có tên đăng nhập hoặc đọc dữ liệu tài khoản, nhật ký.
UNLOGGED='PGOPTIONS=-c log_min_messages=panic -c log_min_error_statement=panic'
sql_private() {
  "${COMPOSE[@]}" exec -T -e "$UNLOGGED" postgres \
    psql -U postgres -d vpm -v ON_ERROR_STOP=1 -Atq -c 'set role vpm' -c "$1" 2>>"$TMP/sql.err"
}

# app_login <câu lệnh>: nối bằng `vpm_app`, phải đúng mật khẩu. Đi qua mạng của compose, vì ảnh postgres không
# hỏi mật khẩu khi nối qua socket hay 127.0.0.1. Mật khẩu lấy từ biến của chính container.
app_login() {
  # shellcheck disable=SC2016 # để nguyên cho sh trong container
  "${COMPOSE[@]}" exec -T postgres sh -c \
    'PGPASSWORD=$APP_DB_PASSWORD psql -h postgres -U vpm_app -d vpm -v ON_ERROR_STOP=1 -Atqc "$0"' "$1"
}
# app_rights <tệp>: mọi quyền cấp thẳng cho `vpm_app` ở CSDL `vpm`, theo tên để so được sau khi phục hồi.
app_rights() {
  sql_admin "
    select concat_ws('|', o.kind, o.name, g.privilege_type, g.is_grantable)
    from (
      select 'database' as kind, datname::text as name, datacl as acl from pg_database where datname = 'vpm'
      union all select 'schema', nspname::text, nspacl from pg_namespace
      union all select 'relation', oid::regclass::text, relacl from pg_class
      union all select 'column', attrelid::regclass::text || '.' || attname::text, attacl from pg_attribute
      union all select 'routine', oid::regprocedure::text, proacl from pg_proc
      union all select 'default', defaclnamespace::text || '.' || defaclobjtype::text, defaclacl from pg_default_acl
    ) o cross join lateral aclexplode(o.acl) g
    where g.grantee = 'vpm_app'::regrole
    order by 1" >"$1"
}
# check_app_role <mã ca>: `vpm_app` đúng như trước lúc sao lưu (`rights.want`), và làm được thật.
check_app_role() {
  check "$1" 'đọc được quyền của vpm_app' app_rights "$TMP/rights.now"
  same_hidden "$1" 'quyền cấp thẳng đúng như trước lúc sao lưu' "$TMP/rights.want" "$TMP/rights.now"
  check "$1" 'đăng nhập được, đúng là vpm_app' prints vpm_app app_login 'select current_user'
  check "$1" 'ghi được đúng một dòng nhật ký' prints 1 app_login \
    "begin; insert into audit_log (entity, entity_id, field, at, source) values ('user', '0', 't12', now(), 'SYSTEM') returning 1; rollback"
  check "$1" 'không sửa được nhật ký' \
    exits 1 'permission denied for table audit_log' app_login 'update audit_log set field = field where false'
  check "$1" 'không xóa được nhật ký' \
    exits 1 'permission denied for table audit_log' app_login 'delete from audit_log where false'
}
# app_connects <mã ca>: thay CSDL xong thì `vpm_app` đăng nhập thật được vào `vpm`.
app_connects() {
  check "$1" 'vpm_app đăng nhập được vào CSDL đã phục hồi' prints vpm_app app_login 'select current_user'
}
# state_of <dịch vụ>: trạng thái và sức khỏe của container.
state_of() {
  docker inspect -f '{{.State.Status}} {{.State.Health.Status}}' "$("${COMPOSE[@]}" ps -aq "$1")"
}

# Biến đặt như ở deploy/README.md.
DB_ENV=(env COMPOSE_PROJECT_NAME=vpm-smoke COMPOSE_FILE=deploy/compose.yaml COMPOSE_ENV_FILES="$ENV_FILE")
backup() { "${DB_ENV[@]}" bash deploy/db-backup.sh "$1"; }
# readme_section_block <tiêu đề mục> <n>: đúng nguyên văn khối bash thứ n của mục đó trong README.
readme_section_block() {
  awk -v title="## $1" -v want="$2" '
    /^## / { inside = ($0 == title) }
    /^ *```bash$/ { on = inside; n += on; next }
    /^ *```$/ { on = 0; next }
    on && n == want { print; found = 1 }
    END { exit !found }' deploy/README.md
}
run_block() { "${DB_ENV[@]}" bash "$1" </dev/null; }
# fill_block <tiêu đề mục> <n> <tệp kết quả> [TÊN=giá trị...]: nguyên khối đó, đã điền mọi dòng `TÊN=''`.
fill_block() {
  local out=$3 pair rules=(-e '')
  for pair in "${@:4}"; do
    rules+=(-e "s|^( *${pair%%=*})=''\$|\\1='${pair#*=}'|")
  done
  readme_section_block "$1" "$2" | sed -E "${rules[@]}" >"$out" && [ -s "$out" ] && lacks "^ *[A-Z_]+=''\$" "$out"
}

# read_logs <tệp kết quả> [tham số của `compose logs`...]
read_logs() {
  local out=$1
  shift
  "${COMPOSE[@]}" logs --no-color "$@" >"$out" 2>&1
}
# worker_started <thời điểm>: tiến trình nền đã khởi động xong kể từ thời điểm đó.
worker_started() {
  read_logs "$TMP/worker.log" --no-log-prefix --since "$1" worker &&
    grep -qF 'VPM worker started' "$TMP/worker.log"
}
now() { date -u +%Y-%m-%dT%H:%M:%SZ; }

check_logs_have_no_secret() {
  check T06-08 "đọc được nhật ký dịch vụ ($1)" read_logs "$TMP/all.log"
  check T06-08 "nhật ký dịch vụ không có giá trị bí mật ($1)" no_secret "$TMP/all.log"
}

for name in POSTGRES_PASSWORD DB_PASSWORD APP_DB_PASSWORD S3_ACCESS_KEY_ID S3_SECRET_ACCESS_KEY; do
  env_value "$name"
done >"$TMP/secrets"
env_value DATA_KEYS | sed 's/^[0-9]*://' >>"$TMP/secrets"
if [ "$(grep -c . "$TMP/secrets")" != 6 ]; then
  echo 'Tệp biến môi trường thiếu giá trị bí mật nên không kiểm được việc lộ bí mật.' >&2
  exit 2
fi

# --- T06-01: ảnh không mang theo tệp cấm --------------------------------------------------------

# Tầng cuối chỉ chép vài thư mục, nên phải soát cả thứ `.dockerignore` cho vào lúc dựng.
FORBIDDEN='(^|/)\.env[^/]*$|(^|/)\.git(/|$)|\.(eml|mbox|pst)$|(^|/)reference/'

canaries_exist() { [ -f .env ] && [ -f moi.eml ] && [ -f moi.mbox ] && [ -f reference/moi.txt ]; }
check T06-01 'có tệp mồi trong thư mục dựng (job tạo trước khi dựng)' canaries_exist

list_context() {
  printf 'FROM scratch\nCOPY . /\n' |
    docker build -f - -o "type=local,dest=$TMP/context" . >"$TMP/context.log" 2>&1 || return 1
  (cd "$TMP/context" && find . -type f -printf '%P\n') >"$TMP/context.txt"
}
list_image() { # <tên> <ảnh>
  local id code
  id=$(docker create "$2" 2>"$TMP/$1.create.log") || return 1
  docker export "$id" | tar -t | LC_ALL=C sort >"$TMP/$1.txt"
  code=$?
  docker rm "$id" >/dev/null || return 1
  return "$code"
}
base_of() { sed -n "s/^FROM \([^ ]*\) AS $1\$/\1/p" Dockerfile; }

# Năm việc không phụ thuộc nhau nên chạy cùng lúc, rồi xét mã thoát của từng việc.
declare -A LISTING
list_context &
LISTING[context]=$!
list_image server "$SERVER_IMAGE" &
LISTING[server]=$!
list_image web "$WEB_IMAGE" &
LISTING[web]=$!
list_image server-base "$(base_of server)" &
LISTING[server-base]=$!
list_image web-base "$(base_of web)" &
LISTING[web-base]=$!
for name in context server web server-base web-base; do
  check T06-01 "đọc trọn danh sách tệp: $name" wait "${LISTING[$name]}"
done

check T06-01 'danh sách tệp lúc dựng có Dockerfile' grep -qx Dockerfile "$TMP/context.txt"
absent T06-01 'lúc dựng không có .env, .git, reference, thư' "$FORBIDDEN" "$TMP/context.txt"
same T06-01 'lúc dựng chỉ có một tệp tài liệu là DESIGN.md' \
  docs/thiet-ke/giao-dien/DESIGN.md "$(grep '^docs/' "$TMP/context.txt" | head -5)"

# Soát mọi đường dẫn, chỉ trừ những tệp vốn có trong ảnh nền đã ghim digest.
list_added() { # <tên>
  LC_ALL=C comm -23 "$TMP/$1.txt" "$TMP/$1-base.txt" >"$TMP/$1.added" && [ -s "$TMP/$1.added" ]
}
check_image() { # <tên> <ảnh> <tệp phải có...>
  local name=$1 image=$2 file
  shift 2
  for file in "$@"; do
    check T06-01 "ảnh $name có $file" grep -qx "$file" "$TMP/$name.txt"
  done
  check T06-01 "tách được phần thêm vào ảnh nền: $name" list_added "$name"
  absent T06-01 "ảnh $name không có tệp cấm" "$FORBIDDEN" "$TMP/$name.added"
  check T06-01 "đọc được lịch sử ảnh $name" \
    eval 'docker history --no-trunc --format "{{.CreatedBy}}" "$image" >"$TMP/$name.history"'
  check T06-01 "lịch sử ảnh $name không nhắc tệp cấm" lacks \
    '(^|[^A-Za-z0-9])\.(env|git)([^A-Za-z0-9]|$)|\.(eml|mbox|pst)|reference/' "$TMP/$name.history"
  check T06-01 "lịch sử ảnh $name không có giá trị bí mật" no_secret "$TMP/$name.history"
}
check_image server "$SERVER_IMAGE" app/apps/api/dist/main.js app/apps/api/dist/worker.js \
  app/apps/api/src/migrations/meta/_journal.json
check_image web "$WEB_IMAGE" srv/index.html etc/caddy/Caddyfile
check T06-01 'ảnh web không phải bản demo' lacks mockServiceWorker "$TMP/web.txt"

# --- T06-02, T06-03, T06-04: đi qua Caddy ----------------------------------------------------------

check T06-02 'web nhận kết nối' wait_until 30 site_up "$BASE_URL/"
same T06-02 'GET /api/v1/health' '200 {"status":"ok","db":"ok"}' \
  "$(fetch health "$BASE_URL/api/v1/health") $(cat "$TMP/health.b")"

same T06-03 'GET / trả 200' 200 "$(fetch index "$BASE_URL/")"
check T06-03 'GET / trả index.html' grep -q '<div id="root">' "$TMP/index.b"
same T06-03 'index.html không lưu cache' no-store "$(header_of index Cache-Control)"
same T06-03 'GET /thiet-bi/1 trả 200' 200 "$(fetch route "$BASE_URL/thiet-bi/1")"
check T06-03 'GET /thiet-bi/1 trả index.html' cmp -s "$TMP/index.b" "$TMP/route.b"
same T06-03 'GET /thiet-bi/1 không lưu cache' no-store "$(header_of route Cache-Control)"

ASSET=$(grep -oE '/assets/[^"]+\.js' "$TMP/index.b" | head -1)
same T06-03 'tệp có mã băm trả 200' 200 "$(fetch asset "$BASE_URL${ASSET:-/khong-thay}" -H 'Accept-Encoding: gzip')"
same T06-03 'tệp có mã băm lưu cache một năm' 'public, max-age=31536000, immutable' \
  "$(header_of asset Cache-Control)"
same T06-03 'tệp có mã băm được nén' gzip "$(header_of asset Content-Encoding)"
for path in /assets/khong-co-12345678.js /khong-co.js; do
  same T06-03 "$path trả 404" 404 "$(fetch missing "$BASE_URL$path")"
  check T06-03 "$path không trả index.html" lacks '<div id="root">' "$TMP/missing.b"
  same T06-03 "$path không lưu cache" no-store "$(header_of missing Cache-Control)"
done
same T06-03 'favicon phải hỏi lại máy chủ' '200 no-cache' \
  "$(fetch icon "$BASE_URL/favicon.ico") $(header_of icon Cache-Control)"

CSP="default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'"
check_headers() { # <tên đã fetch> <mô tả>
  same T06-04 "$2: Content-Security-Policy" "$CSP" "$(header_of "$1" Content-Security-Policy)"
  same T06-04 "$2: X-Content-Type-Options" nosniff "$(header_of "$1" X-Content-Type-Options)"
  same T06-04 "$2: X-Frame-Options" DENY "$(header_of "$1" X-Frame-Options)"
  same T06-04 "$2: Referrer-Policy" same-origin "$(header_of "$1" Referrer-Policy)"
  same T06-04 "$2: X-Robots-Tag" 'noindex, nofollow' "$(header_of "$1" X-Robots-Tag)"
}
check_headers index '/'
check_headers health '/api/v1/health'
check_headers missing '404 của tệp tĩnh'
same T06-04 'API trả 404 khi không có đường dẫn' 404 "$(fetch no-api "$BASE_URL/api/v1/khong-co")"
check_headers no-api '404 của API'
absent T06-04 'chạy HTTP thì không có Strict-Transport-Security' \
  '^[Ss]trict-[Tt]ransport-[Ss]ecurity:' "$TMP/index.h"

# Một container `web` riêng: gắn thêm một tệp tên cố định, và đứng trước một máy chủ giả đọc hết thân
# yêu cầu. API thật tự từ chối thân lớn rất sớm, nên không cho biết giới hạn của Caddy có chạy không.
SINK="import('node:http').then(({ createServer }) => createServer((req, res) => {
  req.resume();
  req.on('end', () => res.end('ok'));
}).listen(3000))"
start_extra() {
  echo '// tệp thử' >"$TMP/co-dinh.js"
  chmod 644 "$TMP/co-dinh.js"
  docker network create vpm-smoke-extra &&
    docker run -d --name vpm-smoke-sink --network vpm-smoke-extra --network-alias api \
      "$SERVER_IMAGE" node -e "$SINK" &&
    docker run -d --name vpm-smoke-web --network vpm-smoke-extra -p 127.0.0.1::80 \
      -e SITE_ADDRESS=:80 -v "$TMP/co-dinh.js:/srv/assets/co-dinh.js:ro" "$WEB_IMAGE"
}
check T06-03 'chạy được container web riêng' logged start_extra
EXTRA_URL=http://$(docker port vpm-smoke-web 80/tcp 2>/dev/null | head -1)
check T06-03 'container web riêng nhận kết nối' wait_until 30 site_up "$EXTRA_URL/"
check T06-03 'máy chủ giả nhận kết nối' wait_until 30 site_up "$EXTRA_URL/api/v1/thu"
same T06-03 'tệp trong /assets không có mã băm phải hỏi lại máy chủ' '200 no-cache' \
  "$(fetch fixed "$EXTRA_URL/assets/co-dinh.js") $(header_of fixed Cache-Control)"
check T06-03 'tệp trong /assets không có mã băm trả đúng nội dung' \
  cmp -s "$TMP/co-dinh.js" "$TMP/fixed.b"
send_zeros() { # <tên> <số byte>
  head -c "$2" /dev/zero >"$TMP/body"
  fetch "$1" "$EXTRA_URL/api/v1/thu" -H 'Content-Type: application/octet-stream' --data-binary "@$TMP/body"
}
same T06-03 'thân đúng 12 MB đi qua' 200 "$(send_zeros body-ok 12000000)"
same T06-03 'thân hơn 12 MB một byte bị Caddy từ chối' 413 "$(send_zeros body-big 12000001)"
check_headers body-big '413 của Caddy'
check T06-03 'dọn được container web riêng' logged remove_extra

# --- T06-05, T06-09, T06-11, T12-11, T12-12: từng container ----------------------------------------

check T06-05 'nhật ký tiến trình nền có "VPM worker started"' \
  wait_until 60 worker_started 1970-01-01T00:00:00Z
same T06-05 'hàng đợi có trong schema pgboss' 'email.process email.process.dead email.retention' \
  "$(sql "select name from pgboss.queue where name like 'email.%' order by name" | xargs)"

for service in api worker; do
  same T06-09 "$service: lệnh chạy trong container không phải root" 1000 \
    "$("${COMPOSE[@]}" exec -T "$service" id -u)"
  same T06-09 "$service: tiến trình chính không phải root" 1000 \
    "$("${COMPOSE[@]}" exec -T "$service" sed -n 's/^Uid:[[:space:]]*\([0-9]*\).*/\1/p' /proc/1/status)"
done

# Mỗi cổng một dòng rồi mới xếp: thứ tự Docker trả về không cố định.
ports_of() {
  docker inspect -f '{{range $p, $b := .HostConfig.PortBindings}}{{$p}}={{range $b}}{{.HostPort}}{{end}}{{println}}{{end}}{{.HostConfig.NetworkMode}}' \
    "$("${COMPOSE[@]}" ps -q "$1")" | LC_ALL=C sort | xargs
}
for service in postgres api worker; do
  same T06-11 "$service không mở cổng ra ngoài" vpm-smoke_default "$(ports_of "$service")"
done
same T06-11 'web chỉ mở hai cổng đã đặt' \
  "443/tcp=$HTTPS_PORT 80/tcp=$HTTP_PORT vpm-smoke_default" "$(ports_of web)"

grep -vE '^HTTPS?_PORT=' "$ENV_FILE" >"$TMP/default.env"
# `config` in cả bí mật, nên chỉ lấy phần cổng và không ghi đầu ra thô vào đâu.
default_ports() {
  docker compose -p vpm-smoke --env-file "$TMP/default.env" -f deploy/compose.yaml config --format json |
    jq -r '.services | to_entries[] | .key as $s | .value.ports[]? | "\($s) \(.published):\(.target)"' |
    LC_ALL=C sort | xargs
}
same T06-11 'không đặt biến cổng thì chỉ web mở 80 và 443' 'web 443:443 web 80:80' "$(default_ports)"

# T12-11 (trước là T06-12): lọc theo địa chỉ của từng container, để phép kiểm sức khỏe của `postgres`, nối bằng
# `vpm` từ 127.0.0.1, không lẫn vào. API vừa trả lời thì còn giữ kết nối.
address_of() {
  docker inspect -f '{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}' "$("${COMPOSE[@]}" ps -q "$1")"
}
fetch health "$BASE_URL/api/v1/health" >/dev/null
for service in api worker; do
  same T12-11 "$service: mọi kết nối là vpm_app, không có quyền quản trị, không là chủ bảng nào" \
    'vpm_app super=f createdb=f createrole=f replication=f bypassrls=f owns=0' \
    "$(sql_admin "select distinct format('%s super=%s createdb=%s createrole=%s replication=%s bypassrls=%s owns=%s', r.rolname, r.rolsuper, r.rolcreatedb, r.rolcreaterole, r.rolreplication, r.rolbypassrls, (select count(*) from pg_class c where c.relowner = r.oid)) from pg_stat_activity a join pg_roles r on r.oid = a.usesysid where a.client_addr = '$(address_of "$service")'")"
done

# T12-12: biến môi trường thật của từng container.
service_env() { "${COMPOSE[@]}" exec -T "$1" env | private_file "$TMP/$1.vars"; }
migrate_env() { "${COMPOSE[@]}" run --rm --no-deps migrate env </dev/null 2>/dev/null | private_file "$TMP/migrate.vars"; }
image_env() { docker run --rm --network none "$SERVER_IMAGE" env >"$TMP/image.vars"; }
var_names() { cut -d= -f1 "$1" | LC_ALL=C sort -u; }
# has_none <tệp> <biến...>: tệp có nội dung, và không có giá trị của biến nào trong số này.
has_none() {
  local file=$1 name
  shift
  for name in "$@"; do env_value "$name" | sed 's/^[0-9]*://'; done | private_file "$TMP/values"
  [ -s "$file" ] && [ "$(grep -c . "$TMP/values")" = $# ] || return 1
  grep -qFf "$TMP/values" "$file"
  [ $? -eq 1 ]
}
for service in api worker; do
  check T12-12 "$service: đọc được biến môi trường" service_env "$service"
  check T12-12 "$service: DATABASE_URL là của vpm_app" grep -q '^DATABASE_URL=postgres://vpm_app:' "$TMP/$service.vars"
  check T12-12 "$service: không có mật khẩu của vpm" has_none "$TMP/$service.vars" DB_PASSWORD
  check T12-12 "$service: không có mật khẩu của postgres" has_none "$TMP/$service.vars" POSTGRES_PASSWORD
done
check T12-12 'đọc được biến môi trường của migrate' migrate_env
check T12-12 'đọc được biến môi trường có sẵn trong ảnh' image_env
same T12-12 'migrate chỉ nhận đúng một biến' DATABASE_URL \
  "$(LC_ALL=C comm -13 <(var_names "$TMP/image.vars") <(var_names "$TMP/migrate.vars") | xargs)"
# So thêm cấu hình đã kết xuất: phép trên không thấy một biến ghi đè lên biến có sẵn trong ảnh.
migrate_config() { "${COMPOSE[@]}" --profile migrate config --format json | jq -r ".services.migrate.environment | $1"; }
same T12-12 'cấu hình của migrate khai đúng một biến' DATABASE_URL "$(migrate_config 'keys | join(" ")')"
migrate_config .DATABASE_URL | private_file "$TMP/url.now"
env_value DATABASE_URL | private_file "$TMP/url.want"
same_hidden T12-12 'migrate nhận đúng DATABASE_URL của tệp biến' "$TMP/url.want" "$TMP/url.now"
check T12-12 'migrate không có khóa dữ liệu' has_none "$TMP/migrate.vars" DATA_KEYS
check T12-12 'migrate không có khóa kho tệp' has_none "$TMP/migrate.vars" S3_ACCESS_KEY_ID S3_SECRET_ACCESS_KEY

# --- T06-10, T06-14: trình duyệt, địa chỉ người dùng ------------------------------------------------

check T06-10 'smoke-ui.mjs chạy hết và đạt' \
  env SMOKE_FAKE_IP="$FAKE_IP" node deploy/smoke-ui.mjs "$BASE_URL" "${COMPOSE[@]}"

# Trình duyệt ở trên gửi X-Forwarded-For giả trong mọi yêu cầu.
same T06-14 'phiên đăng nhập không lưu địa chỉ giả' t \
  "$(sql "select count(*) > 0 and bool_and(ip is not null and position('$FAKE_IP' in ip) = 0) from user_session")"
# Đăng nhập sai chỉ dùng địa chỉ để giới hạn 10 lần mỗi phút: đổi địa chỉ giả liên tục vẫn bị chặn.
for i in 1 2 3 4 5 6 7 8 9 10 11; do
  LOGIN=$(fetch login "$BASE_URL/api/v1/auth/login" -H "X-Forwarded-For: 198.51.100.$i" \
    -H 'Content-Type: application/json' --data '{"username":"khong.co","password":"sai-mat-khau"}')
done
same T06-14 'đổi địa chỉ giả không né được giới hạn đăng nhập' 429 "$LOGIN"

# --- T06-06: dừng tiến trình nền --------------------------------------------------------------------

WORKER_ID=$("${COMPOSE[@]}" ps -q worker)
STOP_FROM=$SECONDS
check T06-06 'lệnh dừng chạy xong' logged "${COMPOSE[@]}" stop worker
STOP_TOOK=$((SECONDS - STOP_FROM))
same T06-06 'thoát mã 0, không bị giết' 'exited 0 false' \
  "$(docker inspect -f '{{.State.Status}} {{.State.ExitCode}} {{.State.OOMKilled}}' "$WORKER_ID")"
check T06-06 "dừng trong 45 giây (mất ${STOP_TOOK} giây)" test "$STOP_TOOK" -lt 45
check T06-06 'đọc được nhật ký tiến trình nền' read_logs "$TMP/stop.log" worker
check T06-06 'nhật ký có "pg-boss stopped"' grep -qF 'pg-boss stopped' "$TMP/stop.log"
check T06-06 'không chạm chốt chặn 40 giây' lacks WORKER_SHUTDOWN_HARD_LIMIT "$TMP/stop.log"
check_logs_have_no_secret 'trước khi dựng lại'

# --- T12-14c, T12-19a, T12-19b: nguyên khối README với `docker`, `git`, `bash` giả --------------------
# Không cần Docker. Chương trình giả ghi mỗi lời gọi một dòng `<VPM_VERSION> <lệnh>`, từng đối số viết theo `%q`, nên
# khối thiếu bước, sai thứ tự, gộp hai đối số làm một, hay không dừng khi một bước hỏng đều lộ ra. `git` giả chỉ ghi
# rồi gọi `git` thật trên kho thử.

mkdir "$TMP/ghi"
cat >"$TMP/ghi/docker" <<'FAKE_CALL'
#!/bin/bash
printf -v args ' %q' "$@"
call="${VPM_VERSION:--} ${0##*/}$args"
code=0
case $call in
  *' git rev-parse --short HEAD') echo the-moi ;;
  # Được chọn để hỏng thì vẫn in đủ nội dung: khối phải xét mã thoát, không chỉ xét nội dung. In qua tệp, để `cmp` dừng
  # đọc sớm cũng không làm đổi mã thoát của `git`.
  *' git '*)
    "$REAL_GIT" "$@" >"$CALLS.out" || code=$?
    cat "$CALLS.out" 2>/dev/null
    ;;
esac
# FAIL_AT không kèm phiên bản thì hỏng ở mọi lần gọi lệnh đó.
if [ "$call" = "$FAIL_AT" ] || [ "${call#* }" = "$FAIL_AT" ]; then code=$FAIL_CODE; fi
echo "$code $call" >>"$CALLS"
exit "$code"
FAKE_CALL
chmod 700 "$TMP/ghi/docker"
for name in git bash; do cp "$TMP/ghi/docker" "$TMP/ghi/$name"; done
REAL_GIT=$(command -v git)
export REAL_GIT

# Mỗi bản mã là một kho git: nhánh `ma-moi` có `compose.yaml` y như tệp của kho này, nhánh `ma-cu` có tệp cần thử, dựng
# từ chính tệp đó, nên nó đổi cách viết tên dịch vụ mà README không còn nhận ra thì ca đỏ.
make_base() {
  local base=$TMP/ban/goc
  git init -q --template= -b ma-moi "$base" && mkdir "$base/deploy" && cp .gitattributes "$base" &&
    cp deploy/compose.yaml "$base/deploy" && echo ma-moi >"$base/ten-ban" &&
    printf '[user]\nname = thu\nemail = thu@example.com\n[commit]\ngpgsign = false\n[core]\nhooksPath = /dev/null\n' \
      >>"$base/.git/config" &&
    git -C "$base" add -A && git -C "$base" commit -qm ma-moi && git -C "$base" checkout -qb ma-cu
}
make_version() { # <tên> [tham số của sed...]: không có tham số thì bản đó không có tệp
  local dir=$TMP/ban/$1 file=$TMP/ban/$1/deploy/compose.yaml
  cp -r "$TMP/ban/goc" "$dir" && echo "$1" >"$dir/ten-ban" || return 1
  if [ $# -eq 1 ]; then rm "$file"; else sed "${@:2}" deploy/compose.yaml >"$file"; fi &&
    git -C "$dir" commit -qam "$1"
}
# edit_version <tên>: người vận hành sửa `compose.yaml` ngay trên máy. Compose vẫn nhận dịch vụ `migrate`, còn khối thì
# không nhận ra dòng đó.
edit_version() {
  local file=$TMP/ban/$1/deploy/compose.yaml
  sed 's/^  migrate:$/  migrate: # ghi chú/' deploy/compose.yaml >"$file"
}
# Chỉ mất mục `migrate`. Chữ `migrate` vẫn còn ở phần giải thích.
NO_MIGRATE=(-e '/^  migrate:$/,/^$/d')
make_versions() {
  local name
  mkdir "$TMP/ban" && make_base && make_version co-migrate -e '' && make_version chua-migrate "${NO_MIGRATE[@]}" &&
    make_version ten-gan-giong -e 's/^  migrate:$/  migrate-cu:/' &&
    make_version ten-thut-sau -e 's/^  migrate:$/  khac:\n    migrate:/' &&
    make_version thieu-tep && make_version tep-rong -e d || return 1
  for name in postgres api worker web; do
    make_version "thieu-$name" "${NO_MIGRATE[@]}" -e "/^  $name:\$/d" &&
      # Không có dịch vụ đó, nhưng còn tên gần giống và còn đúng tên ở mức thụt sâu hơn.
      make_version "gan-giong-$name" "${NO_MIGRATE[@]}" -e "s/^  $name:\$/  $name-cu:\n    depends_on:\n      $name:/" &&
      # Có chữ đứng sau tên: không đúng cả dòng thì khối dừng, không đoán.
      make_version "them-chu-$name" "${NO_MIGRATE[@]}" -e "s/^  $name:\$/  $name: # ghi chú/" || return 1
  done
  make_version sua-tai-cho -e '' && edit_version sua-tai-cho &&
    make_version sua-da-add -e '' && edit_version sua-da-add && git -C "$TMP/ban/sua-da-add" add -A &&
    make_version xoa-tai-cho -e '' && rm "$TMP/ban/xoa-tai-cho/deploy/compose.yaml" || return 1
  # Hai cờ này làm Git coi như tệp không bị sửa.
  for name in assume-unchanged skip-worktree; do
    make_version "sua-$name" -e '' && git -C "$TMP/ban/sua-$name" update-index "--$name" deploy/compose.yaml &&
      edit_version "sua-$name" || return 1
  done
  # Đứng trong thư mục con có tệp cùng tên, ngoài Git. Nội dung y như commit, nên chỉ đường dẫn mới phân biệt được.
  make_version trong-thu-muc-con -e '' && mkdir -p "$TMP/ban/trong-thu-muc-con/con/deploy" &&
    cp "$TMP/ban/trong-thu-muc-con/deploy/compose.yaml" "$TMP/ban/trong-thu-muc-con/con/deploy"
}
# versions_differ: mỗi bản đúng là có, thiếu những dòng cần thử.
versions_differ() {
  local name
  for name in co-migrate chua-migrate ten-gan-giong ten-thut-sau {thieu,gan-giong,them-chu}-{postgres,api,worker,web} \
    sua-{tai-cho,da-add,assume-unchanged,skip-worktree} trong-thu-muc-con/con; do
    echo "$name $(grep -oxE '  (postgres|migrate|api|worker|web):' "$TMP/ban/$name/deploy/compose.yaml" | tr -d ' :' | xargs)"
  done
}
check T12-14c 'dựng được các bản compose.yaml' make_versions
same T12-14c 'mỗi bản có đúng các dịch vụ cần thử' 'co-migrate postgres migrate api worker web
chua-migrate postgres api worker web
ten-gan-giong postgres api worker web
ten-thut-sau postgres api worker web
thieu-postgres api worker web
thieu-api postgres worker web
thieu-worker postgres api web
thieu-web postgres api worker
gan-giong-postgres api worker web
gan-giong-api postgres worker web
gan-giong-worker postgres api web
gan-giong-web postgres api worker
them-chu-postgres api worker web
them-chu-api postgres worker web
them-chu-worker postgres api web
them-chu-web postgres api worker
sua-tai-cho postgres api worker web
sua-da-add postgres api worker web
sua-assume-unchanged postgres api worker web
sua-skip-worktree postgres api worker web
trong-thu-muc-con/con postgres migrate api worker web' "$(versions_differ)"
flagged() { git -C "$TMP/ban/$1" ls-files -v deploy/compose.yaml; }
same T12-14c 'hai bản có cờ đúng là đang có cờ' 'h deploy/compose.yaml S deploy/compose.yaml' \
  "$(flagged sua-assume-unchanged) $(flagged sua-skip-worktree)"

# block_calls <tệp khối> <bản mã> <lời gọi phải hỏng> [mã thoát của lời gọi đó]: in mọi lời gọi kèm mã thoát, rồi mã
# thoát của khối.
block_calls() {
  local code=0
  git -C "$TMP/ban/$2" checkout -q ma-moi >/dev/null 2>&1 || echo 'không mở lại được ma-moi'
  : >"$TMP/calls"
  (cd "$TMP/ban/$2" && PATH="$TMP/ghi:$PATH" CALLS=$TMP/calls FAIL_AT=$3 FAIL_CODE=${4:-} \
    VPM_VERSION=${VERSION_BEFORE:-} "$BASH" "$1") >/dev/null 2>&1 </dev/null || code=khác-0
  cat "$TMP/calls"
  echo "khối thoát $code"
}
# block_is <mã ca> <mô tả> <tệp khối> <bản mã> <mọi lời gọi>: chạy hết thì đúng các lời gọi đó, đúng thứ tự. Rồi cho
# hỏng lần lượt từng lời gọi, với đúng mã thoát chương trình đó hay dùng: khối phải dừng ngay ở đó và thoát khác 0.
# Riêng `git show … | cmp` lấy mã thoát của `cmp`, nên có ca riêng ở `after_restore`.
block_is() {
  local id=$1 label=$2 file=$3 version=$4 calls=$5 line code codes passed=
  while IFS= read -r line; do
    case ${line#* } in
      'git '*) codes=128 ;;
      # `migrate` tự thoát 1 khi hỏng; Docker, Compose lỗi thì ra mã khác.
      'docker compose run --rm migrate') codes='1 128' ;;
      *) codes=1 ;;
    esac
    [ "$line" != '- git show HEAD:./deploy/compose.yaml' ] || codes=
    for code in $codes; do
      same "$id" "$label: hỏng ở \`${line#* }\`, mã $code, thì dừng ngay" "$passed$code $line"$'\nkhối thoát khác-0' \
        "$(block_calls "$file" "$version" "$line" "$code")"
    done
    passed+="0 $line"$'\n'
  done <<<"$calls"
  same "$id" "$label: đúng mọi lệnh, đúng thứ tự" "${passed}khối thoát 0" "$(block_calls "$file" "$version" '')"
}

# Ba khối chạy `api` sau khi phục hồi. Khối so `compose.yaml` trên đĩa với commit trước mọi lệnh `docker`.
after_restore() { # <mô tả> <tệp khối> <các lời gọi giữa lúc so và lúc đọc compose.yaml> <thẻ ảnh>
  local label=$1 file=$2 between=${3:+$3$'\n'} version calls broken
  local show='git show HEAD:./deploy/compose.yaml' up="$4 docker compose up -d --no-build --wait api"
  local checkout='- git checkout ma-cu'
  local before="$checkout"$'\n'"- $show"$'\n'"$between$4 $show"
  block_is T12-14c "$label, bản có migrate" "$file" co-migrate \
    "$before"$'\n'"$4 docker compose run --rm migrate"$'\n'"$up"
  for version in chua-migrate ten-gan-giong ten-thut-sau; do
    block_is T12-14c "$label, bản $version" "$file" "$version" "$before"$'\n'"$up"
  done
  # `git show` hỏng mà vẫn in đủ nội dung thì `cmp` vẫn đạt: lần đọc sau xét mã thoát nên khối dừng ở đó.
  broken="0 $checkout"$'\n'"128 - $show"$'\n'
  [ -z "$between" ] || broken+=$(sed 's/^/0 /' <<<"$3")$'\n'
  same T12-14c "$label, git show hỏng ở cả hai lần mà vẫn in đủ thì dừng" "${broken}128 $4 $show"$'\nkhối thoát khác-0' \
    "$(block_calls "$file" co-migrate "$show" 128)"
  for version in sua-{tai-cho,da-add,assume-unchanged,skip-worktree} xoa-tai-cho; do
    same T12-14c "$label, compose.yaml $version thì dừng trước docker" \
      "0 $checkout"$'\n'"0 - $show"$'\nkhối thoát khác-0' "$(block_calls "$file" "$version" '')"
  done
  for version in thieu-tep trong-thu-muc-con/con; do
    same T12-14c "$label, $version: commit không có tệp đó thì dừng trước docker" \
      "0 $checkout"$'\n'"128 - $show"$'\nkhối thoát khác-0' "$(block_calls "$file" "$version" '')"
  done
  calls=$(sed 's/^/0 /' <<<"$before")
  for version in tep-rong {thieu,gan-giong,them-chu}-{postgres,api,worker,web}; do
    same T12-14c "$label, compose.yaml $version thì dừng" "$calls"$'\nkhối thoát khác-0' \
      "$(block_calls "$file" "$version" '')"
  done
}
check T12-14c 'điền được khối ở mục Quay lại bản trước' \
  fill_block 'Quay lại bản trước' 3 "$TMP/khoi-quay-lai.sh" OLD=ma-cu OLD_VERSION=the-cu
after_restore 'quay lại bản trước' "$TMP/khoi-quay-lai.sh" '' the-cu
check T12-14c 'điền được khối ở mục Phục hồi vì sự cố' \
  fill_block 'Phục hồi vì sự cố' 3 "$TMP/khoi-su-co.sh" OLD=ma-cu OLD_VERSION=the-cu
after_restore 'phục hồi vì sự cố' "$TMP/khoi-su-co.sh" '' the-cu
check T12-14c 'điền được khối ở mục Dựng lại trên máy mới' \
  fill_block 'Dựng lại trên máy mới' 3 "$TMP/khoi-may-moi.sh" RUN_COMMIT=ma-cu
after_restore 'dựng lại trên máy mới' "$TMP/khoi-may-moi.sh" '- git rev-parse --short HEAD
the-moi docker compose build' the-moi
same_migrate_part() {
  awk '
    /\| cmp / && /&&$/ { compared++; on = 1 }
    /^ *\{ RUN_COMPOSE=/ { n++; on = 1 }
    on { line = $0; sub(/^ */, "", line); part[compared] = part[compared] line "\n" }
    /\| cmp / || /esac; \} &&$/ { on = 0 }
    END { exit !(compared == 3 && n == 3 && !on && part[1] == part[2] && part[2] == part[3]) }' deploy/README.md
}
check T12-14c 'đoạn so compose.yaml và chạy migrate ở ba khối giống hệt nhau' same_migrate_part

# Khối cất rồi trả `compose.yaml` về, chạy với `git` thật. `git add` bản A, trên đĩa là bản B.
KEEP_HOME=$TMP/nha
mkdir "$KEEP_HOME" "$TMP/ghi-cp" "$TMP/ghi-mktemp"
printf '#!/bin/sh\nexit 1\n' >"$TMP/ghi-cp/cp"
# Hỏng mà vẫn tạo và in ra thư mục: khối phải xét mã thoát.
printf '#!/bin/sh\n/usr/bin/mktemp "$@"\nexit 1\n' >"$TMP/ghi-mktemp/mktemp"
chmod 700 "$TMP/ghi-cp/cp" "$TMP/ghi-mktemp/mktemp"
commit_copy() { cat deploy/compose.yaml; }
staged_copy() { sed 's/^  migrate:$/  migrate: # bản A/' deploy/compose.yaml; }
disk_copy() { sed 's/^  migrate:$/  migrate: # bản B/' deploy/compose.yaml; }
make_dirty() { # <tên> <add: đã `git add` A, chua-add: chưa, xoa: đã `git add` A rồi xóa tệp> [cờ...]
  local dir=$TMP/ban/$1 file=$TMP/ban/$1/deploy/compose.yaml flag
  make_version "$1" -e '' || return 1
  [ "$2" = chua-add ] || { staged_copy >"$file" && git -C "$dir" add -A; } || return 1
  for flag in "${@:3}"; do git -C "$dir" update-index "--$flag" deploy/compose.yaml || return 1; done
  if [ "$2" = xoa ]; then rm "$file"; else disk_copy >"$file"; fi
}
# file_state <tên>: cờ, bản trong index, bản trên đĩa.
file_state() { (cd "$TMP/ban/$1" && git ls-files -sv deploy/compose.yaml && cksum <deploy/compose.yaml) 2>&1; }
keep_block() { # <tên> <thư mục đứng đầu PATH> [lời gọi phải hỏng]
  (cd "$TMP/ban/$1" && PATH="$2:$PATH" HOME=$KEEP_HOME CALLS=$TMP/calls FAIL_AT=${3:-} FAIL_CODE=128 \
    "$BASH" "$TMP/khoi-cat.sh") >"$TMP/keep.out" 2>&1 </dev/null
}
# kept <tệp> <lệnh in bản mong đợi>: đúng một thư mục đã cất, bản đó y từng byte.
kept() { "$2" | cmp -s - "$KEEP_HOME"/compose-lech.*/"$1"; }
kept_files() { ls -A "$KEEP_HOME"/compose-lech.* | xargs; }
back_to_commit() { # <tên>: đĩa, index đúng bằng commit, hết cờ
  cmp -s deploy/compose.yaml "$TMP/ban/$1/deploy/compose.yaml" &&
    git -C "$TMP/ban/$1" diff --cached --quiet && [ "$(flagged "$1")" = 'H deploy/compose.yaml' ]
}
check T12-14c 'lấy được khối cất compose.yaml' fill_block 'Quay lại bản trước' 5 "$TMP/khoi-cat.sh"
# `chua-add` là bản duy nhất thấy được việc bỏ cờ: index khác commit thì `git restore --staged` tự xóa cờ.
for state in add 'add assume-unchanged' 'add skip-worktree' \
  'chua-add assume-unchanged' 'chua-add skip-worktree' 'chua-add assume-unchanged skip-worktree' \
  xoa 'xoa assume-unchanged' 'xoa skip-worktree'; do
  read -ra flags <<<"$state"
  name=cat-${state// /-}
  rm -rf "$KEEP_HOME"/compose-lech.*
  check T12-14c "$name: dựng được tệp lệch" make_dirty "$name" "${flags[@]}"
  same T12-14c "$name: khối phục hồi dừng trước docker" \
    $'0 - git checkout ma-cu\n0 - git show HEAD:./deploy/compose.yaml\nkhối thoát khác-0' \
    "$(block_calls "$TMP/khoi-quay-lai.sh" "$name" '')"
  check T12-14c "$name: khối cất chạy xong" keep_block "$name" "$TMP/ghi"
  if [ "${flags[0]}" = chua-add ]; then staged=commit_copy; else staged=staged_copy; fi
  check T12-14c "$name: cất đủ bản trong index" kept index.yaml "$staged"
  if [ "${flags[0]}" != xoa ]; then
    check T12-14c "$name: cất đủ bản trên đĩa" kept dia.yaml disk_copy
    same T12-14c "$name: chỉ cất hai bản đó" 'dia.yaml index.yaml' "$(kept_files)"
  else
    same T12-14c "$name: chỉ cất bản trong index" index.yaml "$(kept_files)"
  fi
  same T12-14c "$name: thư mục cất chỉ chủ mở được" 700 "$(stat -c %a "$KEEP_HOME"/compose-lech.*)"
  check T12-14c "$name: khối nói đã cất ở đâu" grep -qF "$KEEP_HOME/compose-lech." "$TMP/keep.out"
  check T12-14c "$name: khối không in nội dung tệp" lacks 'bản [AB]' "$TMP/keep.out"
  check T12-14c "$name: tệp đúng bằng commit, hết cờ" back_to_commit "$name"
  same T12-14c "$name: chạy lại khối phục hồi thì đi tiếp" '0 - git checkout ma-cu
0 - git show HEAD:./deploy/compose.yaml
0 the-cu git show HEAD:./deploy/compose.yaml
0 the-cu docker compose run --rm migrate
0 the-cu docker compose up -d --no-build --wait api
khối thoát 0' "$(block_calls "$TMP/khoi-quay-lai.sh" "$name" '')"
done

# Cất hỏng ở bất kỳ bước nào thì chưa đụng tới tệp.
keep_fails() { # <mô tả> <thư mục đứng đầu PATH> [lời gọi phải hỏng]
  local before
  before=$(file_state cat-hong)
  check T12-14c "cất hỏng ở $1 thì khối dừng" not keep_block cat-hong "${@:2}"
  same T12-14c "cất hỏng ở $1 thì tệp, index, cờ không đổi" "$before" "$(file_state cat-hong)"
}
check T12-14c 'cat-hong: dựng được tệp lệch' make_dirty cat-hong add assume-unchanged skip-worktree
keep_fails 'tạo thư mục' "$TMP/ghi-mktemp"
keep_fails 'đọc bản trong index' "$TMP/ghi" 'git show :./deploy/compose.yaml'
keep_fails 'chép bản trên đĩa' "$TMP/ghi-cp"

# Lệnh phân biệt "tệp lệch" với "bản đó thiếu dịch vụ": không in gì khi đúng bản, và không bao giờ in nội dung tệp.
differs() { (cd "$TMP/ban/$1" && "$BASH" "$TMP/khoi-so.sh") >"$TMP/differs.out" 2>&1; }
check T12-14c 'lấy được lệnh so compose.yaml' fill_block 'Quay lại bản trước' 4 "$TMP/khoi-so.sh"
check T12-14c 'lệnh so: đúng bản mà thiếu dịch vụ thì đạt' differs thieu-api
check T12-14c 'lệnh so: khi đó không in gì' test ! -s "$TMP/differs.out"
for version in cat-hong xoa-tai-cho; do
  check T12-14c "lệnh so: $version thì báo khác" not differs "$version"
  check T12-14c "lệnh so: $version thì có in ra" test -s "$TMP/differs.out"
  check T12-14c "lệnh so: $version thì không có dòng fatal" lacks '^fatal:' "$TMP/differs.out"
  check T12-14c "lệnh so: $version thì không in nội dung" lacks 'migrate|bản [AB]' "$TMP/differs.out"
done
check T12-14c 'lệnh so: đứng sai thư mục thì báo khác' not differs trong-thu-muc-con/con
check T12-14c 'lệnh so: khi đó có dòng fatal' grep -q '^fatal:' "$TMP/differs.out"

check T12-19b 'điền được khối dừng dịch vụ, sao lưu ở bước 3B' \
  fill_block 'Nâng cấp' 4 "$TMP/khoi-sao-luu.sh" BACKUP_DIR='/sao luu'
# `NEW` có sẵn trong phiên từ bước 2.
NEW=ma-moi block_is T12-19b 'bước 3B dừng dịch vụ, sao lưu' "$TMP/khoi-sao-luu.sh" co-migrate '- git checkout ma-moi
- git rev-parse --short HEAD
the-moi docker compose build
the-moi docker compose stop web worker api
the-moi bash deploy/db-backup.sh /sao\ luu'
check T12-19b 'lấy được khối migrate, api ở bước 3B' fill_block 'Nâng cấp' 5 "$TMP/buoc-5.sh"
VERSION_BEFORE=the-moi block_is T12-19b 'bước 3B chạy migrate rồi api' "$TMP/buoc-5.sh" co-migrate \
  'the-moi docker compose run --rm migrate
the-moi docker compose up -d --no-build --wait api'

# T12-19a: khối chọn đường ở bước 2 lúc nâng cấp, chạy nguyên khối với `git` thật trên một kho dựng tạm.
REPO=$TMP/kho
save_as() { # <tên>: lưu mọi thay đổi thành một commit mang tên đó
  git -C "$REPO" add -A &&
    git -C "$REPO" -c user.name=thu -c user.email=thu@example.com -c commit.gpgsign=false -c core.hooksPath=/dev/null \
      commit -qm "$1" && git -C "$REPO" tag "$1"
}
make_repo() {
  git init -q "$REPO" && mkdir -p "$REPO"/deploy "$REPO"/apps/api/src/{migrations,db,cli} &&
    echo 1 | tee "$REPO"/apps/api/src/{migrations/0000.sql,db/app-grants.ts,cli/migrate.ts} &&
    printf 'packages:\n\n  pg-boss@12.43.0:\n' >"$REPO/pnpm-lock.yaml" && save_as thieu-compose &&
    # Chữ `migrate:` thụt sâu hơn không phải là tên dịch vụ.
    printf 'services:\n  postgres:\n    labels:\n      migrate: x\n  api:\n' >"$REPO/deploy/compose.yaml" &&
    save_as chua-migrate && echo 0 >"$REPO/trang.ts" && save_as van-chua-migrate &&
    printf 'services:\n  postgres:\n  migrate:\n  api:\n' >"$REPO/deploy/compose.yaml" && save_as co-migrate &&
    echo 1 >"$REPO/trang.ts" && save_as doi-giao-dien &&
    echo 2 >"$REPO/apps/api/src/db/app-grants.ts" && save_as doi-quyen &&
    echo 2 >"$REPO/apps/api/src/cli/migrate.ts" && save_as doi-lenh &&
    echo 2 >"$REPO/apps/api/src/migrations/0001.sql" && save_as doi-migration &&
    printf 'packages:\n\n  pg-boss@12.44.0:\n' >"$REPO/pnpm-lock.yaml" && save_as doi-pg-boss
}
next_step() { # <OLD> <NEW>: trọn các dòng khối in ra
  fill_block 'Nâng cấp' 2 "$TMP/buoc-2.sh" "NEW=$2" &&
    (cd "$REPO" && OLD=$1 "$BASH" "$TMP/buoc-2.sh" 2>/dev/null </dev/null)
}
check T12-19a 'dựng được kho thử' logged make_repo
# shellcheck disable=SC2016 # tên mục có dấu `
TO_OLD_MACHINE='Bản đang chạy chưa dùng `vpm_app`: làm mục "Máy đã cài trước khi có `vpm_app`".'
CANNOT_CHECK='Không kiểm được: DỪNG, không nâng cấp.'
same T12-19a 'bản đang chạy chưa có migrate thì chỉ sang mục máy cũ' "$TO_OLD_MACHINE" "$(next_step chua-migrate co-migrate)"
same T12-19a 'bản mới đổi thêm quyền thì vẫn chỉ in một dòng đó' "$TO_OLD_MACHINE" "$(next_step chua-migrate doi-quyen)"
same T12-19a 'cả hai chưa có migrate thì chọn như thường' 'Cấu trúc CSDL không đổi: làm bước 3A.' \
  "$(next_step chua-migrate van-chua-migrate)"
same T12-19a 'cả hai có migrate, không đổi gì thì 3A' 'Cấu trúc CSDL không đổi: làm bước 3A.' \
  "$(next_step co-migrate doi-giao-dien)"
# Mỗi commit chỉ đổi đúng một căn cứ so với commit ngay trước.
for pair in 'quyền|doi-giao-dien|doi-quyen' 'lệnh migrate|doi-quyen|doi-lenh' 'thư mục migration|doi-lenh|doi-migration' \
  'phiên bản pg-boss|doi-migration|doi-pg-boss'; do
  IFS='|' read -r label from to <<<"$pair"
  same T12-19a "cả hai có migrate, chỉ đổi $label thì 3B" 'Cấu trúc CSDL đã đổi: làm bước 3B.' "$(next_step "$from" "$to")"
done
same T12-19a 'bản đang chạy thiếu compose.yaml thì dừng' "$CANNOT_CHECK" "$(next_step thieu-compose co-migrate)"
same T12-19a 'bản mới thiếu compose.yaml thì dừng' "$CANNOT_CHECK" "$(next_step co-migrate thieu-compose)"

# --- T12-19: máy đã cài trước khi có `vpm_app` ------------------------------------------------------
# Các bước lấy đúng nguyên văn từ README, trừ bước 1 (tệp biến môi trường đã đủ) và phần dựng ảnh ở bước 2.

old_machine() {
  sed '/^ *APP_DB_PASSWORD:/d' deploy/compose.yaml >"$TMP/may-cu.yaml" &&
    "${COMPOSE[@]}" stop web worker api &&
    sql_admin 'drop owned by vpm_app' && sql_admin 'drop role vpm_app' &&
    docker compose -p vpm-smoke --project-directory deploy --env-file "$ENV_FILE" -f "$TMP/may-cu.yaml" \
      up -d --no-build --wait postgres
}
check T12-19 'giả được máy cũ' logged old_machine
same T12-19 'container postgres chưa có biến mới, CSDL chưa có vai trò' '0 0' \
  "$("${COMPOSE[@]}" exec -T postgres env | grep -c '^APP_DB_PASSWORD=') $(sql_admin "select count(*) from pg_roles where rolname = 'vpm_app'")"
# shellcheck disable=SC2016 # tên mục có dấu `
OLD_MACHINE='Máy đã cài trước khi có `vpm_app`'
check T12-19 'tìm được khối của bước 3' eval 'readme_section_block "$OLD_MACHINE" 1 >"$TMP/buoc-3.sh"'
check T12-19 'tìm được khối của bước 4' eval 'readme_section_block "$OLD_MACHINE" 2 >"$TMP/buoc-4.sh"'
check T12-19 'tìm được khối kiểm đăng nhập của bước 4' eval 'readme_section_block "$OLD_MACHINE" 3 >"$TMP/dang-nhap.sh"'
check T12-19 'bước 2: sao lưu được' logged backup "$TMP/bk-may-cu"
check T12-19 'bước 3: dựng lại được postgres' logged run_block "$TMP/buoc-3.sh"
check T12-19 'bước 4: tạo được vai trò' exits 0 'CREATE ROLE' run_block "$TMP/buoc-4.sh"
check T12-19 'lần tạo được đó không in bí mật' no_secret "$TMP/exits.log"
# Hai luồng ra riêng: màn hình phải đúng một chữ `vpm_app`, còn dò bí mật thì ở cả hai.
role_login() { run_block "$TMP/dang-nhap.sh" >"$TMP/login.out" 2>"$TMP/login.err"; }
check T12-19 'bước 4: đúng mật khẩu thì khối kiểm đăng nhập chạy xong' role_login
cat "$TMP/login.out" "$TMP/login.err" >"$TMP/login.all"
check T12-19 'lần đăng nhập đúng đó không in bí mật' no_secret "$TMP/login.all"
check T12-19 'bước 4: đúng mật khẩu thì in đúng vpm_app' is_text vpm_app "$TMP/login.out"
OTHER_PASSWORD=$(openssl rand -hex 24)
keep_secret "$OTHER_PASSWORD"
# Câu lệnh đi qua đầu vào chuẩn, câu hỏng không vào nhật ký: mật khẩu không nằm trên dòng lệnh.
other_password() {
  "${COMPOSE[@]}" exec -T -e "$UNLOGGED" postgres psql -U postgres -d postgres -v ON_ERROR_STOP=1 -q \
    <<<"alter role vpm_app password '$OTHER_PASSWORD'"
}
check T12-19 'giả vai trò có sẵn với mật khẩu khác' logged other_password
check T12-19 'chạy lại bước 4 thì báo đã có' exits 3 'role "vpm_app" already exists' run_block "$TMP/buoc-4.sh"
check T12-19 'câu báo đó không có bí mật' no_secret "$TMP/exits.log"
check T12-19 'mật khẩu khác thì khối kiểm đăng nhập hỏng' \
  exits 2 'password authentication failed for user "vpm_app"' run_block "$TMP/dang-nhap.sh"
check T12-19 'câu báo sai mật khẩu không có bí mật' no_secret "$TMP/exits.log"
check T12-19 'tạo lại vai trò với đúng mật khẩu' logged eval 'sql_admin "drop role vpm_app" && run_block "$TMP/buoc-4.sh"'
check T12-19 'giả vai trò có sẵn mà bị cấm đăng nhập' logged sql_admin 'alter role vpm_app nologin'
check T12-19 'bị cấm đăng nhập thì khối kiểm đăng nhập hỏng' \
  exits 2 'role "vpm_app" is not permitted to log in' run_block "$TMP/dang-nhap.sh"
check T12-19 'câu báo bị cấm đăng nhập không có bí mật' no_secret "$TMP/exits.log"
check T12-19 'cho vai trò đăng nhập lại' logged sql_admin 'alter role vpm_app login'
check T12-19 'đọc được nhật ký postgres' read_logs "$TMP/postgres.log" postgres
check T12-19 'nhật ký postgres có lần tạo hỏng đó' grep -qF 'role "vpm_app" already exists' "$TMP/postgres.log"
check T12-19 'nhật ký postgres không có mật khẩu' no_secret "$TMP/postgres.log"
check T12-19 'bước 5: chạy được migrate rồi api' exits 0 'Database ready' run_block "$TMP/buoc-5.sh"
check T12-19 'bước 5 không in bí mật' no_secret "$TMP/exits.log"
same T12-19 'xong bước 5 thì api đang chạy và khỏe' 'running healthy' "$(state_of api)"
check T12-19 'vpm_app đăng nhập được bằng mật khẩu mới' prints vpm_app app_login 'select current_user'
# shellcheck disable=SC2016
check T12-19 'tìm được lệnh doctor trong README' \
  eval 'readme_section_block "Mã lỗi của lệnh \`migrate\`" 2 >"$TMP/doctor.sh"'
check T12-19 'lệnh doctor trong README chạy được, không thấy lệch' logged run_block "$TMP/doctor.sh"
check T12-19 'lệnh doctor không in bí mật' no_secret "$TMP/cmd.log"
# Ca trên hỏng thì vẫn trả lại vai trò và quyền, để các ca sau không phải chờ hết giờ vì lỗi này.
if ! quiet app_login 'select from drizzle.__drizzle_migrations'; then
  quiet "${COMPOSE[@]}" up -d --no-build --wait postgres
  quiet sql_admin 'drop owned by vpm_app; drop role vpm_app'
  quiet run_block "$TMP/buoc-4.sh"
  quiet "${COMPOSE[@]}" run --rm migrate </dev/null
fi

# --- T12-13: CSDL trống, chưa chạy `migrate` --------------------------------------------------------
# Bốn dịch vụ của cùng bản cài, trỏ sang một CSDL trống riêng.

EMPTY_DB=vpm_trong_$(openssl rand -hex 6)
sed -E "/^(APP_)?DATABASE_URL=/s|/vpm\$|/$EMPTY_DB|" "$ENV_FILE" | private_file "$TMP/trong.env"
EMPTY=(docker compose -p vpm-smoke --env-file "$TMP/trong.env" -f deploy/compose.yaml)
pending_logged() {
  "${EMPTY[@]}" logs --no-color api >"$TMP/pending.log" 2>&1 && grep -qF MIGRATIONS_PENDING "$TMP/pending.log"
}
migrate_empty() { "${EMPTY[@]}" run --rm migrate </dev/null; }
check T12-13 'tạo được CSDL trống' logged sql_as postgres postgres "create database $EMPTY_DB owner vpm"
EMPTY_MADE=$LAST_OK
# Tạo hỏng thì tên đó không phải của lần chạy này: không chạy gì trên đó, cũng không xóa.
if [ "$EMPTY_MADE" = 1 ]; then
  check T12-13 'chưa chạy migrate thì api không khỏe' \
    not quiet "${EMPTY[@]}" up -d --no-build --no-deps --wait --wait-timeout 10 api
  check T12-13 'nhật ký api có MIGRATIONS_PENDING' wait_until 30 pending_logged
  same T12-13 'api không tạo gì trong CSDL trống' 0 \
    "$(sql_as postgres "$EMPTY_DB" "select count(*) from pg_namespace where nspname in ('drizzle', 'pgboss')")"
  same T12-13 'migrate chạy với hệ thống tệp chỉ đọc' true \
    "$("${EMPTY[@]}" --profile migrate config --format json | jq -r .services.migrate.read_only)"
  check T12-13 'chạy được migrate' exits 0 'Database ready' migrate_empty
  check T12-13 'lần chạy migrate đó không in bí mật' no_secret "$TMP/exits.log"
  UP_FROM=$(now)
  check T12-13 'chạy migrate rồi thì up được' logged "${EMPTY[@]}" up -d --no-build --wait --wait-timeout 180
  same T12-13 'cả bốn dịch vụ đang chạy' 'api postgres web worker' \
    "$("${EMPTY[@]}" ps --services --status running | LC_ALL=C sort | xargs)"
  check T12-13 'API khỏe' wait_until 30 site_up "$BASE_URL/api/v1/health"
  check T12-13 'tiến trình nền khởi động xong' wait_until 60 worker_started "$UP_FROM"
  check T12-13 'đọc được nhật ký bốn dịch vụ sau khi chạy migrate' read_logs "$TMP/all.log"
  check T12-13 'nhật ký đó không có giá trị bí mật' no_secret "$TMP/all.log"
fi

# --- T06-07: dựng lại toàn bộ, giữ volume -----------------------------------------------------------

# `xmin` đổi khi dòng bị ghi lại. CSDL tạo mới có thể trùng cả `xmin`, nên kèm mã riêng của cụm.
MIGRATIONS="select count(*) || ' ' || md5((select system_identifier from pg_control_system()) || string_agg(id || hash || created_at || xmin::text, ',' order by id)) from drizzle.__drizzle_migrations"
MARK=$RANDOM$RANDOM
# count_containers <tệp>: ghi ID mọi container ra tệp, in số lượng. Docker lỗi thì không in gì.
count_containers() {
  docker ps -aq --no-trunc --filter label=com.docker.compose.project=vpm-smoke >"$1" && wc -l <"$1"
}

check T06-07 'ghi được dữ liệu mồi' \
  sql "create schema smoke; create table smoke.mark as select '$MARK' as value"
BEFORE=$(sql_admin "$MIGRATIONS")
same T06-07 'mọi migration đã chạy đúng một lần' \
  "$(grep -c '"idx"' apps/api/src/migrations/meta/_journal.json)" "${BEFORE%% *}"
same T06-07 'trước khi dựng lại có đủ bốn container' 4 "$(count_containers "$TMP/ids.before")"
check T06-07 'lệnh xóa container chạy xong' logged "${COMPOSE[@]}" down
same T06-07 'không còn container nào' 0 "$(count_containers "$TMP/ids.down")"
UP_FROM=$(now)
check T06-07 'dựng lại được sau khi xóa mọi container' logged "${UP[@]}"
same T06-07 'cả bốn container đều mới' '4 0' \
  "$(count_containers "$TMP/ids.after") $(grep -cxFf "$TMP/ids.before" "$TMP/ids.after")"
check T06-07 'web nhận kết nối trở lại' wait_until 30 site_up "$BASE_URL/"
check T06-07 'tiến trình nền chạy lại được' wait_until 60 worker_started "$UP_FROM"
same T06-07 'dữ liệu còn sau khi dựng lại' "$MARK" "$(sql 'select value from smoke.mark' 2>/dev/null)"
same T06-07 'không chạy lại migration' "$BEFORE" "$(sql_admin "$MIGRATIONS")"
same T06-07 'API khỏe sau khi dựng lại' 200 "$(fetch health "$BASE_URL/api/v1/health")"
if [ "$EMPTY_MADE" = 1 ]; then
  check T12-13 'dọn CSDL trống' logged sql_as postgres postgres "drop database $EMPTY_DB"
fi

# --- T09: sao lưu, phục hồi CSDL --------------------------------------------------------------------
# Giữ nguyên lề bên trong nhánh else để tránh dịch cả nghìn dòng và giữ mốc kết thúc heredoc ở cột 0.
if [ "${SMOKE_SKIP_RESTORE:-false}" = true ]; then
  echo 'Bỏ khối T09 (sao lưu, phục hồi CSDL) vì SMOKE_SKIP_RESTORE=true (PR không đụng phần liên quan).'
else

# Mỗi phần của một ca có mã con riêng.
restore() { "${DB_ENV[@]}" bash deploy/db-restore.sh "$1"; }
INTACT='CSDL đang dùng vẫn nguyên'
RESTORED_MESSAGE='Đã phục hồi. Mọi phiên đăng nhập đã bị thu hồi.'
COMPARED='Đã so xong tài khoản với CSDL cũ.'
UNKNOWN='KHÔNG RÕ đã thay CSDL chưa'
UNREADABLE='tệp sao lưu không đọc được. Chưa làm gì.'
MUST_STOP='phải dừng web, api, worker trước'
NO_ADMIN='không còn quản trị nào đăng nhập được, tạo quản trị phục hồi trước khi mở web'
NOT_COMPARED='KHÔNG so được tài khoản với CSDL cũ'
MORE_MIGRATIONS='có thể cấp lại quyền đã thu'
BK=$TMP/bk
mkdir -m 700 "$BK" "$BK"/{chinh,cu,trong,hong,cat,trung-ten,khong-ro,khoa-tam,dia,dia-xoa,dia-mat,dia-ls,in-hong,trigger-user,trigger-session} \
  "$TMP"/{ban-khac,env-khac,chu-khac,gia,gia-git,gio-gia,hong-awk,hong-sync,hong-rm,hong-ls,mat-dia,hong-mktemp,awk-cut,awk-mid,awk-dup-het}

# Tên và chủ của mọi CSDL, hai CSDL thường trực thì kèm giới hạn kết nối; mã lần chạy trong tên được bỏ đi.
databases() {
  sql_as postgres postgres "select string_agg(regexp_replace(datname, '_[0-9]{8}_[0-9]{6}_[0-9a-f]{8}\$', '') || case when datname in ('postgres', 'vpm') then ':' || datconnlimit else '' end || ':' || pg_get_userbyid(datdba), ' ' order by datname) from pg_database where not datistemplate"
}
# Dữ liệu mồi, bảng `smoke.them` có vắng mặt không, rồi tới các CSDL.
db_state() {
  echo "$(sql_admin 'select value from smoke.mark') $(sql_admin "select to_regclass('smoke.them') is null") $(databases)"
}
change_data() { sql "update smoke.mark set value = 'da-doi'; create table if not exists smoke.them (id int)"; }
CHANGED='da-doi f postgres:-1:postgres vpm:-1:vpm'
RESTORED="$MARK t postgres:-1:postgres vpm:-1:vpm vpm_truoc:postgres"

# snapshot <tệp>: OID, tên, giới hạn kết nối, chủ của từng CSDL; số bảng; băm dữ liệu mồi, tài khoản, phiên
# và phạm vi ở `vpm`; băm từng tệp đưa cho hai script. Bất kỳ lệnh nào hỏng thì trả lỗi.
snapshot() {
  "${COMPOSE[@]}" exec -T -e "$UNLOGGED" postgres \
    psql -U postgres -d vpm -v ON_ERROR_STOP=1 -Atq >"$1" 2>>"$TMP/sql.err" <<'SQL' &&
select oid, datname, datconnlimit, datdba from pg_database order by datname;
select 'tables', count(*) from pg_class c join pg_namespace n on n.oid = c.relnamespace
  where c.relkind = 'r' and n.nspname !~ '^pg_' and n.nspname not in ('information_schema', 'pgboss');
select format('select %L, count(*), md5(string_agg(t::text, '''' order by t::text)) from %s t', name, name)
  from unnest(array['smoke.mark', 'smoke.them', '"user"', 'user_role', 'role', 'role_permission',
    'user_station', 'station', 'user_branch', 'team', 'user_session', 'audit_log',
    'drizzle.__drizzle_migrations']) name
  where to_regclass(name) is not null \gexec
SQL
    find "$BK" "$TMP/chu-khac" -type f ! -name 'loi-*' -print0 >"$TMP/files" &&
    sort -z "$TMP/files" | xargs -0 sha256sum >>"$1"
}
# only_files <mã ca> <mô tả> <thư mục> <tên mọi tệp phải có>
only_files() {
  local names
  names=$(ls -A "$3")
  check "$1" "liệt kê được thư mục: $2" test $? -eq 0
  same "$1" "$2" "$4" "$names"
}
# unchanged <mã ca> <mô tả> <mã thoát> <câu phải in> <lệnh...>: như `exits`, và trước sau y nguyên.
unchanged() {
  local id=$1 label=$2
  shift 2
  check "$id" "chụp được trạng thái trước: $label" snapshot "$TMP/before"
  check "$id" "$label" exits "$@"
  check "$id" "chụp được trạng thái sau: $label" snapshot "$TMP/after"
  same_hidden "$id" "không đổi gì: $label" "$TMP/before" "$TMP/after"
}
drop_kept() { # cả CSDL tạm còn sót, để ca hỏng không lây sang ca sau
  local names name
  names=$(sql_as postgres postgres "select datname from pg_database where datname ~ '^vpm_(truoc|phuc_hoi)_'") || return 1
  for name in $names; do
    "${COMPOSE[@]}" exec -T postgres dropdb -U postgres "$name" || return 1
  done
}
# next_round <mã ca>: dọn CSDL cũ, đổi dữ liệu để lần phục hồi sau có thứ để đưa về.
next_round() {
  check "$1" 'dọn CSDL cũ' logged drop_kept
  check "$1" 'đổi được dữ liệu cho ca sau' logged change_data
}
empty_database() {
  sql_as postgres postgres 'drop database vpm' && sql_as postgres postgres 'create database vpm owner vpm'
}
# run_printed <số lệnh>: chạy đúng nguyên văn các lệnh chạy tay mà script vừa in ra.
run_printed() {
  sed -n 's/^  \(docker compose \)/\1/p' "$TMP/exits.log" | head -n "$1" >"$TMP/in-ra.sh"
  [ "$(wc -l <"$TMP/in-ra.sh")" -eq "$1" ] && "${DB_ENV[@]}" bash -e "$TMP/in-ra.sh" </dev/null
}
# printed_verdict <DA_PHUC_HOI|CHUA_PHUC_HOI>: sau mã 4, chạy hai lệnh đầu script in ra rồi so đúng từ.
printed_verdict() {
  local got
  got=$(run_printed 2 2>>"$TMP/sql.err") || return 1
  [ "$got" = "$1" ]
}
# late_sql <số giây> <câu lệnh>: đưa vào container một tiến trình, sau từng ấy giây mới nối và chạy câu lệnh.
late_sql() {
  "${COMPOSE[@]}" exec -d postgres sh -c 'sleep "$0" && psql -U postgres -d vpm -c "$1"' "$1" "$2"
}
# readme_block <chuỗi có trong khối>: trích đúng nguyên văn khối bash đầu tiên của README chứa chuỗi đó.
readme_block() {
  awk -v text="$1" '
    /^```bash$/ { on = 1; block = ""; next }
    /^```$/ { if (on && index(block, text)) { printf "%s", block; found = 1; exit } on = 0; next }
    on { block = block $0 "\n" }
    END { exit !found }' deploy/README.md
}

# `docker` giả: biến FAKE chọn chỗ hỏng, mọi lệnh khác chuyển cho docker thật.
REAL_DOCKER=$(command -v docker)
REAL_AWK=$(command -v awk)
export REAL_DOCKER REAL_AWK
cat >"$TMP/gia/docker" <<'FAKE_DOCKER'
#!/usr/bin/env bash
state=$(dirname "$0")/$FAKE
[ ! -e "$state.down" ] || exit 1
psql_as() { "$REAL_DOCKER" compose exec -T postgres psql -U "$1" -d "$2" -v ON_ERROR_STOP=1 -Atqc "$3" </dev/null; }
# hold_db <CSDL> [vai trò] [đuôi tệp dấu]: mở sẵn một kết nối của vai trò đó (mặc định `vpm`), chờ tới khi thấy nó.
hold_db() {
  local db=$1 role=${2:-vpm} mark=${3:-held} i
  "$REAL_DOCKER" compose exec -d postgres psql -U "$role" -d "$db" -c 'select pg_sleep(120)'
  for i in {1..20}; do
    [ "$(psql_as postgres postgres "select count(*) from pg_stat_activity where datname = '$db' and usename = '$role'")" = 1 ] &&
      touch "$state.$mark" && return
    sleep 0.5
  done
}
case "$FAKE:$*" in
  restarting:'inspect '*) for _ in "${@:4}"; do echo restarting; done; exit ;;
  inspect-fails:'inspect '*) for _ in "${@:4}"; do echo exited; done; exit 1 ;;
  inspect-short:'inspect '*) echo exited && exit ;;
  ps-fails:'compose ps '*) exit 1 ;;
  ps-drop-running:'compose ps -aq --no-trunc '*)
    "$REAL_DOCKER" compose ps -aq --no-trunc api worker
    exit ;;
  ps-empty:'compose ps -aq --no-trunc '*) exit 0 ;;
  ps-short-id:'compose ps -aq --no-trunc '*)
    "$REAL_DOCKER" "$@" | sed '1s/\(.\{12\}\).*/\1/' && exit ;;
  no-container:'compose ps '*) exit ;;
  # Có người mở dịch vụ trong lúc phục hồi: lần hỏi thứ hai mới thấy.
  started-late:'inspect '*)
    if [ -e "$state.asked" ]; then
      for _ in "${@:4}"; do echo running; done
      exit
    else
      touch "$state.asked"
    fi ;;
  short-dump:*' pg_dump '*) "$REAL_DOCKER" "$@" | head -c -200 && exit ;;
  restart-fails:'compose stop postgres') exit 1 ;;
  limit-fails:*"select datconnlimit from pg_database where datname = 'vpm'"*) exit 1 ;;
  owner-fails:*"pg_get_userbyid(datdba) from pg_database where datname = 'vpm'"*) exit 1 ;;
  leftovers-cut-no-het:*"select 'DS'"*) echo vpm && exit ;;
  leftovers-no-het:*"select 'DS'"*) "$REAL_DOCKER" "$@" | sed 's/|HET$//' && exit ;;
  leftovers-cut-het:*"select 'DS'"*) "$REAL_DOCKER" "$@" | sed 's/|HET$/ vpm|HET/' && exit ;;

  # Đọc CSDL cũ: in ra kết quả rồi báo lỗi; mất dấu kết thúc; bị cắt giữa một tài khoản; thiếu một phần;
  # một phần bị lặp; mất trọn một tài khoản; sai tổng; id không phải số; bị cắt ngay sau một tài khoản đủ năm phần.
  shape-fails:*' -d vpm '*to_regclass*) echo 'false 0|HET' && exit 1 ;;
  shape-cut:*' -d vpm '*to_regclass*) echo 'false 0' && exit ;;
  list-fails:*' -d vpm '*'with recursive'*) "$REAL_DOCKER" "$@"; exit 1 ;;
  list-cut:*' -d vpm '*'with recursive'* | list-cut-new:*' -d vpm_phuc_hoi_'*'with recursive'*)
    "$REAL_DOCKER" "$@" | sed -n 1,3p && exit ;;
  list-missing:*' -d vpm '*'with recursive'*) "$REAL_DOCKER" "$@" | sed 2d && exit ;;
  list-twice:*' -d vpm '*'with recursive'*) "$REAL_DOCKER" "$@" | sed '2p;3d' && exit ;;
  list-lost:*' -d vpm '*'with recursive'*) "$REAL_DOCKER" "$@" | sed 1,5d && exit ;;
  list-total:*' -d vpm '*'with recursive'*) "$REAL_DOCKER" "$@" | sed 's/^HET|/HET|1/' && exit ;;
  list-id:*' -d vpm '*'with recursive'*) "$REAL_DOCKER" "$@" | sed '1,5s/^/x/' && exit ;;
  list-noend:*' -d vpm '*'with recursive'*) "$REAL_DOCKER" "$@" | sed -n 1,5p && exit ;;

  # OID bị cắt dấu kết thúc (và cắt chữ số cuối ở NAP) mà vẫn thoát 0.
  cut-temp-oid:*"where datname = 'vpm_phuc_hoi_"*)
    "$REAL_DOCKER" "$@" | sed 's/[0-9]|HET$//' && exit ;;
  lost-cut-oid:*'alter database vpm rename to '*) "$REAL_DOCKER" "$@"; exit 1 ;;
  lost-cut-oid:*"then 'DA_PHUC_HOI' else 'CHUA_PHUC_HOI'"*) "$REAL_DOCKER" "$@" | sed 's/|HET$//' && exit ;;

  lock-fails:*newly_locked*) exit 1 ;;
  # Chặn kết nối tới `vpm` xong rồi mất liên lạc với máy chủ.
  dead-after-limit:*'alter database vpm '*'connection limit 0'*) "$REAL_DOCKER" "$@"; touch "$state.down"; exit 1 ;;
  # Mất liên lạc khi gửi lệnh, vài giây sau lệnh mới chạy: ở NAP (tạo CSDL), SO (chặn), DOI (đổi tên).
  late-create:*'create database vpm_phuc_hoi_'*)
    "$REAL_DOCKER" compose exec -d postgres sh -c 'sleep 4 && psql -U postgres -c "$0"' "${!#}" &&
      touch "$state.sent"
    exit 1 ;;
  late-limit:*'alter database vpm '*'connection limit 0'*)
    "$REAL_DOCKER" compose exec -d postgres sh -c 'sleep 4 && psql -U postgres -c "$0"' "${!#}" &&
      touch "$state.sent"
    exit 1 ;;
  late-rename:*'alter database vpm rename to '*)
    "$REAL_DOCKER" compose exec -d postgres sh -c 'sleep 4 && psql -U postgres -c "$0"' "${!#}" &&
      touch "$state.sent"
    exit 1 ;;
  late-rename:*'alter database vpm owner to vpm; alter database vpm connection limit '*)
    sleep 6 ;;
  # Có kết nối mở từ trước lúc chặn. `held*-alive`: lệnh ngắt báo xong mà kết nối đó vẫn còn. `held` thì có cả
  # kết nối của `vpm_app`, và ngay trước lúc đổi tên `vpm_app` thử nối lần nữa. `vpm_app` cũng thử nối CSDL tạm lúc
  # vừa tạo, và lúc nạp xong mà chưa chặn.
  held:*'revoke connect on database vpm_phuc_hoi_'*)
    [[ $* =~ vpm_phuc_hoi_[0-9a-f_]+ ]]
    psql_as vpm_app "${BASH_REMATCH[0]}" 'select 1' >"$state.temp-new" 2>&1 ;;
  held:*'alter database vpm_phuc_hoi_'*'connection limit 0'*)
    [[ $* =~ vpm_phuc_hoi_[0-9a-f_]+ ]]
    psql_as postgres "${BASH_REMATCH[0]}" 'select count(*) from smoke.mark' >"$state.temp-rows"
    psql_as vpm_app "${BASH_REMATCH[0]}" 'select 1' >"$state.temp-loaded" 2>&1 ;;
  held:*'alter database vpm '*'connection limit 0'*)
    hold_db vpm
    hold_db vpm vpm_app app-held ;;
  held:*' reset all'*)
    psql_as postgres postgres "select count(*) from pg_stat_activity where usename = 'vpm_app'" >"$state.app-left"
    psql_as vpm_app vpm 'select 1' >"$state.app-again" 2>&1 ;;
  held-alive:*'alter database vpm '*'connection limit 0'*) hold_db vpm ;;
  held-alive:*pg_terminate_backend*"datname = 'vpm'"*) exit 0 ;;
  held-temp:*'alter database vpm_phuc_hoi_'*'connection limit 0'* | held-temp-alive:*'alter database vpm_phuc_hoi_'*'connection limit 0'*)
    [[ $* =~ vpm_phuc_hoi_[0-9a-f_]+ ]] && hold_db "${BASH_REMATCH[0]}" ;;
  held-temp-alive:*pg_terminate_backend*"datname = 'vpm_phuc_hoi_"*) exit 0 ;;
  # Vai trò `vpm` ghi vào CSDL cũ ngay khi script bắt đầu đọc, và lần nữa sau khi đã đọc xong.
  write-late:*' -d vpm '*to_regclass* | write-late:*' reset all'*)
    psql_as vpm vpm "update smoke.mark set value = 'ghi-xen'" >>"$state.out" 2>&1 ;;
  # Vai trò `vpm` thử mở lại kết nối, ghi xen rồi đóng lại trong lúc so.
  vpm-reopen:*' reset all'*)
    psql_as vpm postgres 'alter database vpm connection limit -1' >>"$state.out" 2>&1
    psql_as vpm vpm "update smoke.mark set value = 'ghi-xen'" >>"$state.out" 2>&1
    psql_as vpm postgres 'alter database vpm connection limit 0' >>"$state.out" 2>&1 ;;
  # Trước câu thu hồi phiên, vai trò `vpm` thử sửa CSDL tạm và tự mở giới hạn; sau đó gắn trigger ghi
  # `current_user` của các câu ghi ở pha SO.
  vpm-tamper-temp:*'update user_session'*)
    if [[ $* =~ vpm_phuc_hoi_[0-9a-f_]+ ]]; then
      temp_db=${BASH_REMATCH[0]}
      psql_as vpm "$temp_db" 'update "user" set locked = false' >>"$state.direct" 2>&1
      # Cho riêng quyền nối, để thấy giới hạn 0 cũng tự chặn được.
      psql_as postgres postgres "grant connect on database $temp_db to vpm" >>"$state.setup" 2>&1
      psql_as vpm "$temp_db" 'update "user" set locked = false' >>"$state.limit" 2>&1
      psql_as vpm postgres "alter database $temp_db connection limit -1" >>"$state.owner" 2>&1
      psql_as vpm "$temp_db" 'update "user" set locked = false' >>"$state.after" 2>&1
      psql_as postgres "$temp_db" '
        create table smoke.t9_role_log (tbl text, role_name text);
        grant insert on smoke.t9_role_log to vpm;
        create function smoke.t9_log_role() returns trigger language plpgsql as $$
          begin
            insert into smoke.t9_role_log values (tg_table_name, current_user);
            return new;
          end
        $$;
        create trigger t9_log_role_sess before update on user_session
          for each row execute function smoke.t9_log_role();
        create trigger t9_log_role_user before update on "user"
          for each row execute function smoke.t9_log_role()' >>"$state.setup" 2>&1
    fi ;;
  roles-cut-cu:*' -d vpm_truoc_'*'union all'*) "$REAL_DOCKER" "$@" | sed '$d' && exit ;;
  roles-cut-moi:*' -d vpm '*'union all'*) "$REAL_DOCKER" "$@" | sed '$d' && exit ;;
  roles-cut-both:*'union all'*) "$REAL_DOCKER" "$@" | sed '$d' && exit ;;
  roles-mid-cu:*' -d vpm_truoc_'*'union all'*) "$REAL_DOCKER" "$@" | sed '2d' && exit ;;
  roles-mid-both:*'union all'*) "$REAL_DOCKER" "$@" | sed '2d' && exit ;;

  # Trùng tên CSDL cũ; `name-taken-down` thì sau đó mất luôn kết nối.
  name-taken:*'alter database vpm rename to '* | name-taken-down:*'alter database vpm rename to '*)
    [[ $* =~ vpm_truoc_[0-9a-f_]+ ]] && psql_as postgres postgres "create database ${BASH_REMATCH[0]}"
    [ "$FAKE" = name-taken ] || { "$REAL_DOCKER" "$@"; touch "$state.down"; exit 1; } ;;
  reopened:*'alter database vpm rename to '*) psql_as postgres postgres 'alter database vpm connection limit -1' ;;
  reowned:*'alter database vpm rename to '*) psql_as postgres postgres 'alter database vpm owner to vpm' ;;
  temp-reopened:*'alter database vpm rename to '*)
    [[ $* =~ vpm_phuc_hoi_[0-9a-f_]+ ]] &&
      psql_as postgres postgres "alter database ${BASH_REMATCH[0]} connection limit -1" ;;
  temp-reowned:*'alter database vpm rename to '*)
    [[ $* =~ vpm_phuc_hoi_[0-9a-f_]+ ]] &&
      psql_as postgres postgres "alter database ${BASH_REMATCH[0]} owner to vpm" ;;
  # CSDL mang tên CSDL tạm không còn là CSDL vừa nạp (giữ đúng chủ và giới hạn để chỉ OID bắt).
  swapped:*'alter database vpm rename to '*)
    [[ $* =~ vpm_phuc_hoi_[0-9a-f_]+ ]] && psql_as postgres postgres "drop database ${BASH_REMATCH[0]}" &&
      psql_as postgres postgres "create database ${BASH_REMATCH[0]} owner postgres connection limit 0" ;;
  # Máy chủ đã đổi tên xong mà lệnh báo hỏng; `lost-all` thì sau đó mất luôn kết nối.
  lost-reply:*'alter database vpm rename to '*) "$REAL_DOCKER" "$@"; exit 1 ;;
  lost-all:*'alter database vpm rename to '*) "$REAL_DOCKER" "$@"; touch "$state.down"; exit 1 ;;
  # Mất kết nối trước khi lệnh đổi tên tới máy chủ.
  down:*'alter database vpm rename to '*) touch "$state.down"; exit 1 ;;
esac
exec "$REAL_DOCKER" "$@"
FAKE_DOCKER
# Đồng hồ giả, để tên trùng với tên đã có.
printf '#!/bin/sh\necho 20260101-000000\n' >"$TMP/gio-gia/date"
printf '#!/bin/sh\nexit 2\n' >"$TMP/hong-awk/awk"
# shellcheck disable=SC2016 # để nguyên cho script giả
printf '#!/bin/sh\n[ "$1" != checkout ] || exit 0\nexec "$REAL_GIT" "$@"\n' >"$TMP/gia-git/git"
# shellcheck disable=SC2016 # để nguyên cho script giả
printf '#!/bin/sh\n[ ! -d "$1" ] && exec /usr/bin/sync "$1"\nexit 1\n' >"$TMP/hong-sync/sync"
cp "$TMP/hong-sync/sync" "$TMP/hong-rm/sync"
# shellcheck disable=SC2016 # để nguyên cho script giả
printf '#!/bin/sh\ncase "$*" in *vpm-*.dump) exit 1 ;; esac\nexec /bin/rm "$@"\n' >"$TMP/hong-rm/rm"
cp "$TMP/hong-sync/sync" "$TMP/hong-ls/sync"
printf '#!/bin/sh\nexit 1\n' >"$TMP/hong-ls/ls"
# Thư mục sao lưu biến mất ngay sau lúc đặt tên.
# shellcheck disable=SC2016 # để nguyên cho script giả
printf '#!/bin/sh\n[ ! -d "$1" ] && exec /usr/bin/sync "$1"\nmv "$1" "$1.mat"\nexit 1\n' >"$TMP/mat-dia/sync"
printf '#!/bin/sh\nexit 1\n' >"$TMP/hong-mktemp/mktemp"
# Chỉ cắt đầu ra của `compare`, giữ nguyên `list_ok` và `changed_ok`.
cat >"$TMP/awk-cut/awk" <<'FAKE_AWK'
#!/usr/bin/env bash
case "$*" in
  *'function report'*) "$REAL_AWK" "$@" | sed '$d' ;;
  *) exec "$REAL_AWK" "$@" ;;
esac
FAKE_AWK
cat >"$TMP/awk-mid/awk" <<'FAKE_AWK'
#!/usr/bin/env bash
case "$*" in
  *'function report'*) "$REAL_AWK" "$@" | sed '2d' ;;
  *) exec "$REAL_AWK" "$@" ;;
esac
FAKE_AWK
cat >"$TMP/awk-dup-het/awk" <<'FAKE_AWK'
#!/usr/bin/env bash
case "$*" in
  *'function report'*) "$REAL_AWK" "$@" | sed '$p' ;;
  *) exec "$REAL_AWK" "$@" ;;
esac
FAKE_AWK
chmod 700 "$TMP"/{gia/docker,gia-git/git,gio-gia/date,hong-awk/awk,hong-sync/sync,hong-rm/sync,hong-rm/rm,hong-ls/sync,hong-ls/ls} \
  "$TMP"/{mat-dia/sync,hong-mktemp/mktemp,awk-cut/awk,awk-mid/awk,awk-dup-het/awk}
with_fake() { # <chỗ hỏng> <lệnh...>
  local FAKE=$1
  shift
  export FAKE
  rm -f "$TMP/gia/$FAKE".*
  PATH="$TMP/gia:$PATH" "$@"
}
with_tool() { # <thư mục chứa chương trình giả> <lệnh...>
  local dir=$TMP/$1
  shift
  PATH="$dir:$PATH" "$@"
}

# Tài khoản quản trị duy nhất chưa khóa, đang đăng nhập lúc sao lưu. API vừa dựng lại ở T06-07 nên giới
# hạn đăng nhập đếm lại từ đầu.
create_admin() { # <tên đăng nhập>: mật khẩu tạm nằm ở tệp <tên đăng nhập>.password
  "${COMPOSE[@]}" exec -T api node apps/api/dist/cli/create-admin.js \
    --username "$1" --full-name 'Kiem phuc hoi' >"$TMP/admin.log" 2>&1
  local code=$? password
  password=$(sed -n 's/^Temporary password (shown once): //p' "$TMP/admin.log")
  [ -z "$password" ] || keep_secret "$password"
  printf '%s' "$password" | private_file "$TMP/$1.password"
  [ "$code" -eq 0 ] && [ -n "$password" ]
}
# login <tên đăng nhập>: in mã HTTP. Cookie, phản hồi nằm ở tệp mang tên đăng nhập.
login() {
  jq -n --arg username "$1" --rawfile password "$TMP/$1.password" \
    '{username: $username, password: $password}' | private_file "$TMP/login.json"
  fetch "$1" "$BASE_URL/api/v1/auth/login" -c "$TMP/$1.cookies" \
    -H 'Content-Type: application/json' --data "@$TMP/login.json"
}
# write_api <tên đăng nhập> <phương thức> <đường dẫn> <tệp JSON>: in mã HTTP.
write_api() {
  jq -r '"X-CSRF-Token: " + .user.csrf_token' "$TMP/$1.b" | private_file "$TMP/csrf.header"
  fetch write "$BASE_URL/api/v1$3" -X "$2" -b "$TMP/$1.cookies" -H 'Content-Type: application/json' \
    -H "@$TMP/csrf.header" --data "@$4"
}
session_code() { fetch me "$BASE_URL/api/v1/me" -b "$TMP/$1.cookies"; }
OPEN_SESSIONS='select count(*) from user_session where revoked_at is null'

# audit_rows <sau id nào> <tệp>: mọi dòng nhật ký, đủ trường, xếp theo tài khoản.
audit_rows() {
  sql_private "select concat_ws('|', entity, entity_id, field, old_value, new_value, coalesce(user_id::text, 'null'), source) from audit_log where id > $1 order by id" >"$2.raw" &&
    sort -t'|' -k2,2n "$2.raw" >"$2"
}

# T09-19: ca đỏ không được in dữ liệu ra nhật ký của job. Chuỗi đánh dấu không nằm trong danh sách che. Bảng
# `audit_log` không cho xóa, nên dòng thử ở lại; các ca sau chỉ đọc nhật ký ghi sau nó.
MARKER=danh-dau-$RANDOM$RANDOM$RANDOM
leak() {
  echo "$MARKER"
  echo "$MARKER" >&2
  return 1
}
fail_everything() {
  logged leak
  exits 0 khong-co leak
  sql "select '$MARKER'::int"
  sql_private "select 'kin-$MARKER'::int"
  sql_private "insert into audit_log (entity, entity_id, field, at, source) values ('user', '$MARKER', '$MARKER', now(), 'SYSTEM')"
  audit_rows 0 "$TMP/leak.audit"
  echo khac >"$TMP/leak.want"
  same_hidden T09-19 'so kín' "$TMP/leak.want" "$TMP/leak.audit"
}
(fail_everything) >"$TMP/leak.log" 2>&1
check T09-19a 'đọc được dòng nhật ký có chuỗi đánh dấu' grep -qF "$MARKER" "$TMP/leak.audit"
check T09-19a 'hàm chung không in chuỗi đánh dấu khi hỏng' lacks "$MARKER" "$TMP/leak.log"
same T09-19a 'mà vẫn báo hỏng' 1 "$(grep -c '^T09-19 FAIL' "$TMP/leak.log")"
check T09-19b 'đọc được nhật ký postgres' read_logs "$TMP/postgres.log" postgres
check T09-19b 'câu thường hỏng thì có trong nhật ký postgres' grep -qF "$MARKER" "$TMP/postgres.log"
check T09-19b 'câu có dữ liệu hỏng thì không vào nhật ký postgres' lacks "kin-$MARKER" "$TMP/postgres.log"
leak_dump() {
  local dir=$TMP/t19 bad
  mkdir -m 700 "$dir"
  logged leak
  bad=$(dump_path "$dir" cmd)
  stat -c %s "$bad"
  head -c 10 "$bad"
  exits 0 "$dir/vpm-" leak
  bad=$(dump_path "$dir" exits)
  stat -c %s "$bad"
  head -c 10 "$bad"
  logged printf '%s\n' "$MARKER"
  bad=$(dump_path "$dir" cmd)
  stat -c %s "$bad"
  head -c 10 "$bad"
  logged printf '%s\n' "$dir/vpm-20260101-000000-$MARKER.dump"
  bad=$(dump_path "$dir" cmd)
  stat -c %s "$bad"
  head -c 10 "$bad"
  : >"$TMP/vpm-20260101-000000-$MARKER.dump"
  logged printf '%s\n' "$TMP/vpm-20260101-000000-$MARKER.dump"
  bad=$(dump_path "$dir" cmd)
  stat -c %n "$bad"
  head -c 10 "$bad"
  rm -f "$TMP/vpm-20260101-000000-$MARKER.dump"
  : >"$dir/vpm-20260101-000000-$MARKER.dump"
  logged bash -c 'printf "%s\n" "$1"; exit 1' _ "$dir/vpm-20260101-000000-$MARKER.dump"
  bad=$(dump_path "$dir" cmd)
  stat -c %n "$bad"
  head -c 10 "$bad"
  rm -f "$dir/vpm-20260101-000000-$MARKER.dump"
  : >"$dir/sai-dang-$MARKER.dump"
  logged printf '%s\n' "$dir/sai-dang-$MARKER.dump"
  bad=$(dump_path "$dir" cmd)
  [ "$bad" = "$TMP/khong-co.dump" ] || echo "sai-duong-dan-$MARKER"
  stat -c %n "$bad"
  head -c 10 "$bad"
  rm -f "$dir/sai-dang-$MARKER.dump"
}
(leak_dump) >"$TMP/leak-dump.log" 2>&1
check T09-19c 'lấy đường dẫn sao lưu khi hỏng không làm lộ chuỗi đánh dấu qua stat, head' \
  lacks "$MARKER" "$TMP/leak-dump.log"

check T09-07a 'tạo được quản trị' create_admin smoke.quantri
same T09-01a 'đăng nhập được trước lúc sao lưu' 200 "$(login smoke.quantri)"
check T09-01a 'giữ lại được phiên đó' cp "$TMP/smoke.quantri.cookies" "$TMP/phien-cu.cookies"
same T09-01a 'phiên dùng được trước lúc sao lưu' 200 "$(session_code phien-cu)"
check T09-01a 'có phiên chưa thu hồi trong CSDL' test "$(sql "$OPEN_SESSIONS")" -gt 0
check T09-07a 'khóa mọi quản trị khác' logged sql_private \
  "update \"user\" set locked = true where username <> 'smoke.quantri'"

# T09-06: mỗi tài khoản đổi đúng một thứ sau lúc sao lưu, tên tài khoản nói thứ đó. Vai trò T9_VAI_TRO,
# T9_KHAC có cùng bộ quyền (trống), nên đổi vai trò chỉ thấy được qua mã vai trò. Các tài khoản `-doi`,
# `-hai` đổi giá trị này lấy giá trị kia, số lượng giữ nguyên.
check T09-06t 'tạo được các tài khoản thử' logged sql_private "
  insert into customer (name, register_address, created_at, updated_at)
    select 't9.' || n, 'x', now(), now() from generate_series(1, 2) n;
  insert into branch (customer_id, name, created_at, updated_at)
    select id, 't9.chi-nhanh-' || n, now(), now() from customer, generate_series(1, 2) n where name = 't9.1';
  insert into station (name, type, created_at, updated_at)
    select 't9.' || n, 'OPT', now(), now() from generate_series(1, 3) n;
  insert into role (code, name_vi, name_en, created_at, updated_at)
    select code, 'x', 'x', now(), now()
    from unnest(array['T9_VAI_TRO', 'T9_KHAC', 'T9_QUYEN', 'T9_QUYEN_DOI']) code;
  insert into role_permission (role_id, permission, created_at, updated_at)
    select id, 'team.view', now(), now() from role where code in ('T9_QUYEN', 'T9_QUYEN_DOI');
  insert into \"user\" (username, full_name, password_hash, created_at, updated_at)
    select 't9.' || name, 'x', 'x', now(), now() from unnest(array['khoa', 'khoa-tam', 'khoa-tam-hai',
      'khoa-tam-het', 'mat-khau', 'phai-doi-mat-khau', 'vai-tro', 'quyen', 'quyen-doi', 'moi-tram', 'tram',
      'tram-doi', 'tram-con', 'khach-hang', 'chi-nhanh', 'chi-nhanh-doi', 'nhom', 'truong-nhom', 'khoa-san',
      'khong-doi', 'chi-ban-sao', 'hai-phan']) name;
  update \"user\" set locked = true where username = 't9.khoa-san';
  update \"user\" set locked_until = now() + interval '1 day' where username = 't9.khoa-tam-hai';
  update \"user\" set updated_by = id where username = 't9.khoa';
  update \"user\" set version = 5
    where username in ('smoke.quantri', 't9.khoa', 't9.mat-khau', 't9.khoa-san', 't9.khong-doi');
  insert into user_role (user_id, role_id, created_at, updated_at)
    select u.id, r.id, now(), now() from \"user\" u, role r
    where (u.username, r.code) in (('t9.vai-tro', 'T9_VAI_TRO'), ('t9.quyen', 'T9_QUYEN'),
      ('t9.quyen-doi', 'T9_QUYEN_DOI'), ('t9.khong-doi', 'T9_KHAC'));
  insert into user_station (user_id, station_id, created_at, updated_at)
    select u.id, s.id, now(), now() from \"user\" u, station s
    where (u.username, s.name) in (('t9.tram', 't9.1'), ('t9.tram-doi', 't9.1'), ('t9.tram-con', 't9.2'));
  update \"user\" set customer_id = (select id from customer where name = 't9.1')
    where username in ('t9.khach-hang', 't9.chi-nhanh', 't9.chi-nhanh-doi');
  insert into user_branch (user_id, branch_id, created_at, updated_at)
    select u.id, b.id, now(), now() from \"user\" u, branch b
    where u.username in ('t9.chi-nhanh', 't9.chi-nhanh-doi') and b.name = 't9.chi-nhanh-1';
  insert into team (station_id, name, lead_user_id, created_at, updated_at)
    select s.id, 't9.nhom', u.id, now(), now() from station s, \"user\" u
    where s.name = 't9.3' and u.username = 't9.khong-doi';
  update \"user\" set team_id = (select id from team where name = 't9.nhom') where username = 't9.nhom'"
change_accounts() {
  sql_private "
  update \"user\" set locked = true where username = 't9.khoa';
  update \"user\" set locked_until = now() + interval '1 day' where username = 't9.khoa-tam';
  update \"user\" set locked_until = now() + interval '2 days' where username = 't9.khoa-tam-hai';
  update \"user\" set locked_until = now() - interval '1 second' where username = 't9.khoa-tam-het';
  update \"user\" set password_hash = 'y' where username in ('t9.mat-khau', 't9.hai-phan');
  update \"user\" set must_change_password = true where username = 't9.phai-doi-mat-khau';
  update user_role set role_id = (select id from role where code = 'T9_KHAC')
    where user_id = (select id from \"user\" where username = 't9.vai-tro');
  delete from role_permission where role_id = (select id from role where code = 'T9_QUYEN');
  update role_permission set permission = 'email.handle'
    where role_id = (select id from role where code = 'T9_QUYEN_DOI');
  update \"user\" set all_stations = true where username in ('t9.moi-tram', 't9.hai-phan');
  delete from user_station where user_id = (select id from \"user\" where username = 't9.tram');
  update user_station set station_id = (select id from station where name = 't9.3')
    where user_id = (select id from \"user\" where username = 't9.tram-doi');
  insert into station (parent_id, name, type, created_at, updated_at)
    select id, 't9.con', 'BRANCH', now(), now() from station where name = 't9.2';
  update \"user\" set customer_id = (select id from customer where name = 't9.2')
    where username = 't9.khach-hang';
  delete from user_branch where user_id = (select id from \"user\" where username = 't9.chi-nhanh');
  update user_branch set branch_id = (select id from branch where name = 't9.chi-nhanh-2')
    where user_id = (select id from \"user\" where username = 't9.chi-nhanh-doi');
  update \"user\" set team_id = null where username = 't9.nhom';
  insert into team (station_id, name, lead_user_id, created_at, updated_at)
    select s.id, 't9.moi', u.id, now(), now() from station s, \"user\" u
    where s.name = 't9.3' and u.username = 't9.truong-nhom';
  update \"user\" set locked = false where username = 't9.khoa-san';
  delete from \"user\" where username = 't9.chi-ban-sao';
  insert into \"user\" (username, full_name, password_hash, created_at, updated_at)
    values ('t9.tao-moi', 'x', 'x', now(), now());
  update \"user\" set must_change_password = false where username = 'smoke.quantri'"
}
# Danh sách phải báo, viết tay: <mã ca>|<tên>|<các phần khác nhau>.
cat >"$TMP/want" <<'WANT'
T09-06a|t9.khoa|khóa
T09-06b|t9.khoa-tam|khóa tạm
T09-06b|t9.khoa-tam-hai|khóa tạm
T09-06d|t9.mat-khau|mật khẩu
T09-06e|t9.phai-doi-mat-khau|mật khẩu
T09-06e|smoke.quantri|mật khẩu
T09-06f|t9.vai-tro|vai trò
T09-06g|t9.quyen|vai trò
T09-06g|t9.quyen-doi|vai trò
T09-06h|t9.moi-tram|phạm vi
T09-06i|t9.tram|phạm vi
T09-06i|t9.tram-doi|phạm vi
T09-06j|t9.tram-con|phạm vi
T09-06k|t9.khach-hang|phạm vi
T09-06l|t9.chi-nhanh|phạm vi
T09-06l|t9.chi-nhanh-doi|phạm vi
T09-06m|t9.nhom|phạm vi
T09-06n|t9.truong-nhom|phạm vi
T09-06o|t9.khoa-san|khóa
T09-06q|t9.tao-moi|không có trong bản sao lưu
T09-06r|t9.chi-ban-sao|không có ở CSDL cũ
T09-06s|t9.hai-phan|mật khẩu, phạm vi
WANT
# accounts <tệp>: `id|đang khóa|phiên bản` của MỌI tài khoản. names <tệp>: `id|tên`, ghi nối.
accounts() { sql_private "select concat_ws('|', id, locked, version) from \"user\" order by id" >"$1"; }
names() { sql_private "select concat_ws('|', id, username) from \"user\" order by id" >>"$1"; }
id_of() { awk -F'|' -v name="$1" '$2 == name { print $1; exit }' "$TMP/names"; }
# expect_locked: đọc tên từ stdin. In các tài khoản như lúc sao lưu, trừ người có tên mà đang mở thì phải
# bị khóa và tăng đúng một phiên bản.
expect_locked() {
  cat >"$TMP/to-lock"
  awk -F'|' -v OFS='|' '
    FILENAME == ARGV[1] { want[$1]; next }
    FILENAME == ARGV[2] { if ($2 in want) ids[$1]; next }
    ($1 in ids) && $2 == "f" { $2 = "t"; $3++ }
    { print }' "$TMP/to-lock" "$TMP/names" "$TMP/accounts.before"
}
# accounts_as <mã ca> <mô tả> <tệp mong đợi>
accounts_as() {
  check "$1" "đọc được mọi tài khoản: $2" accounts "$TMP/accounts.now"
  same_hidden "$1" "$2" "$3" "$TMP/accounts.now"
}

# T09-10, và bản sao lưu chính: `api` đang dừng, chạy ảnh có thẻ riêng, VPM_VERSION của phiên khác bản đó.
tag_api() {
  "${COMPOSE[@]}" stop web worker api && docker tag "$SERVER_IMAGE" vpm-server:t09-the-rieng &&
    VPM_VERSION=t09-the-rieng "${COMPOSE[@]}" up --no-build --no-deps --no-start api
}
check T09-10h 'dừng dịch vụ, đặt thẻ riêng cho ảnh của api' logged tag_api
check T09-06u 'đọc được mọi tài khoản lúc sao lưu' accounts "$TMP/accounts.before"
check T09-06u 'đọc được tên tài khoản' names "$TMP/names"
check T12-14a 'đọc được quyền của vpm_app trước lúc sao lưu' app_rights "$TMP/rights.want"
AUDIT_LAST=$(sql 'select max(id) from audit_log')
BACKUP_FROM=$SECONDS
check T09-01b 'sao lưu được' exits 0 "$BK/chinh/vpm-" env VPM_VERSION=ban-khac "${DB_ENV[@]}" \
  bash deploy/db-backup.sh "$BK/chinh"
DUMP=$(dump_path "$BK/chinh" exits)
echo "T09-01b INFO sao lưu mất $((SECONDS - BACKUP_FROM)) giây, tệp $(stat -c %s "$DUMP") byte"
only_files T09-01b 'dòng cuối là đường dẫn, thư mục chỉ có đúng tệp đó' "$BK/chinh" "${DUMP##*/}"
same T09-10h 'tên tệp có giờ và phiên bản của container đang dừng' vpm-GIỜ-t09-the-rieng.dump \
  "$(sed -E 's/^vpm-[0-9]{8}-[0-9]{6}-/vpm-GIỜ-/' <<<"${DUMP##*/}")"
same T09-10b 'chỉ chủ tệp đọc được bản sao lưu' 600 "$(stat -c %a "$DUMP")"
check T09-10a 'sao lưu vào thư mục chưa có' logged backup "$BK/moi"
same T09-10a 'chỉ chủ thư mục vào được thư mục mới' 700 "$(stat -c %a "$BK/moi")"
mkdir -m 755 "$BK/quyen-khac"
unchanged T09-10c 'từ chối sao lưu vào thư mục có quyền khác' 1 'phải có quyền 700' backup "$BK/quyen-khac"
same T09-10c 'không đổi quyền thư mục đó' 755 "$(stat -c %a "$BK/quyen-khac")"
only_files T09-10c 'không ghi gì vào thư mục đó' "$BK/quyen-khac" ''
check T09-10k 'chép bản sao lưu vào thư mục đó' cp "$DUMP" "$BK/quyen-khac/a.dump"
unchanged T09-10k 'từ chối phục hồi từ thư mục có quyền khác' 1 'phải có quyền 700' restore "$BK/quyen-khac/a.dump"
own_by_other() {
  install -m 644 "$DUMP" "$TMP/chu-khac/a.dump" &&
    docker run --rm --network none --user 0 -v "$TMP/chu-khac:/thu" "$SERVER_IMAGE" chown 1 /thu/a.dump
}
check T09-10l 'có bản sao lưu thuộc tài khoản khác' logged own_by_other
unchanged T09-10l 'từ chối phục hồi tệp của tài khoản khác' \
  1 'phải thuộc tài khoản đang chạy' restore "$TMP/chu-khac/a.dump"
next_round T09-10l
unchanged T09-10d 'sao lưu nêu tên COMPOSE_FILE khi thiếu' 1 'thiếu biến COMPOSE_FILE,' \
  "${DB_ENV[@]}" COMPOSE_FILE= bash deploy/db-backup.sh "$BK/khong-tao"
unchanged T09-10e 'sao lưu nêu tên COMPOSE_ENV_FILES khi thiếu' 1 'thiếu biến COMPOSE_ENV_FILES,' \
  "${DB_ENV[@]}" COMPOSE_ENV_FILES= bash deploy/db-backup.sh "$BK/khong-tao"
unchanged T09-10f 'phục hồi nêu tên COMPOSE_FILE khi thiếu' 1 'thiếu biến COMPOSE_FILE,' \
  "${DB_ENV[@]}" COMPOSE_FILE= bash deploy/db-restore.sh "$DUMP"
unchanged T09-10g 'phục hồi nêu tên COMPOSE_ENV_FILES khi thiếu' 1 'thiếu biến COMPOSE_ENV_FILES,' \
  "${DB_ENV[@]}" COMPOSE_ENV_FILES= bash deploy/db-restore.sh "$DUMP"
check T09-10i 'không có container api thì vẫn sao lưu được' \
  exits 0 '-khong-ro.dump' with_fake no-container backup "$BK/khong-ro"

# T09-18: cách kết luận của db-restore.sh dựa vào một điều: dừng container thì mọi lệnh đã gửi đều chết hẳn.
restart_postgres() {
  "${COMPOSE[@]}" stop postgres && "${COMPOSE[@]}" up -d --no-recreate --wait postgres
}
seen_marks() { sql 'select coalesce(string_agg(id::text, $$ $$ order by id), $$trống$$) from smoke.dau'; }
marks_are() { [ "$(seen_marks)" = "$1" ]; }
sleeping() { [ "$(sql_admin "select count(*) from pg_stat_activity where query like 'select pg_sleep(8)%'")" = 1 ]; }
check T09-18a 'tạo được bảng thử' logged sql 'create table smoke.dau (id int)'
check T09-18a 'gửi được lệnh chạy sau một giây' logged late_sql 1 'insert into smoke.dau values (1)'
check T09-18a 'không khởi động lại thì lệnh đó ghi được' wait_until 15 marks_are 1
check T09-18a 'gửi được lệnh chạy sau tám giây' logged late_sql 8 'insert into smoke.dau values (2)'
check T09-18a 'gửi được câu lệnh dài tám giây' logged "${COMPOSE[@]}" exec -d postgres \
  psql -U postgres -d vpm -c 'select pg_sleep(8); insert into smoke.dau values (3)'
check T09-18a 'câu lệnh dài đang chạy' wait_until 5 sleeping
check T09-18a 'khởi động lại được postgres' logged restart_postgres
sleep 9
same T09-18a 'quá giờ mà hai lệnh gửi trước đó không ghi gì' 1 "$(seen_marks)"
check T09-18a 'dọn bảng thử' logged sql 'drop table smoke.dau'

BLOCK='alter database vpm owner to postgres; alter database vpm connection limit 0'
UNCHECKED='Chưa kiểm được CSDL có đang bị chặn kết nối không'
check T09-18b 'lần trước còn một lệnh chặn chưa chạy' logged late_sql 10 "$BLOCK"
check T09-18b 'lần sau hỏng ở bước kiểm' exits 1 'không có tệp' restore "$BK/cat/khong-co.dump"
sleep 10
same T09-18b 'lệnh của lần trước không chạy nữa' 'postgres:-1:postgres vpm:-1:vpm' "$(databases)"

# T09-03: một bản mã khác của cùng bản cài, chỉ chung tệp biến môi trường. Bản sao lưu đưa vào là bản tốt,
# nên khóa không có tác dụng thì CSDL bị thay thật.
cp -r deploy "$TMP/ban-khac/"
ln -s "$ENV_FILE" "$TMP/env-khac/lien-ket.env"
echo '# không có biến nào' >"$TMP/env-khac/phu.env"
BUSY='đang có lần sao lưu hoặc phục hồi khác'
other_backup() { "${DB_ENV[@]}" bash "$TMP/ban-khac/deploy/db-backup.sh" "$1"; }
other_restore() { "${DB_ENV[@]}" COMPOSE_ENV_FILES="$1" bash "$TMP/ban-khac/deploy/db-restore.sh" "$DUMP"; }
exec 8<"$(dirname "$ENV_FILE")"
check T09-03a 'giữ được khóa' flock -n 8
unchanged T09-03a 'đang khóa thì bản mã khác không sao lưu' 1 "$BUSY" other_backup "$BK/bi-khoa"
check T09-03a 'bị khóa thì chưa tạo thư mục, tệp nào' not test -e "$BK/bi-khoa"
unchanged T09-03b 'đang khóa thì bản mã khác không phục hồi' 1 "$BUSY" other_restore "$ENV_FILE"
check T09-03b 'nói rõ là chưa kiểm được việc chặn kết nối' grep -qF "$UNCHECKED" "$TMP/exits.log"
unchanged T09-03c 'đường dẫn qua liên kết vẫn chung khóa' 1 "$BUSY" other_restore "$TMP/env-khac/lien-ket.env"
unchanged T09-03d 'nhiều tệp biến môi trường thì khóa theo tệp đầu' \
  1 "$BUSY" other_restore "$ENV_FILE,$TMP/env-khac/phu.env"
exec 8<&-
check T09-03e 'thả khóa thì sao lưu được' logged other_backup "$BK/bi-khoa"
check T09-03f 'thả khóa thì bản mã khác phục hồi được' exits 0 "$RESTORED_MESSAGE" other_restore "$ENV_FILE"
same T09-03f 'dữ liệu về lúc sao lưu' "$RESTORED" "$(db_state)"
next_round T09-03f

# T09-09: mỗi lần chỉ một dịch vụ còn chạy. Bản sao lưu đưa vào là bản tốt.
ONE_SERVICE=("${COMPOSE[@]}" up -d --no-build --no-deps --wait)
check T09-09e 'chỉ còn worker chạy' logged eval '"${ONE_SERVICE[@]}" api worker && "${COMPOSE[@]}" stop api'
unchanged T09-09e 'từ chối khi worker đang chạy' 1 "$MUST_STOP" restore "$DUMP"
check T09-09a 'chỉ còn api chạy' logged eval '"${COMPOSE[@]}" stop worker && "${ONE_SERVICE[@]}" api'
unchanged T09-09a 'từ chối khi api đang chạy' 1 "$MUST_STOP" restore "$DUMP"
check T09-09b 'tạm ngưng api' logged "${COMPOSE[@]}" pause api
unchanged T09-09b 'từ chối khi api đang tạm ngưng' 1 "$MUST_STOP" restore "$DUMP"
check T09-09b 'cho api chạy tiếp' logged "${COMPOSE[@]}" unpause api
check T09-09d 'chỉ còn web chạy' logged eval '"${COMPOSE[@]}" stop api && "${ONE_SERVICE[@]}" web'
unchanged T09-09d 'từ chối khi web đang chạy' 1 "$MUST_STOP" restore "$DUMP"
unchanged T09-09l 'ps -aq bỏ sót dịch vụ đang chạy vẫn bị từ chối' \
  1 "$MUST_STOP" with_fake ps-drop-running restore "$DUMP"
unchanged T09-09l 'ps -aq ra trống khi dịch vụ đang chạy vẫn bị từ chối' \
  1 "$MUST_STOP" with_fake ps-empty restore "$DUMP"
check T09-09d 'dừng web' logged "${COMPOSE[@]}" stop web
unchanged T09-09c 'từ chối khi dịch vụ đang khởi động lại' 1 "$MUST_STOP" with_fake restarting restore "$DUMP"
unchanged T09-09f 'từ chối khi không đọc được trạng thái' \
  1 'không hỏi được trạng thái dịch vụ' with_fake inspect-fails restore "$DUMP"
unchanged T09-09k 'từ chối khi đọc thiếu số trạng thái container' \
  1 'không hỏi được trạng thái dịch vụ' with_fake inspect-short restore "$DUMP"
unchanged T09-09m 'từ chối khi mã container bị cắt giữa chừng' \
  1 'không hỏi được trạng thái dịch vụ' with_fake ps-short-id restore "$DUMP"
unchanged T09-09g 'từ chối khi không hỏi được danh sách container' \
  1 'không hỏi được trạng thái dịch vụ' with_fake ps-fails restore "$DUMP"
unchanged T09-09i 'dịch vụ được mở giữa chừng thì không đổi CSDL' 1 "$MUST_STOP" with_fake started-late restore "$DUMP"
unchanged T09-09j 'từ chối khi không khởi động lại được postgres' \
  1 'không khởi động lại được postgres. Chưa làm gì.' with_fake restart-fails restore "$DUMP"
check T09-09j 'nói rõ là chưa kiểm được việc chặn kết nối' grep -qF "$UNCHECKED" "$TMP/exits.log"

# T12-15: máy chưa có vai trò `vpm_app`.
check T12-15 'giả được máy chưa có vai trò' logged sql_admin 'alter role vpm_app rename to vpm_app_tam'
unchanged T12-15 'thiếu vai trò thì từ chối, nêu tên và mục cần đọc' \
  1 'postgres chưa có vai trò vpm_app, tạo theo mục "Máy đã cài trước khi có vpm_app" ở deploy/README.md. Chưa làm gì.' \
  restore "$DUMP"
check T12-15 'chưa vào pha nạp' lacks '^CSDL tạm:' "$TMP/exits.log"
check T12-15 'README có mục đó' grep -qxF "## $OLD_MACHINE" deploy/README.md
check T12-15 'trả lại vai trò' logged sql_admin 'alter role vpm_app_tam rename to vpm_app'

# T09-02: hỏng thì CSDL và mọi bản sao lưu đã có giữ nguyên từng byte. Lần hỏng để lại tệp `loi-*`.
check T09-02b 'chụp được trạng thái trước' snapshot "$TMP/before"
check T09-02b 'dừng CSDL' logged "${COMPOSE[@]}" stop postgres
check T09-02b 'CSDL dừng thì sao lưu báo lỗi' exits 1 'pg_dump hỏng' backup "$BK/chinh"
check T09-02b 'chạy lại CSDL' logged "${ONE_SERVICE[@]}" postgres
check T09-02b 'chụp được trạng thái sau' snapshot "$TMP/after"
same_hidden T09-02b 'không đụng tới bản đã có, không để lại tệp tạm' "$TMP/before" "$TMP/after"
head -c $(($(stat -c %s "$DUMP") / 2)) "$DUMP" >"$BK/cat/nua.dump"
unchanged T09-02a 'từ chối tệp bị cắt nửa' 1 "$UNREADABLE" restore "$BK/cat/nua.dump"
# Cắt đuôi thì còn mục lục, nên chỉ hỏng khi nạp.
head -c -200 "$DUMP" >"$BK/cat/duoi.dump"
list_dump() { "${COMPOSE[@]}" exec -T postgres pg_restore --list <"$1"; }
check T09-02h 'tệp bị cắt đuôi vẫn đọc được mục lục' logged list_dump "$BK/cat/duoi.dump"
unchanged T09-02h 'tệp bị cắt đuôi thì nạp hỏng' 1 "phục hồi hỏng. $INTACT" restore "$BK/cat/duoi.dump"
echo 'bản đã có' >"$BK/trung-ten/vpm-20260101-000000-${VPM_VERSION:-local}.dump"
unchanged T09-02c 'trùng tên thì báo lỗi, không ghi đè' 1 'không đặt được tên' with_tool gio-gia backup "$BK/trung-ten"
check T09-02c 'không bảo người dùng bỏ bản đã có' lacks 'đừng dùng' "$TMP/exits.log"
unchanged T09-02d 'pg_dump báo xong mà thiếu dữ liệu thì báo lỗi' \
  1 'không đọc lại được trọn vẹn' with_fake short-dump backup "$BK/cat"
unchanged T09-02e 'không ghi được thư mục xuống đĩa thì gỡ tệp vừa đặt tên' \
  1 'không ghi được xuống đĩa' with_tool hong-sync backup "$BK/dia"
# warned_path <thư mục tìm tệp thật> <thư mục phải hiện trong câu cảnh báo>
warned_path() {
  local files=("$1"/vpm-*.dump)
  [ "${#files[@]}" -eq 1 ] && [ -f "${files[0]}" ] &&
    grep -qxF "Chưa xác nhận được đã gỡ $2/${files[0]##*/}. Thấy tệp đó thì đừng dùng, vì không chắc đã xuống đĩa." "$TMP/exits.log"
}
check T09-02f 'gỡ cũng không được thì báo đừng dùng tệp đó' exits 1 'đừng dùng' with_tool hong-rm backup "$BK/dia-xoa"
check T09-02f 'tệp đó đúng là còn lại' quiet compgen -G "$BK/dia-xoa/vpm-*.dump"
check T09-02f 'câu cảnh báo nêu đúng đường dẫn tệp' warned_path "$BK/dia-xoa" "$BK/dia-xoa"
check T09-02i 'không tra được tệp vừa đặt tên thì cũng báo đừng dùng' \
  exits 1 'đừng dùng' with_tool mat-dia backup "$BK/dia-mat"
check T09-02i 'tệp đó đúng là còn lại' quiet compgen -G "$BK/dia-mat.mat/vpm-*.dump"
check T09-02i 'câu cảnh báo nêu đúng đường dẫn tệp' warned_path "$BK/dia-mat.mat" "$BK/dia-mat"
check T09-02j 'gỡ được nhưng không đọc lại được thư mục thì vẫn cảnh báo' \
  exits 1 'đừng dùng' with_tool hong-ls backup "$BK/dia-ls"
check T09-02j 'tệp vừa đặt tên đã bị rm xóa' not quiet compgen -G "$BK/dia-ls/vpm-*.dump"
check T09-02j 'câu cảnh báo nêu đúng đường dẫn trong thư mục đó' \
  grep -qxE "^Chưa xác nhận được đã gỡ $BK/dia-ls/vpm-[0-9]{8}-[0-9]{6}-[A-Za-z0-9_.-]+\.dump\. Thấy tệp đó thì đừng dùng, vì không chắc đã xuống đĩa\.$" "$TMP/exits.log"
to_full_disk() { "$@" >/dev/full; }
check T09-02g 'không in được đường dẫn thì sao lưu vẫn là xong' quiet to_full_disk backup "$BK/in-hong"
check T09-02g 'có tệp sao lưu' quiet compgen -G "$BK/in-hong/vpm-*.dump"

# T09-04: hai bản sao lưu luôn nạp hỏng, vì `a_dong` nạp trước `z_cho_phep`. Bản đầu có dữ liệu ở phần
# DETAIL, bản sau có dữ liệu ngay trong câu lỗi chính.
check_bad_dump() { # <mã: màn hình> <mã: nhật ký> <mã: tệp lỗi> <giá trị giả> <nhánh khi chưa có z_cho_phep>
  local dump
  keep_secret "$4"
  check "$1" 'tạo được dữ liệu không phục hồi được' logged sql_private "
    create table smoke.z_cho_phep (value int);
    insert into smoke.z_cho_phep values (1);
    create function smoke.cho_phep(value text) returns boolean language plpgsql as '
      begin
        if exists (select from smoke.z_cho_phep) then return true; end if;
        return $5;
      end';
    create table smoke.a_dong (value text check (smoke.cho_phep(value)));
    insert into smoke.a_dong values ('$4')"
  rm -f "$BK"/hong/*
  check "$1" 'sao lưu được dữ liệu đó' logged backup "$BK/hong"
  dump=$(dump_path "$BK/hong" cmd)
  check "$1" 'dọn được dữ liệu đó' logged sql \
    'drop table smoke.a_dong; drop function smoke.cho_phep(text); drop table smoke.z_cho_phep'
  unchanged "$1" 'nạp hỏng thì báo lỗi' 1 "phục hồi hỏng. $INTACT" restore "$dump"
  check "$1" 'màn hình không có dữ liệu' no_secret "$TMP/exits.log"
  check "$2" 'đọc được nhật ký postgres' read_logs "$TMP/postgres.log" postgres
  check "$2" 'đúng là đã nạp hỏng với dữ liệu giả' quiet grep -F -e "$4" "$BK"/hong/loi-phuc-hoi.*
  check "$2" 'nhật ký postgres không có dữ liệu' no_secret "$TMP/postgres.log"
  # Tệp lỗi có dữ liệu, chứng tỏ hai phép kiểm trên có thứ để bắt.
  check "$3" 'chi tiết nằm ở tệp lỗi' quiet grep -F -e "$4" "$BK"/hong/loi-phuc-hoi.*
  same "$3" 'chỉ chủ tệp đọc được tệp lỗi' 600 "$(stat -c %a "$BK"/hong/loi-phuc-hoi.*)"
}
check_bad_dump T09-04a T09-04b T09-04c "bi-mat-gia-$RANDOM$RANDOM$RANDOM" false
check_bad_dump T09-04d T09-04e T09-04f "bi-mat-gia-$RANDOM$RANDOM$RANDOM" 'value::int > 0'

# T09-11, T09-12: lệnh đổi tên báo hỏng. Đã thay CSDL hay chưa phải xét bằng OID.
next_round T09-11b
check T09-11b 'đổi tên hỏng thật thì mã 1' \
  exits 1 "không đổi được tên CSDL. $INTACT" with_fake name-taken restore "$DUMP"
same T09-11b 'CSDL giữ nguyên, nối lại được, không sót CSDL tạm' "$CHANGED vpm_truoc:postgres" "$(db_state)"
next_round T09-11b

STOP_IF_OTHER='Ra chữ khác, thiếu chữ, hoặc không ra gì: giữ nguyên, không mở dịch vụ, hỏi người phụ trách.'
check T09-11c 'trùng tên CSDL cũ rồi mất kết nối thì báo không rõ' \
  exits 4 "$UNKNOWN" with_fake name-taken-down restore "$DUMP"
same T09-11c 'thật ra chưa đổi' 'da-doi f postgres:-1:postgres vpm:0:postgres vpm_phuc_hoi:postgres vpm_truoc:postgres' "$(db_state)"
check T09-11c 'màn hình dặn dừng khi ra chữ khác hoặc thiếu chữ' grep -qF "$STOP_IF_OTHER" "$TMP/exits.log"
check T09-11c 'hai lệnh in ra trả đúng CHUA_PHUC_HOI' printed_verdict CHUA_PHUC_HOI
check T09-11c 'chạy được cả lệnh bỏ chặn' logged run_printed 3
same T09-11c 'chủ và giới hạn CSDL đang dùng về lại như cũ' \
  'da-doi f postgres:-1:postgres vpm:-1:vpm vpm_phuc_hoi:postgres vpm_truoc:postgres' "$(db_state)"
next_round T09-11c

check T09-11a 'đổi tên xong mà lệnh báo hỏng thì vẫn là đã phục hồi' \
  exits 0 "$RESTORED_MESSAGE" with_fake lost-reply restore "$DUMP"
same T09-11a 'dữ liệu về lúc sao lưu, CSDL cũ được giữ' "$RESTORED" "$(db_state)"
app_connects T09-11a
next_round T09-11a

check T09-11d 'đổi tên xong, câu hỏi OID bị cắt dấu kết thúc thì báo không rõ' \
  exits 4 "$UNKNOWN" with_fake lost-cut-oid restore "$DUMP"
check T09-11d 'không nói CSDL vẫn nguyên' lacks "$INTACT" "$TMP/exits.log"
check T09-11d 'màn hình dặn dừng khi ra chữ khác hoặc thiếu chữ' grep -qF "$STOP_IF_OTHER" "$TMP/exits.log"
same T09-11d 'không CSDL nào bị xóa' "$RESTORED" "$(db_state)"
check T09-11d 'hai lệnh in ra trả đúng DA_PHUC_HOI' printed_verdict DA_PHUC_HOI
app_connects T09-11d
next_round T09-11d

unchanged T09-11e 'OID của CSDL tạm bị cắt dấu kết thúc ở pha NAP thì báo lỗi, chưa thay gì' \
  1 "không đọc được OID của CSDL tạm. $INTACT" with_fake cut-temp-oid restore "$DUMP"

check T09-12a 'đổi tên xong rồi mất kết nối thì báo không rõ' exits 4 "$UNKNOWN" with_fake lost-all restore "$DUMP"
check T09-12a 'không nói CSDL vẫn nguyên' lacks "$INTACT" "$TMP/exits.log"
same T09-12a 'không CSDL nào bị xóa' "$RESTORED" "$(db_state)"
check T09-12a 'mã lần chạy in ở dòng đầu, có trong tên CSDL cũ' test "$(sql_as postgres postgres \
  "select datname from pg_database where datname like 'vpm\\_truoc\\_%'")" = \
  "vpm_truoc_$(sed -n '1s/^Mã lần chạy: //p' "$TMP/exits.log")"
check T09-12a 'hai lệnh in ra trả đúng DA_PHUC_HOI' printed_verdict DA_PHUC_HOI
same T09-12a 'hai lệnh đó không đổi gì' "$RESTORED" "$(db_state)"
app_connects T09-12a
next_round T09-12a

check T09-12b 'mất kết nối trước khi đổi tên thì báo không rõ' exits 4 "$UNKNOWN" with_fake down restore "$DUMP"
check T09-12b 'không nói CSDL vẫn nguyên' lacks "$INTACT" "$TMP/exits.log"
same T09-12b 'không xóa gì, CSDL đang dùng còn bị chặn' 'da-doi f postgres:-1:postgres vpm:0:postgres vpm_phuc_hoi:postgres' "$(db_state)"
check T09-12d 'hai lệnh in ra trả đúng CHUA_PHUC_HOI' printed_verdict CHUA_PHUC_HOI
check T09-12d 'chạy được cả lệnh bỏ chặn' logged run_printed 3
same T09-12d 'CSDL đang dùng mở lại được, chủ về lại vpm' 'da-doi f postgres:-1:postgres vpm:-1:vpm vpm_phuc_hoi:postgres' "$(db_state)"
unchanged T09-09h 'danh sách CSDL tạm bị cắt còn vpm không có HET thì không xóa gì' \
  1 "không tìm được CSDL tạm còn sót. $INTACT" with_fake leftovers-cut-no-het restore "$DUMP"
unchanged T09-09h 'danh sách CSDL tạm thiếu dấu kết thúc thì không xóa gì' \
  1 "không tìm được CSDL tạm còn sót. $INTACT" with_fake leftovers-no-het restore "$DUMP"
unchanged T09-09h 'danh sách CSDL tạm chứa tên vpm dù có HET thì không xóa CSDL tạm nào hay vpm' \
  1 "không tìm được CSDL tạm còn sót. $INTACT" with_fake leftovers-cut-het restore "$DUMP"
check T09-09h 'CSDL tạm còn sót thì vẫn phục hồi được' exits 0 "$RESTORED_MESSAGE" restore "$DUMP"
same T09-09h 'dữ liệu về lúc sao lưu, CSDL tạm không còn' "$RESTORED" "$(db_state)"
next_round T09-09h

# T09-13: chặn ghi vào CSDL cũ từ lúc đọc tài khoản tới lúc đổi tên; mã 1 thì phải nối lại được.
check T09-13a 'cấp quyền nối CSDL riêng cho một vai trò khác' logged sql_admin \
  'create role t9_noi login; grant connect on database vpm to t9_noi'
check T09-13a 'phục hồi được' exits 0 "$RESTORED_MESSAGE" with_fake write-late restore "$DUMP"
same T09-13a 'vai trò vpm ghi lúc bắt đầu đọc và sau khi đọc xong đều bị từ chối' 2 \
  "$(grep -cF 'too many connections for database' "$TMP/gia/write-late.out")"
OLD_DB=$(sql_as postgres postgres "select datname from pg_database where datname like 'vpm\\_truoc\\_%'")
same T09-13a 'CSDL cũ không có dữ liệu ghi xen' da-doi "$(sql_as postgres "$OLD_DB" 'select value from smoke.mark')"
same T09-13a 'CSDL mới chủ vpm và giới hạn đúng' "$RESTORED" "$(db_state)"
check T09-13b 'vai trò được cấp quyền nối riêng cũng không vào được CSDL cũ' \
  exits 2 'too many connections for database' sql_loud t9_noi "$OLD_DB" 'select 1'
next_round T09-13b
check T09-13b 'dọn vai trò thử' logged sql_as postgres postgres 'drop role t9_noi'
check T09-13l 'vai trò vpm thử mở lại kết nối trong lúc so thì bị từ chối, phục hồi vẫn mã 0' \
  exits 0 "$RESTORED_MESSAGE" with_fake vpm-reopen restore "$DUMP"
same T09-13l 'vpm bị từ chối vì không phải chủ CSDL' 2 \
  "$(grep -cF 'must be owner' "$TMP/gia/vpm-reopen.out")"
OLD_DB=$(sql_as postgres postgres "select datname from pg_database where datname like 'vpm\\_truoc\\_%'")
same T09-13l 'CSDL cũ không có dữ liệu ghi xen' da-doi "$(sql_as postgres "$OLD_DB" 'select value from smoke.mark')"
same T09-13l 'dữ liệu về lúc sao lưu, chủ từng CSDL đúng' "$RESTORED" "$(db_state)"
next_round T09-13l
check T09-13o 'có một tài khoản lệch' logged sql_private \
  "update \"user\" set must_change_password = true where username = 't9.khong-doi'"
check T09-13o 'phục hồi vẫn mã 0 dù vpm thử sửa CSDL tạm trong lúc so' \
  exits 0 "$RESTORED_MESSAGE" with_fake vpm-tamper-temp restore "$DUMP"
check T09-13o 'vpm nối vào CSDL tạm ngay trước câu thu hồi phiên bị từ chối vì không có quyền nối' \
  grep -qF 'permission denied for database' "$TMP/gia/vpm-tamper-temp.direct"
check T09-13o 'có quyền nối thì vẫn bị từ chối vì giới hạn 0' \
  grep -qF 'too many connections for database' "$TMP/gia/vpm-tamper-temp.limit"
check T09-13o 'vpm mở lại giới hạn CSDL tạm bị từ chối vì không phải chủ' \
  grep -qF 'must be owner' "$TMP/gia/vpm-tamper-temp.owner"
same T09-13o 'vai trò hiệu lực khi thu hồi phiên và khóa tài khoản là vpm' \
  'user:vpm user_session:vpm' \
  "$(sql_admin "select string_agg(distinct (tbl || ':' || role_name) collate \"C\", ' ' order by (tbl || ':' || role_name) collate \"C\") from smoke.t9_role_log")"
check T09-13o 'dọn trigger ghi vai trò' logged sql_admin \
  'drop trigger if exists t9_log_role_sess on user_session; drop trigger if exists t9_log_role_user on "user"; drop function if exists smoke.t9_log_role(); drop table if exists smoke.t9_role_log'
same T09-13o 'tài khoản lệch vẫn bị khóa trong bản phục hồi' t \
  "$(sql_private "select locked from \"user\" where username = 't9.khong-doi'")"
same T09-13o 'dữ liệu về lúc sao lưu, chủ và giới hạn đúng' "$RESTORED" "$(db_state)"
check T09-13o 'đưa tài khoản về như bản sao lưu cho các ca sau' logged eval 'empty_database && restore "$DUMP"'
next_round T09-13o
unchanged T09-13c 'giới hạn kết nối bị mở lại giữa chừng thì không đổi tên' \
  1 "không đổi được tên CSDL. $INTACT" with_fake reopened restore "$DUMP"
unchanged T09-13n 'chủ CSDL bị trả lại giữa chừng thì không đổi tên' \
  1 "không đổi được tên CSDL. $INTACT" with_fake reowned restore "$DUMP"
unchanged T09-13q 'giới hạn CSDL tạm bị mở lại ngay trước DOI thì không đổi tên' \
  1 "không đổi được tên CSDL. $INTACT" with_fake temp-reopened restore "$DUMP"
unchanged T09-13q 'chủ CSDL tạm bị đổi về vpm ngay trước DOI thì không đổi tên' \
  1 "không đổi được tên CSDL. $INTACT" with_fake temp-reowned restore "$DUMP"
unchanged T09-13k 'CSDL tạm bị thay bằng CSDL khác cùng tên thì không đổi tên' \
  1 "không đổi được tên CSDL. $INTACT" with_fake swapped restore "$DUMP"
unchanged T09-13j 'không ngắt được kết nối có từ trước thì không so, không đổi tên' \
  1 "còn kết nối tới CSDL đang dùng. $INTACT" with_fake held-alive restore "$DUMP"
check T09-13j 'đúng là đã có kết nối đó' test -e "$TMP/gia/held-alive.held"
next_round T09-13j
check T09-13i 'có kết nối từ trước thì ngắt rồi phục hồi được' \
  exits 0 "$RESTORED_MESSAGE" with_fake held restore "$DUMP"
check T09-13i 'đúng là đã có kết nối đó' test -e "$TMP/gia/held.held"
same T09-13i 'dữ liệu về lúc sao lưu' "$RESTORED" "$(db_state)"
# T12-18 xem cùng lần phục hồi đó từ phía `vpm_app`.
check T12-18a 'vpm_app đúng là đang có kết nối mở lúc bắt đầu chặn' test -e "$TMP/gia/held.app-held"
same T12-18a 'kết nối đó bị ngắt' 0 "$(cat "$TMP/gia/held.app-left")"
check T12-18b 'vpm_app không nối được trong lúc phục hồi' \
  grep -qF 'too many connections for database "vpm"' "$TMP/gia/held.app-again"
check T12-18c 'phục hồi xong thì vpm_app nối lại được' logged app_login 'select 1'
check T12-18d 'vpm_app không nối được vào CSDL tạm lúc vừa tạo' \
  grep -qF 'too many connections for database "vpm_phuc_hoi_' "$TMP/gia/held.temp-new"
same T12-18d 'lần thử sau đúng là lúc đã nạp xong' 1 "$(cat "$TMP/gia/held.temp-rows")"
check T12-18d 'nạp xong, chưa chặn thì vpm_app vẫn không nối được vào CSDL tạm' \
  grep -qF 'permission denied for database "vpm_phuc_hoi_' "$TMP/gia/held.temp-loaded"
next_round T09-13i
unchanged T09-13p 'không ngắt được kết nối có sẵn vào CSDL tạm thì không đổi tên' \
  1 "còn kết nối tới CSDL tạm. $INTACT" with_fake held-temp-alive restore "$DUMP"
check T09-13p 'đúng là đã có kết nối vào CSDL tạm' test -e "$TMP/gia/held-temp-alive.held"
check T09-13p 'kết nối có sẵn vào CSDL tạm bị ngắt rồi phục hồi được' \
  exits 0 "$RESTORED_MESSAGE" with_fake held-temp restore "$DUMP"
check T09-13p 'đúng là đã có kết nối vào CSDL tạm' test -e "$TMP/gia/held-temp.held"
same T09-13p 'dữ liệu về lúc sao lưu' "$RESTORED" "$(db_state)"
next_round T09-13p
check T09-13d 'có hai tài khoản lệch' logged sql_private \
  "update \"user\" set must_change_password = true where username in ('t9.khong-doi', 't9.phai-doi-mat-khau')"
unchanged T09-13d 'không khóa được tài khoản lệch thì không đổi tên' \
  1 "không khóa được tài khoản lệch. $INTACT" with_fake lock-fails restore "$DUMP"
unchanged T09-13g 'không kiểm được danh sách tài khoản thì không đổi tên' \
  1 "không kiểm được danh sách tài khoản. $INTACT" with_tool hong-awk restore "$DUMP"
CUT="không so được trọn vẹn hai danh sách tài khoản. $INTACT"
unchanged T09-14l 'kết quả so bị cắt cuối thì không đổi tên' 1 "$CUT" with_tool awk-cut restore "$DUMP"
unchanged T09-14n 'kết quả so mất một dòng ở giữa thì không đổi tên' 1 "$CUT" with_tool awk-mid restore "$DUMP"
unchanged T09-14p 'kết quả so có hai dòng HET liên tiếp thì không đổi tên' 1 "$CUT" with_tool awk-dup-het restore "$DUMP"
check T09-13d 'vai trò vpm nối lại được' logged sql 'select 1'
check T09-13d 'trả tài khoản về như cũ' logged sql_private \
  "update \"user\" set must_change_password = false where username in ('t9.khong-doi', 't9.phai-doi-mat-khau')"
next_round T09-14p

check T09-13e 'mất liên lạc sau khi chặn thì nói rõ là chưa xác nhận được' \
  exits 1 'CHƯA XÁC NHẬN ĐƯỢC là đã bỏ chặn kết nối tới CSDL đang dùng và đã xóa CSDL tạm' \
  with_fake dead-after-limit restore "$DUMP"
same T09-13e 'đúng là còn bị chặn, còn sót CSDL tạm' 'da-doi f postgres:-1:postgres vpm:0:postgres vpm_phuc_hoi:postgres' "$(db_state)"
check T09-13e 'chạy được các lệnh script in ra' logged run_printed 3
same T09-13e 'CSDL như trước khi phục hồi' "$CHANGED" "$(db_state)"
check T09-18c 'mất liên lạc khi gửi lệnh chặn thì báo lỗi' \
  exits 1 "không chặn được kết nối mới. $INTACT" with_fake late-limit restore "$DUMP"
check T09-18c 'đúng là đã gửi được lệnh chặn chạy muộn' test -e "$TMP/gia/late-limit.sent"
sleep 5
same T09-18c 'lệnh chặn đó không chạy muộn, CSDL như trước khi phục hồi' "$CHANGED" "$(db_state)"
check T09-18d 'mất liên lạc khi gửi lệnh tạo CSDL tạm thì báo lỗi' \
  exits 1 "không tạo được CSDL tạm. $INTACT" with_fake late-create restore "$DUMP"
check T09-18d 'đúng là đã gửi được lệnh tạo CSDL tạm chạy muộn' test -e "$TMP/gia/late-create.sent"
sleep 5
same T09-18d 'CSDL tạm không được tạo muộn' "$CHANGED" "$(db_state)"
next_round T09-18d
check T09-18e 'mất liên lạc khi gửi lệnh đổi tên thì báo lỗi' \
  exits 1 "không đổi được tên CSDL. $INTACT" with_fake late-rename restore "$DUMP"
check T09-18e 'đúng là đã gửi được lệnh đổi tên chạy muộn' test -e "$TMP/gia/late-rename.sent"
same T09-18e 'giao dịch đổi tên không chạy muộn, vpm vẫn là CSDL cũ' "$CHANGED" "$(db_state)"
next_round T09-18e

# after_kill <mã ca> <mô tả> <câu phải in> <lệnh...>: giả một lần phục hồi bị giết lúc đang chặn kết nối. Lần
# sau hỏng ở đâu thì cũng phải bỏ việc chặn đó.
after_kill() {
  local id=$1 label=$2 message=$3
  shift 3
  check "$id" "giả lần trước bị giết: $label" logged sql_admin "$BLOCK"
  check "$id" "lần sau hỏng: $label" exits 1 "$message" "$@"
  same "$id" "đã bỏ chặn, CSDL như trước: $label" "$CHANGED" "$(db_state)"
  next_round "$id"
}
echo 'không phải bản sao lưu' >"$BK/cat/rac.dump"
: >"$BK/cat/trong.dump"
after_kill T09-13f 'nạp hỏng' "phục hồi hỏng. $INTACT" restore "$BK/cat/duoi.dump"
after_kill T09-13h 'tệp không đọc được' "$UNREADABLE" restore "$BK/cat/rac.dump"
after_kill T09-16a 'thiếu đường dẫn tệp' 'cách dùng' "${DB_ENV[@]}" bash deploy/db-restore.sh
after_kill T09-16b 'không có tệp' 'không có tệp' restore "$BK/cat/khong-co.dump"
after_kill T09-16c 'tệp trống' 'trong.dump trống' restore "$BK/cat/trong.dump"
after_kill T09-16d 'thư mục có quyền khác' 'phải có quyền 700' restore "$BK/quyen-khac/a.dump"
after_kill T09-16e 'tệp của tài khoản khác' 'phải thuộc tài khoản đang chạy' restore "$TMP/chu-khac/a.dump"
after_kill T09-16f 'không tạo được tệp ghi lỗi' 'không tạo được tệp ghi lỗi' with_tool hong-mktemp restore "$DUMP"
check T09-13m 'giả lần trước để lại chủ postgres mà giới hạn -1' \
  logged sql_admin 'alter database vpm owner to postgres'
check T09-13m 'lần sau hỏng ở pha KIEM' exits 1 'không có tệp' restore "$BK/cat/khong-co.dump"
same T09-13m 'đã trả chủ về vpm và giữ giới hạn -1' "$CHANGED" "$(db_state)"
check T09-13m 'giả lần trước để lại chủ postgres với giới hạn 50' \
  logged sql_admin 'alter database vpm owner to postgres; alter database vpm connection limit 50'
check T09-13m 'lần sau hỏng ở pha KIEM vẫn trả chủ và giữ đúng giới hạn' \
  exits 1 'không có tệp' restore "$BK/cat/khong-co.dump"
same T09-13m 'chủ về vpm và giới hạn giữ nguyên 50' 'da-doi f postgres:-1:postgres vpm:50:vpm' "$(db_state)"
check T09-13m 'trả lại chủ và giới hạn -1 cho các ca sau' logged sql_admin \
  'alter database vpm owner to vpm; alter database vpm connection limit -1'
NO_HET_NOTE='Không thấy HET ở cuối dòng: chưa kết luận được, chạy lại lệnh xem.'
check T09-13r 'giả CSDL chủ postgres, giới hạn 50' logged sql_admin \
  'alter database vpm owner to postgres; alter database vpm connection limit 50'
check T09-13r 'đọc chủ hỏng ở pha KIEM thì mã 1' \
  exits 1 'không đọc được chủ của CSDL vpm' with_fake owner-fails restore "$DUMP"
check T09-13r 'dặn chạy lại nếu thiếu HET ở cuối dòng' grep -qxF "$NO_HET_NOTE" "$TMP/exits.log"
check T09-13r 'chạy lệnh script in ra' logged run_printed 2
same T09-13r 'chủ về vpm và giữ đúng giới hạn 50' 'da-doi f postgres:-1:postgres vpm:50:vpm' "$(db_state)"
check T09-13r 'trả lại giới hạn -1 cho các ca sau' logged sql_admin \
  'alter database vpm owner to vpm; alter database vpm connection limit -1'
unchanged T09-13s 'đọc giới hạn hỏng ở pha KIEM thì mã 1' \
  1 'không đọc được giới hạn kết nối của CSDL vpm' with_fake limit-fails restore "$DUMP"
check T09-13s 'dặn chạy lại nếu thiếu HET ở cuối dòng' grep -qxF "$NO_HET_NOTE" "$TMP/exits.log"
check T09-13s 'không có lệnh nào đặt -1 kèm trả chủ' \
  lacks 'owner to vpm.*connection limit -1|connection limit -1.*owner to vpm' "$TMP/exits.log"
check T09-13s 'có riêng lệnh mở giới hạn -1' \
  grep -qF "  docker compose exec postgres psql -U postgres -c 'alter database vpm connection limit -1'" "$TMP/exits.log"
check T09-13s 'có riêng lệnh trả chủ vpm' \
  grep -qF "  docker compose exec postgres psql -U postgres -c 'alter database vpm owner to vpm'" "$TMP/exits.log"
check T09-13t 'đặt giới hạn kết nối của CSDL cũ là 50' logged sql_admin \
  'alter database vpm connection limit 50'
check T09-13t 'phục hồi được' exits 0 "$RESTORED_MESSAGE" restore "$DUMP"
check T09-13t 'in nguyên dòng giới hạn kết nối 50 kèm HET' \
  grep -qxF 'Giới hạn kết nối của CSDL vpm: 50 HET' "$TMP/exits.log"
same T09-13t 'CSDL mới chủ vpm và giữ đúng giới hạn 50 của CSDL cũ' \
  "$MARK t postgres:-1:postgres vpm:50:vpm vpm_truoc:postgres" "$(db_state)"
check T09-13t 'trả lại giới hạn -1 cho các ca sau' logged sql_admin \
  'alter database vpm connection limit -1'
next_round T09-13t

# T09-06x (trùng mã 06u đã dùng cho phần khóa chính): trigger giữ locked = false trên bản sao lưu phải bị
# phát hiện bằng phép đọc lại trước khi đổi tên.
same T09-06x 'tài khoản thử đang mở trước khi sao lưu' 'f f' "$(sql_private \
  "select concat_ws(' ', locked, must_change_password) from \"user\" where username = 't9.khong-doi'")"
T06X_VER=$(sql_private "select version from \"user\" where username = 't9.khong-doi'")
check T09-06x 'tạo được trigger giữ mở tài khoản để sao lưu' logged sql '
  create function public.t9_giu_mo() returns trigger language plpgsql as $$
    begin
      new.locked := false;
      return new;
    end
  $$;
  create trigger t9_giu_mo before update on "user"
    for each row execute function public.t9_giu_mo()'
check T09-06x 'sao lưu được bản có trigger giữ mở tài khoản' logged backup "$BK/trigger-user"
TRIG_USER_DUMP=$(dump_path "$BK/trigger-user" cmd)
check T09-06x 'dọn ngay trigger khỏi CSDL đang dùng' logged sql \
  'drop trigger t9_giu_mo on "user"; drop function public.t9_giu_mo()'
check T09-06x 'tạo một tài khoản lệch' logged sql_private \
  "update \"user\" set must_change_password = true where username = 't9.khong-doi'"
unchanged T09-06x 'trigger giữ mở tài khoản lệch thì mã 1, CSDL cũ nguyên' \
  1 "không khóa được tài khoản lệch. $INTACT" restore "$TRIG_USER_DUMP"
check T09-06x 'không in câu bị khóa trong bản phục hồi khi không khóa được' \
  lacks 'bị khóa trong bản phục hồi' "$TMP/exits.log"
sql_as postgres vpm 'drop trigger if exists t9_giu_mo on "user"; drop function if exists public.t9_giu_mo()' >/dev/null 2>&1 || :
check T09-06x 'trả tài khoản thử về như cũ' logged sql_private \
  "update \"user\" set must_change_password = false, locked = false, version = $T06X_VER where username = 't9.khong-doi'"
check T09-06x 'dọn CSDL cũ nếu ca trên hỏng' logged drop_kept

# T09-06y: trigger mở khóa một tài khoản khác khi tài khoản lệch bị khóa. Phép đọc lại phải xét mọi tài khoản.
same T09-06y 'một tài khoản đang mở, một đang khóa trước khi sao lưu' 'f t' "$(sql_private \
  "select string_agg(locked::text::char(1), ' ' order by username desc) from \"user\" where username in ('t9.khong-doi', 't9.khoa-san')")"
T06Y_VER=$(sql_private "select version from \"user\" where username = 't9.khong-doi'")
check T09-06y 'tạo được trigger mở khóa tài khoản khác để sao lưu' logged sql_private '
  create function public.t9_mo_khac() returns trigger language plpgsql as $$
    begin
      if new.username = $u$t9.khong-doi$u$ and new.locked then
        update "user" set locked = false where username = $u$t9.khoa-san$u$;
      end if;
      return null;
    end
  $$;
  create trigger t9_mo_khac after update on "user"
    for each row execute function public.t9_mo_khac()'
check T09-06y 'sao lưu được bản có trigger mở khóa tài khoản khác' logged backup "$BK/trigger-other"
TRIG_OTHER_DUMP=$(dump_path "$BK/trigger-other" cmd)
check T09-06y 'dọn ngay trigger khỏi CSDL đang dùng' logged sql \
  'drop trigger t9_mo_khac on "user"; drop function public.t9_mo_khac()'
check T09-06y 'tạo một tài khoản lệch' logged sql_private \
  "update \"user\" set must_change_password = true where username = 't9.khong-doi'"
unchanged T09-06y 'tài khoản khác bị trigger mở khóa thì mã 1, CSDL cũ nguyên' \
  1 "không khóa được tài khoản lệch. $INTACT" restore "$TRIG_OTHER_DUMP"
check T09-06y 'không in id tài khoản nào' lacks '^  id ' "$TMP/exits.log"
sql_as postgres vpm 'drop trigger if exists t9_mo_khac on "user"; drop function if exists public.t9_mo_khac()' >/dev/null 2>&1 || :
check T09-06y 'trả tài khoản thử về như cũ' logged sql_private \
  "update \"user\" set must_change_password = false, locked = false, version = $T06Y_VER where username = 't9.khong-doi'"
check T09-06y 'tài khoản đang khóa vẫn khóa' logged sql_private \
  "update \"user\" set locked = true where username = 't9.khoa-san' and not locked"
check T09-06y 'dọn CSDL cũ nếu ca trên hỏng' logged drop_kept

# T09-06z: trigger vừa giữ mở tài khoản lệch, vừa sửa nó giống CSDL cũ, nên lần so lại không thấy nó nữa. Một
# tài khoản lệch khác vẫn bị khóa bình thường. Không được báo đã khóa cả hai.
check T09-06z 'tạo được trigger giữ mở và sửa giống CSDL cũ để sao lưu' logged sql_private '
  create function public.t9_giong_cu() returns trigger language plpgsql as $$
    begin
      if new.username = $u$t9.khong-doi$u$ and new.locked then
        new.locked := false;
        new.must_change_password := true;
      end if;
      return new;
    end
  $$;
  create trigger t9_giong_cu before update on "user"
    for each row execute function public.t9_giong_cu()'
check T09-06z 'sao lưu được bản có trigger này' logged backup "$BK/trigger-same"
TRIG_SAME_DUMP=$(dump_path "$BK/trigger-same" cmd)
check T09-06z 'dọn ngay trigger khỏi CSDL đang dùng' logged sql \
  'drop trigger t9_giong_cu on "user"; drop function public.t9_giong_cu()'
same T09-06z 'tạo được đúng hai tài khoản lệch' 2 "$(sql_private \
  "with doi as (update \"user\" set must_change_password = true
    where username in ('t9.khong-doi', 't9.nhom') and not must_change_password and not locked returning 1)
  select count(*) from doi")"
unchanged T09-06z 'tài khoản lệch không bị khóa dù lần so lại không thấy thì mã 1, CSDL cũ nguyên' \
  1 "không khóa được tài khoản lệch. $INTACT" restore "$TRIG_SAME_DUMP"
check T09-06z 'không in id tài khoản nào' lacks '^  id ' "$TMP/exits.log"
sql_as postgres vpm 'drop trigger if exists t9_giong_cu on "user"; drop function if exists public.t9_giong_cu()' >/dev/null 2>&1 || :
check T09-06z 'trả hai tài khoản thử về như cũ' logged sql_private \
  "update \"user\" set must_change_password = false, locked = false where username in ('t9.khong-doi', 't9.nhom')"
check T09-06z 'dọn CSDL cũ nếu ca trên hỏng' logged drop_kept

# T09-01j: trigger giữ phiên đăng nhập chưa thu hồi trong bản sao lưu phải bị phát hiện ở mọi nhánh.
check T09-01j 'mở lại phiên để sao lưu' logged sql_private 'update user_session set revoked_at = null'
check T09-01j 'có phiên chưa thu hồi trước khi sao lưu' test "$(sql "$OPEN_SESSIONS")" -gt 0
check T09-01j 'tạo được trigger giữ phiên mở để sao lưu' logged sql '
  create function public.t9_giu_phien() returns trigger language plpgsql as $$
    begin
      new.revoked_at := null;
      return new;
    end
  $$;
  create trigger t9_giu_phien before update on user_session
    for each row execute function public.t9_giu_phien()'
check T09-01j 'sao lưu được bản có trigger giữ phiên mở' logged backup "$BK/trigger-session"
TRIG_SESS_DUMP=$(dump_path "$BK/trigger-session" cmd)
check T09-01j 'dọn ngay trigger và thu hồi lại phiên ở CSDL đang dùng' logged sql \
  'drop trigger t9_giu_phien on user_session; drop function public.t9_giu_phien(); update user_session set revoked_at = now() where revoked_at is null'
T01J_VER=$(sql_private "select version from \"user\" where username = 't9.khong-doi'")
check T09-01j 'tạo thêm một tài khoản lệch' logged sql_private \
  "update \"user\" set must_change_password = true where username = 't9.khong-doi'"
unchanged T09-01j 'trigger giữ phiên mở thì mã 1, CSDL cũ nguyên' \
  1 "không thu hồi được phiên đăng nhập. $INTACT" restore "$TRIG_SESS_DUMP"
check T09-01j 'chưa thu hồi được phiên thì không in id tài khoản nào' lacks '^  id ' "$TMP/exits.log"
check T09-01j 'trả tài khoản thử về như cũ' logged sql_private \
  "update \"user\" set must_change_password = false, locked = false, version = $T01J_VER where username = 't9.khong-doi'"
sql_as postgres vpm 'drop trigger if exists t9_giu_phien on user_session; drop function if exists public.t9_giu_phien(); update user_session set revoked_at = now() where revoked_at is null' >/dev/null 2>&1 || :
check T09-01j 'dọn CSDL cũ nếu ca trên hỏng' logged drop_kept

# T09-08: hai CSDL khác cấu trúc, CSDL cũ trống, bản sao lưu trống.
check T09-08a 'đổi tên hai cột mà script cần' logged sql \
  'alter table "user" rename column locked_until to cot_cu; alter table role rename column code to cot_cu'
check T09-08d 'sao lưu được cấu trúc khác' logged backup "$BK/cu"
OTHER_DUMP=$(dump_path "$BK/cu" cmd)
check T09-08a 'CSDL cũ thiếu cột thì mã 3 và cảnh báo' exits 3 "$NOT_COMPARED" restore "$DUMP"
check T09-08a 'không khẳng định là đã so' lacks "$COMPARED" "$TMP/exits.log"
same T09-08a 'vẫn phục hồi xong' "$RESTORED" "$(db_state)"
accounts_as T09-08a 'không khóa ai' "$TMP/accounts.before"
check T09-08a 'dọn CSDL cũ' logged drop_kept
check T09-08d 'bản sao lưu thiếu cột thì mã 3 và cảnh báo' exits 3 "$NOT_COMPARED" restore "$OTHER_DUMP"
check T09-08e 'báo khi không đếm được quản trị' grep -qF 'không đếm được quản trị' "$TMP/exits.log"
same T09-08d 'vẫn phục hồi xong' 'da-doi f postgres:-1:postgres vpm:-1:vpm vpm_truoc:postgres' "$(db_state)"
accounts_as T09-08d 'không khóa ai' "$TMP/accounts.before"
check T09-08d 'dọn CSDL cũ' logged drop_kept

check T09-08b 'thay bằng CSDL trống như máy mới dựng' logged empty_database
check T09-08c 'sao lưu được CSDL trống' logged backup "$BK/trong"
EMPTY_DUMP=$(dump_path "$BK/trong" cmd)
unchanged T09-08c 'từ chối bản sao lưu của CSDL trống' \
  1 "không có bảng tài khoản. $INTACT" restore "$EMPTY_DUMP"
check T09-08b 'CSDL cũ trống thì mã 0, nói rõ là không so' \
  exits 0 'CSDL cũ chưa có bảng nào: không so, không khóa ai.' restore "$DUMP"
check T09-08b 'không khẳng định là đã so' lacks "$COMPARED" "$TMP/exits.log"
check T09-07b 'còn quản trị thì không báo hết quản trị' lacks "$NO_ADMIN" "$TMP/exits.log"
same T09-08b 'phục hồi xong' "$RESTORED" "$(db_state)"
accounts_as T09-08b 'không khóa ai' "$TMP/accounts.before"
check T09-08f 'dọn CSDL cũ' logged drop_kept
check T09-01j 'thay bằng CSDL trống cho nhánh không so' logged empty_database
unchanged T09-01j 'trigger giữ phiên mở ở nhánh CSDL cũ trống thì mã 1, CSDL cũ nguyên' \
  1 "không thu hồi được phiên đăng nhập. $INTACT" restore "$TRIG_SESS_DUMP"
sql_as postgres vpm 'drop trigger if exists t9_giu_phien on user_session; drop function if exists public.t9_giu_phien()' >/dev/null 2>&1 || :
check T09-01j 'dọn CSDL cũ nếu ca trên hỏng' logged drop_kept
check T09-08f 'thay bằng CSDL có dữ liệu nhưng mất bảng tài khoản' logged eval \
  'empty_database && sql "create table con_lai (id int)"'
check T09-08f 'mất bảng tài khoản thì mã 3 và cảnh báo' exits 3 "$NOT_COMPARED" restore "$DUMP"
same T09-08f 'vẫn phục hồi xong' "$RESTORED" "$(db_state)"
accounts_as T09-08f 'không khóa ai' "$TMP/accounts.before"
next_round T09-08f

# T09-15: API chạy thêm migration sau khi phục hồi thì có thể cấp lại quyền đã thu.
check T09-15b 'không cho đọc số migration' logged sql \
  'alter table drizzle.__drizzle_migrations rename to cot_cu'
check T09-15b 'không đọc được số migration thì mã 3' exits 3 'không đọc được số migration' restore "$DUMP"
same T09-15b 'CSDL mới chủ vpm và giới hạn đúng' "$RESTORED" "$(db_state)"
accounts_as T09-15b 'vẫn so được, không ai lệch nên không khóa ai' "$TMP/accounts.before"
next_round T09-15b
check T09-15a 'CSDL cũ có thêm một migration, và một tài khoản lệch' logged sql_private "
  insert into drizzle.__drizzle_migrations (hash, created_at) values ('t9', 9999999999999);
  update \"user\" set must_change_password = true where username = 't9.khong-doi'"
check T09-15a 'bản sao lưu thiếu một migration thì mã 3' exits 3 "$MORE_MIGRATIONS" restore "$DUMP"
same T09-15a 'CSDL mới chủ vpm và giới hạn đúng' "$RESTORED" "$(db_state)"
expect_locked <<<t9.khong-doi >"$TMP/accounts.want"
accounts_as T09-15a 'vẫn khóa đúng tài khoản lệch' "$TMP/accounts.want"
# T09-15c..g: khối bước 2 so quyền trong README, trích nguyên văn từ tệp nguồn.
check T09-15c 'tìm được khối so quyền trong README' eval 'readme_block "ROLES=" >"$TMP/so-quyen.sh"'
OLD_DB=$(sql_as postgres postgres "select datname from pg_database where datname like 'vpm\\_truoc\\_%'")
compare_roles() {
  sed "s/^OLD_DB=''\$/OLD_DB='$OLD_DB'/" "$TMP/so-quyen.sh" >"$TMP/so-quyen.run"
  TMPDIR="$TMP" "${DB_ENV[@]}" bash "$TMP/so-quyen.run"
}
SAME_ROLES='Quyền các vai trò giống nhau.'
SHORT_ROLES='đọc chưa trọn, chạy lại'
check T09-15c 'hai bên giống nhau thì khối bước 2 in câu giống nhau' exits 0 "$SAME_ROLES" compare_roles
check T09-15d 'cắt dòng cuối ở tệp cũ thì báo chưa trọn, mã khác 0' \
  exits 1 "$SHORT_ROLES" with_fake roles-cut-cu compare_roles
check T09-15d 'cắt dòng cuối ở tệp cũ không in câu giống nhau' lacks "$SAME_ROLES" "$TMP/exits.log"
check T09-15e 'cắt dòng cuối ở tệp mới thì báo chưa trọn, mã khác 0' \
  exits 1 "$SHORT_ROLES" with_fake roles-cut-moi compare_roles
check T09-15e 'cắt dòng cuối ở tệp mới không in câu giống nhau' lacks "$SAME_ROLES" "$TMP/exits.log"
check T09-15f 'cắt dòng cuối ở cả hai tệp thì báo chưa trọn, mã khác 0' \
  exits 1 "$SHORT_ROLES" with_fake roles-cut-both compare_roles
check T09-15f 'cắt dòng cuối ở cả hai tệp không in câu giống nhau' lacks "$SAME_ROLES" "$TMP/exits.log"
check T09-15g 'cắt một dòng quyền giữa ở một tệp thì báo chưa trọn, mã khác 0' \
  exits 1 "$SHORT_ROLES" with_fake roles-mid-cu compare_roles
check T09-15g 'cắt một dòng quyền giữa ở một tệp không in câu giống nhau' lacks "$SAME_ROLES" "$TMP/exits.log"
check T09-15g 'cắt một dòng quyền giữa ở cả hai tệp thì báo chưa trọn, mã khác 0' \
  exits 1 "$SHORT_ROLES" with_fake roles-mid-both compare_roles
check T09-15g 'cắt một dòng quyền giữa ở cả hai tệp không in câu giống nhau' lacks "$SAME_ROLES" "$TMP/exits.log"
# CSDL cũ bị xóa ngay ở next_round dưới đây nên không cần trả lại.
check T09-15h 'đổi được một quyền ở CSDL cũ, giữ nguyên số dòng' logged sql_as postgres "$OLD_DB" \
  "update role_permission set permission = 't9.quyen-la' where ctid = (select min(ctid) from role_permission)"
check T09-15h 'khác một quyền, cùng số dòng thì in chỗ khác, mã khác 0' exits 1 't9.quyen-la' compare_roles
check T09-15h 'khác một quyền thì không in câu giống nhau' lacks "$SAME_ROLES" "$TMP/exits.log"
next_round T09-15a

# T09-14: đọc tài khoản không trọn vẹn thì coi là không so được. Lần đầu cũng đưa tài khoản vừa bị khóa ở
# trên về như bản sao lưu, vì không so thì không khóa ai.
for fault in a:shape-fails o:shape-cut c:list-fails d:list-cut e:list-missing f:list-twice g:list-cut-new h:list-lost \
  i:list-total j:list-id k:list-noend; do
  id=T09-14${fault%%:*}
  fault=${fault#*:}
  check "$id" "đọc hỏng thì mã 3: $fault" exits 3 "$NOT_COMPARED" with_fake "$fault" restore "$DUMP"
  if [ "$id" = T09-14a ] || [ "$id" = T09-14o ]; then
    check "$id" "nêu đúng lý do không đọc được CSDL cũ: $fault" \
      grep -qF "$NOT_COMPARED (không đọc được CSDL cũ)" "$TMP/exits.log"
  fi
  check "$id" "không khẳng định là đã so: $fault" lacks "$COMPARED" "$TMP/exits.log"
  same "$id" "CSDL mới chủ vpm và giới hạn đúng: $fault" "$RESTORED" "$(db_state)"
  accounts_as "$id" "không khóa ai: $fault" "$TMP/accounts.before"
  next_round "$id"
done
to_full_disk_restore() { to_full_disk restore "$DUMP" 2>"$TMP/full.err"; }
check T09-14b 'không in được ra màn hình thì phục hồi vẫn là xong' to_full_disk_restore
same T09-14b 'dữ liệu về lúc sao lưu' "$RESTORED" "$(db_state)"
next_round T09-14b

check T09-07h 'quản trị duy nhất bị khóa tạm từ trước lúc sao lưu' logged sql_private \
  "update \"user\" set locked_until = now() + interval '1 day' where username = 'smoke.quantri'"
# T12-14b dùng chung lần sao lưu, phục hồi này: bản sao lưu không có quyền nào của `vpm_app`.
no_rights() { app_rights "$TMP/rights.now" && [ ! -s "$TMP/rights.now" ]; }
check T12-14b 'bỏ hết quyền của vpm_app trước lúc sao lưu' logged sql_admin 'drop owned by vpm_app'
check T12-14b 'đúng là không còn quyền nào' no_rights
TEMP_LOCK_STATE=$(db_state)
same T09-07h 'trạng thái trước lúc sao lưu đúng' "$CHANGED" "$TEMP_LOCK_STATE"
check T09-07h 'sao lưu được' logged backup "$BK/khoa-tam"
TEMP_LOCK_DUMP=$(dump_path "$BK/khoa-tam" cmd)
check T09-07h 'báo mọi quản trị đang bị khóa tạm' \
  exits 0 'mọi quản trị chưa khóa đều đang bị khóa tạm' restore "$TEMP_LOCK_DUMP"
same T09-07h 'CSDL mới chủ vpm và giới hạn đúng' "$TEMP_LOCK_STATE vpm_truoc:postgres" "$(db_state)"
check T12-14b 'phục hồi xong vpm_app cũng không có quyền nào' no_rights
check T12-14b 'vpm_app không đọc được bảng migration' \
  exits 1 'permission denied' app_login 'select count(*) from drizzle.__drizzle_migrations'
# Nguyên khối của README với PostgreSQL thật. Riêng `git checkout` là giả: mã đang mở đã đúng bản cần chạy.
check T12-14b 'điền được khối chạy api ở mục Phục hồi vì sự cố' \
  fill_block 'Phục hồi vì sự cố' 3 "$TMP/chay-api.sh" OLD=ma-cu OLD_VERSION="${VPM_VERSION:-local}"
check T12-14b 'chạy nguyên khối đó: migrate xong' \
  exits 0 'Database ready' with_tool gia-git run_block "$TMP/chay-api.sh"
check T12-14b 'khối đó không in bí mật' no_secret "$TMP/exits.log"
check_app_role T12-14b
same T12-14b 'xong khối thì api đang chạy và khỏe' 'running healthy' "$(state_of api)"
check T12-14b 'dừng api cho các ca sau' logged "${COMPOSE[@]}" stop api
check T09-07h 'bỏ khóa tạm' \
  logged sql_private "update \"user\" set locked_until = null where username = 'smoke.quantri'"
next_round T09-07h

# Lần phục hồi chính: T09-01, 05, 06, 07. Đưa mọi tài khoản về đúng như bản sao lưu trước: CSDL cũ trống
# thì script không khóa ai.
reset_accounts() {
  empty_database || return 1
  restore "$DUMP"
  case $? in 0 | 3) ;; *) return 1 ;; esac
}
check T09-06t 'đưa CSDL về như bản sao lưu' logged reset_accounts
next_round T09-06t
check T09-06t 'đổi được các tài khoản sau lúc sao lưu' logged change_accounts
check T09-06t 'đọc được tên tài khoản sau lúc đổi' names "$TMP/names"
rm -f "$BK"/chinh/loi-*
RESTORE_FROM=$SECONDS
check T09-01c 'phục hồi được' exits 0 "$RESTORED_MESSAGE" restore "$DUMP"
cp "$TMP/exits.log" "$TMP/main.log"
echo "T09-01c INFO phục hồi mất $((SECONDS - RESTORE_FROM)) giây"
same T09-01c 'dữ liệu về lúc sao lưu, bảng thêm không còn, CSDL cũ được giữ' "$RESTORED" "$(db_state)"
check_temp_oid_line() {
  local run_id real_oid
  run_id=$(sed -n '1s/^Mã lần chạy: //p' "$TMP/main.log") &&
    [[ $run_id =~ ^[0-9]{8}_[0-9]{6}_[0-9a-f]{8}$ ]] &&
    real_oid=$(sql_as postgres postgres "select oid from pg_database where datname = 'vpm'") &&
    [[ $real_oid =~ ^[0-9]+$ ]] &&
    grep -qxF "CSDL tạm: vpm_phuc_hoi_$run_id, OID $real_oid HET" "$TMP/main.log"
}
check T09-11f 'dòng CSDL tạm đúng dạng, đúng OID thật và có HET' check_temp_oid_line
only_files T09-01c 'xong thì thư mục chỉ còn bản sao lưu, không có tệp lỗi' "$BK/chinh" "${DUMP##*/}"
same T09-01i 'mọi phiên trong CSDL đã bị thu hồi' 0 "$(sql "$OPEN_SESSIONS")"
check_app_role T12-14a

# So nguyên đoạn script in ra, từ câu mở đầu danh sách tới hết. Sai thì chỉ in mã ca và số dòng lệch.
LIST_TITLE='Tài khoản khác với CSDL cũ, bị khóa trong bản phục hồi:'
sed -n "/^$LIST_TITLE\$/,\$p" "$TMP/main.log" >"$TMP/listed"
while IFS='|' read -r code name parts; do
  check "$code" 'đúng dòng của tài khoản này' grep -qxF "  id $(id_of "$name"): $parts" "$TMP/listed"
done <"$TMP/want"
not_listed() { # <tên>
  local id
  id=$(id_of "$1")
  [ -n "$id" ] && lacks "^  id $id: " "$TMP/listed"
}
check T09-06c 'khóa tạm đã hết hạn thì không bị báo' not_listed t9.khoa-tam-het
check T09-06p 'tài khoản không đổi thì không bị báo' not_listed t9.khong-doi
while IFS='|' read -r _ name parts; do
  printf '  id %s: %s\n' "$(id_of "$name")" "$parts"
done <"$TMP/want" | sort -t' ' -k4,4n >"$TMP/want.list"
OLD_NAME=vpm_truoc_$(sed -n '1s/^Mã lần chạy: //p' "$TMP/main.log")
{
  echo "$LIST_TITLE"
  cat "$TMP/want.list"
  printf '%s\n' "CẢNH BÁO: $NO_ADMIN." "$RESTORED_MESSAGE" "$COMPARED" \
    "CSDL cũ giữ ở $OLD_NAME, khi chắc chắn không cần nữa thì xóa bằng:" \
    "  docker compose exec postgres dropdb -U postgres $OLD_NAME"
} >"$TMP/want.all"
same_hidden T09-06t 'đúng nguyên đoạn từ danh sách tới hết, không thừa chữ nào' "$TMP/want.all" "$TMP/listed"

cut -d'|' -f2 "$TMP/want" | expect_locked >"$TMP/accounts.want"
accounts_as T09-06u 'đúng các tài khoản bị khóa, version chỉ tăng một khi vừa bị khóa' "$TMP/accounts.want"
# audit_want <tài khoản trước> <tài khoản sau>: mỗi người chuyển từ mở sang khóa phải có đúng một dòng này.
audit_want() {
  awk -F'|' 'NR == FNR { was[$1] = $2; next } was[$1] != $2 { print "user|" $1 "|locked|false|true|null|SYSTEM" }' "$1" "$2"
}
audit_want "$TMP/accounts.before" "$TMP/accounts.want" >"$TMP/audit.want"
check T09-06v 'đọc được nhật ký' audit_rows "$AUDIT_LAST" "$TMP/audit.now"
same_hidden T09-06v 'mỗi tài khoản vừa bị khóa đúng một dòng nhật ký, không có dòng khác' \
  "$TMP/audit.want" "$TMP/audit.now"
same T09-06w 'giờ sửa tài khoản là giờ ghi nhật ký, không ghi người sửa' t \
  "$(sql_private "select bool_and(u.updated_at = a.at and u.updated_by is null) from audit_log a join \"user\" u on u.id::text = a.entity_id where a.id > $AUDIT_LAST")"

same T09-05a 'CSDL vpm không còn thiết lập riêng' 0 \
  "$(sql_admin "select count(*) from pg_db_role_setting s join pg_database d on d.oid = s.setdatabase where d.datname = 'vpm'")"
check T09-05b 'câu lỗi cố ý bị từ chối' not quiet sql "select 'loi-co-y-t09'::int"
error_logged() { read_logs "$TMP/postgres.log" postgres && grep -qF loi-co-y-t09 "$TMP/postgres.log"; }
check T09-05b 'nhật ký postgres ghi lỗi trở lại' wait_until 10 error_logged

OLD_DB=$(sql_as postgres postgres "select datname from pg_database where datname like 'vpm\\_truoc\\_%'")
check T09-01d 'vai trò vpm không nối được vào CSDL cũ' \
  exits 2 'permission denied for database' sql_loud vpm "$OLD_DB" 'select 1'
check T09-01e 'vai trò vpm không xóa được CSDL cũ' \
  exits 1 'must be owner of database' sql_loud vpm vpm "drop database \"$OLD_DB\""
same T09-01c 'quản trị CSDL đọc được CSDL cũ' da-doi \
  "$(sql_as postgres "$OLD_DB" 'select value from smoke.mark')"

check T09-07a 'script báo không còn quản trị' grep -qF "$NO_ADMIN" "$TMP/main.log"
check T09-07c 'chỉ chạy api' logged "${UP[@]}" api
same T09-07c 'web và worker vẫn dừng' 'api postgres' \
  "$("${COMPOSE[@]}" ps --services --status running | LC_ALL=C sort | xargs)"
# Một quản trị khác đang mở, để ca T09-17 có người mà nhập nhầm id.
check T09-17h 'tạo được quản trị khác' create_admin smoke.khac
check T09-07c 'tạo được quản trị phục hồi khi web còn dừng' create_admin smoke.phuchoi
RESCUE_ID=$(sed -n 's/^Created ADMIN user .* (id=\([0-9]*\))\.$/\1/p' "$TMP/admin.log")
check T09-17h 'đọc được tên hai quản trị đó' names "$TMP/names"

# T09-17: khối "khóa mọi người trừ quản trị phục hồi" của README, chép đúng nguyên văn từ tệp nguồn.
check T09-17a 'tìm được khối lệnh trong README' eval 'readme_block "RESCUE_ID=" >"$TMP/khoa-het.sh"'
# lock_others <tên> <id>. In `HET-KHOI` để biết khối tự kết thúc đúng chỗ, không nuốt lệnh đứng sau.
lock_others() {
  { sed "s/^RESCUE=''\$/RESCUE='$1'/; s/^RESCUE_ID=''\$/RESCUE_ID='$2'/" "$TMP/khoa-het.sh" &&
    printf 'code=$?\necho HET-KHOI\nexit "$code"\n'; } >"$TMP/khoa-het.run"
  "${DB_ENV[@]}" bash "$TMP/khoa-het.run"
}
# Đưa các tài khoản của T09-17 về trạng thái ban đầu trước mỗi ca từ chối, để ca hỏng không lây sang ca sau.
reset_t17() {
  sql_private "
    update \"user\" set locked = false, locked_until = null
      where username in ('smoke.phuchoi', 'smoke.khac', 't9.khong-doi');
    update \"user\" set locked = true, locked_until = null
      where username = 'smoke.quantri'"
}
reject_lock_others() {
  local id=$1 label=$2
  shift 2
  unchanged "$id" "$label" 3 'không phải quản trị đang mở có tên đó' lock_others "$@"
  check "$id" "khối kết thúc đúng chỗ: $label" grep -qxF HET-KHOI "$TMP/exits.log"
}
check T09-17a 'đưa tài khoản về trạng thái ban đầu' logged reset_t17
same T09-17a 'chỉ sai ở id không có' 0 "$(sql_private 'select count(*) from "user" where id = 999999999')"
reject_lock_others T09-17a 'id không có thì báo lỗi' smoke.phuchoi 999999999
check T09-17b 'đưa tài khoản về trạng thái ban đầu' logged reset_t17
same T09-17b 'chỉ sai ở vai trò ADMIN' 'f f' "$(sql_private "
  select concat_ws(' ', u.locked, exists (
    select from user_role x join role r on r.id = x.role_id
    where x.user_id = u.id and r.code = 'ADMIN'))
  from \"user\" u
  where u.id = $(id_of t9.khong-doi) and u.username = 't9.khong-doi'
    and (u.locked_until is null or u.locked_until <= now())")"
reject_lock_others T09-17b 'người thường thì báo lỗi' t9.khong-doi "$(id_of t9.khong-doi)"
check T09-17c 'đưa tài khoản về trạng thái ban đầu' logged reset_t17
same T09-17c 'chỉ sai ở trạng thái đã khóa' 't t' "$(sql_private "
  select concat_ws(' ', u.locked, exists (
    select from user_role x join role r on r.id = x.role_id
    where x.user_id = u.id and r.code = 'ADMIN'))
  from \"user\" u
  where u.id = $(id_of smoke.quantri) and u.username = 'smoke.quantri'
    and (u.locked_until is null or u.locked_until <= now())")"
reject_lock_others T09-17c 'quản trị đang khóa thì báo lỗi' smoke.quantri "$(id_of smoke.quantri)"
check T09-17e 'đưa tài khoản về trạng thái ban đầu' logged reset_t17
same T09-17e 'chỉ sai ở tên không khớp id' 'f t' "$(sql_private "
  select concat_ws(' ', u.locked, exists (
    select from user_role x join role r on r.id = x.role_id
    where x.user_id = u.id and r.code = 'ADMIN'))
  from \"user\" u
  where u.id = $(id_of smoke.khac) and u.username <> 'smoke.phuchoi'
    and (u.locked_until is null or u.locked_until <= now())")"
reject_lock_others T09-17e 'nhầm id của quản trị khác đang mở thì báo lỗi' \
  smoke.phuchoi "$(id_of smoke.khac)"
check T09-17f 'đưa tài khoản về trạng thái ban đầu' logged reset_t17
same T09-17f 'chỉ sai ở tên không khớp id' 'f t' "$(sql_private "
  select concat_ws(' ', u.locked, exists (
    select from user_role x join role r on r.id = x.role_id
    where x.user_id = u.id and r.code = 'ADMIN'))
  from \"user\" u
  where u.id = $RESCUE_ID and u.username <> 'smoke.khac'
    and (u.locked_until is null or u.locked_until <= now())")"
reject_lock_others T09-17f 'nhầm tên của quản trị khác đang mở thì báo lỗi' smoke.khac "$RESCUE_ID"
temp_lock() { sql_private "update \"user\" set locked_until = $1 where username = 'smoke.phuchoi'"; }
check T09-17g 'đưa tài khoản về trạng thái ban đầu' logged reset_t17
check T09-17g 'quản trị phục hồi bị khóa tạm' logged temp_lock "now() + interval '1 day'"
same T09-17g 'chỉ sai ở đang bị khóa tạm' 'f t t' "$(sql_private "
  select concat_ws(' ', u.locked, u.locked_until > now(), exists (
    select from user_role x join role r on r.id = x.role_id
    where x.user_id = u.id and r.code = 'ADMIN'))
  from \"user\" u
  where u.id = $RESCUE_ID and u.username = 'smoke.phuchoi'")"
reject_lock_others T09-17g 'đang bị khóa tạm thì báo lỗi' smoke.phuchoi "$RESCUE_ID"
check T09-17i 'đưa tài khoản về trạng thái ban đầu trước ca locked_until trống' logged reset_t17
same T09-17i 'quản trị phục hồi có locked_until trống' t \
  "$(sql_private "select locked_until is null from \"user\" where id = $RESCUE_ID")"
check T09-17i 'locked_until trống thì khối chạy xong' exits 0 COMMIT lock_others smoke.phuchoi "$RESCUE_ID"
check T09-17g 'đưa tài khoản về trạng thái ban đầu trước ca thành công' logged reset_t17
check T09-17g 'lần khóa tạm đã hết hạn' logged temp_lock "now() - interval '1 second'"
check T09-17d 'đặt người sửa cũ và giờ cũ trước lúc khóa' logged sql_private \
  "update \"user\" set updated_by = id, updated_at = now() - interval '1 minute' where not locked and id <> $RESCUE_ID"
LOCK_FROM=$(sql 'select now()')
check T09-17d 'lấy được giờ trước lúc khóa' test -n "$LOCK_FROM"
check T09-17d 'đọc được tài khoản trước lúc khóa' accounts "$TMP/open.before"
awk -F'|' -v OFS='|' -v keep="$RESCUE_ID" '$2 == "f" && $1 != keep { $2 = "t"; $3++ } { print }' \
  "$TMP/open.before" >"$TMP/open.want"
audit_want "$TMP/open.before" "$TMP/open.want" >"$TMP/audit.want"
AUDIT_LAST=$(sql 'select max(id) from audit_log')
check T09-17d 'đúng tên, đúng id thì chạy xong' exits 0 COMMIT lock_others smoke.phuchoi "$RESCUE_ID"
accounts_as T09-17d 'chỉ còn quản trị phục hồi đang mở, version chỉ tăng khi vừa bị khóa' "$TMP/open.want"
check T09-17d 'đọc được nhật ký' audit_rows "$AUDIT_LAST" "$TMP/audit.now"
same_hidden T09-17d 'mỗi người vừa bị khóa đúng một dòng nhật ký, không có dòng khác' \
  "$TMP/audit.want" "$TMP/audit.now"
same T09-17d 'giờ nhật ký khớp giờ sửa, không còn người sửa cũ, không trước lúc bắt đầu khối' 0 \
  "$(sql_private "
    select count(*)
    from audit_log a left join \"user\" u on u.id::text = a.entity_id
    where a.id > $AUDIT_LAST
      and (u.id is null or a.at is distinct from u.updated_at or u.updated_by is not null or a.at < '$LOCK_FROM'::timestamptz)")"

UP_FROM=$(now)
check T09-01f 'chạy lại mọi dịch vụ' logged "${UP[@]}"
check T09-01f 'web nhận kết nối trở lại' wait_until 30 site_up "$BASE_URL/"
check T09-01f 'tiến trình nền chạy lại được' wait_until 60 worker_started "$UP_FROM"
same T09-01f 'API khỏe sau khi phục hồi' 200 "$(fetch health "$BASE_URL/api/v1/health")"

same T09-07d 'quản trị cũ bị từ chối đăng nhập' '401 ACCOUNT_DISABLED' \
  "$(login smoke.quantri) $(grep -o ACCOUNT_DISABLED "$TMP/smoke.quantri.b" | head -1)"
same T09-07e 'quản trị phục hồi đăng nhập được' 200 "$(login smoke.phuchoi)"
NEW_PASSWORD="Smoke!$(openssl rand -hex 16)"
keep_secret "$NEW_PASSWORD"
printf '%s' "$NEW_PASSWORD" | private_file "$TMP/new.password"
jq -n --rawfile current_password "$TMP/smoke.phuchoi.password" --rawfile new_password "$TMP/new.password" \
  '{current_password: $current_password, new_password: $new_password}' | private_file "$TMP/password.json"
same T09-07e 'đổi được mật khẩu tạm' 204 \
  "$(write_api smoke.phuchoi POST /auth/password "$TMP/password.json")"
ADMIN_ID=$(id_of smoke.quantri)
same T09-07f 'đọc được quản trị cũ' 200 \
  "$(fetch user "$BASE_URL/api/v1/users/$ADMIN_ID" -b "$TMP/smoke.phuchoi.cookies")"
jq '{full_name, email, phone, locale, role_codes: .roles, station_ids, all_stations, team_id, customer_id,
  locked: false, base_version: .version}' "$TMP/user.b" >"$TMP/unlock.json"
same T09-07f 'mở khóa được quản trị cũ' 200 \
  "$(write_api smoke.phuchoi PUT "/users/$ADMIN_ID" "$TMP/unlock.json")"
# Tài khoản đã mở khóa mà phiên cũ vẫn bị từ chối thì đúng là do phiên đã bị thu hồi.
same T09-01g 'tài khoản của phiên cũ đang mở khóa' f \
  "$(sql_private "select locked from \"user\" where username = 'smoke.quantri'")"
same T09-01g 'phiên có trước lúc sao lưu bị từ chối' 401 "$(session_code phien-cu)"
same T09-07g 'quản trị cũ đăng nhập lại được' 200 "$(login smoke.quantri)"

check T09-01h 'xóa được CSDL cũ bằng dropdb như lệnh đã in' logged drop_kept
same T09-01h 'không để lại CSDL nào' 'postgres:-1:postgres vpm:-1:vpm' "$(databases)"
fi

# --- T06-08: thiếu biến bắt buộc --------------------------------------------------------------------

# Mọi biến mà `compose.yaml` dùng, kể cả biến tùy chọn, không như COMPOSE_VARS chỉ có biến bắt buộc. Bỏ dòng chú thích.
used_vars() {
  sed '/^ *#/d' deploy/compose.yaml | LC_ALL=C grep -oE '\$\{?[A-Za-z_][A-Za-z0-9_]*' | tr -d '${' | LC_ALL=C sort -u
}
same T06-08 'rút được mọi biến mà compose.yaml dùng' 'APP_DATABASE_URL
APP_DB_PASSWORD
APP_ORIGIN
COOKIE_SECURE
DATABASE_URL
DATA_KEYS
DATA_KEY_CURRENT
DB_PASSWORD
EMAIL_SYSTEM_SENDERS
HTTPS_PORT
HTTP_PORT
LOGIN_RATE_LIMIT_PER_MIN
POSTGRES_PASSWORD
S3_ACCESS_KEY_ID
S3_BUCKET
S3_ENDPOINT
S3_FORCE_PATH_STYLE
S3_REGION
S3_SECRET_ACCESS_KEY
SITE_ADDRESS
VPM_VERSION' "$(used_vars)"
USED_VARS=$(used_vars | paste -sd '|')
# Tệp chỉ nêu đúng một tên biến và không kèm giá trị bí mật.
names_only() { [ "$(grep -owE "$USED_VARS" "$1" | sort -u)" = "$2" ] && no_secret "$1"; }
# compose_names <tệp> <TÊN>: tệp đúng một dòng, cả dòng đúng dạng lỗi của Compose và nêu đúng tên đó:
#   error while interpolating <đường dẫn>: required variable <TÊN> is missing a value[: <lý do>]
# Dạng này theo mã compose-go: `${TÊN:?}` không ghi lý do thì không có phần cuối. Đường dẫn là chỗ dùng biến, nên tên ở đó
# có thể khác. Compose đọc cả khối chung `x-server`, gặp chỗ nào trước thì nêu chỗ đó. Lý do không được nêu tên khác.
compose_names() {
  local where='(services\.(postgres|migrate|api|worker|web)|x-server)\.environment\.[A-Z0-9_]+' line named
  no_secret "$1" && [ "$(grep -c '' "$1")" = 1 ] && line=$(cat "$1") || return 1
  [[ $line =~ ^"error while interpolating "$where": required variable $2 is missing a value"(": "(.+))?$ ]] || return 1
  named=$(grep -owE "$USED_VARS" <<<"${BASH_REMATCH[4]}" | sort -u)
  [ -z "$named" ] || [ "$named" = "$2" ]
}

# Tự kiểm bằng dòng viết sẵn, biến đang thiếu là APP_DATABASE_URL.
says() { # <đạt|không đạt> <dòng>
  local want=()
  [ "$1" = 'đạt' ] || want=(not)
  printf '%s\n' "$2" >"$TMP/says.log"
  check T06-08 "tự kiểm: \`$2\` thì $1" "${want[@]}" compose_names "$TMP/says.log" APP_DATABASE_URL
}
AT='error while interpolating'
MISSING=': required variable APP_DATABASE_URL is missing a value'
for where in services.{postgres,migrate,api,worker,web} x-server; do
  says 'đạt' "$AT $where.environment.DATABASE_URL$MISSING"
done
says 'đạt' "$AT x-server.environment.DATABASE_URL$MISSING: xem README"
says 'đạt' "$AT x-server.environment.DATABASE_URL$MISSING: điền APP_DATABASE_URL"
# Đường dẫn lạ.
for wrong in config.POSTGRES_PASSWORD services.la.environment.POSTGRES_PASSWORD \
  config.services.api.environment.POSTGRES_PASSWORD services.api.POSTGRES_PASSWORD POSTGRES_PASSWORD \
  x-server.environment.POSTGRES_PASSWORD.DATABASE_URL \
  {services.api,x-server}.environment. servicesXapi.environment.POSTGRES_PASSWORD \
  {services.api,x-server}Xenvironment.POSTGRES_PASSWORD {services.api,x-server}.environmentXPOSTGRES_PASSWORD; do
  says 'không đạt' "$AT $wrong$MISSING"
done
# Đường dẫn đúng, sai phần ngay sau.
for wrong in '' ' ' ': ' ': extra ' ': extra: required variable ' ' required variable ' ': required variable'; do
  says 'không đạt' "$AT x-server.environment.POSTGRES_PASSWORD${wrong}APP_DATABASE_URL is missing a value"
done
says 'không đạt' "$AT x-server.environment.DATABASE_URL: required variable POSTGRES_PASSWORD is missing a value"
# Thừa chữ ở đầu, ở cuối, thiếu phần cuối.
says 'không đạt' "loi: $AT x-server.environment.DATABASE_URL$MISSING"
says 'không đạt' "$AT x-server.environment.DATABASE_URL$MISSING roi"
says 'không đạt' "$AT x-server.environment.DATABASE_URL$MISSING: "
says 'không đạt' "$AT x-server.environment.DATABASE_URL: required variable APP_DATABASE_URL"
# Lý do nêu tên khác, dù tên đó nằm trong một đường dẫn hợp lệ.
for wrong in POSTGRES_PASSWORD config.POSTGRES_PASSWORD {x-server,services.api}.environment.POSTGRES_PASSWORD \
  'APP_DATABASE_URL, POSTGRES_PASSWORD' 'điền S3_REGION' 'APP_DATABASE_URL, S3_REGION'; do
  says 'không đạt' "$AT services.api.environment.DATABASE_URL$MISSING: $wrong"
done
printf '%s\n' "$AT x-server.environment.DATABASE_URL$MISSING: xem README" 'dòng khác' >"$TMP/says.log"
check T06-08 'tự kiểm: thừa một dòng thì không đạt' not compose_names "$TMP/says.log" APP_DATABASE_URL
echo "$AT services.api.environment.DATABASE_URL$MISSING: $(env_value DB_PASSWORD)" >"$TMP/says.log"
check T06-08 'tự kiểm: có giá trị bí mật thì không đạt' not compose_names "$TMP/says.log" APP_DATABASE_URL

for name in "${COMPOSE_VARS[@]}"; do
  grep -v "^$name=" "$ENV_FILE" >"$TMP/missing.env"
  docker compose -p vpm-smoke --env-file "$TMP/missing.env" -f deploy/compose.yaml config -q \
    >"$TMP/missing.log" 2>&1
  check T06-08 "compose dừng khi thiếu $name" test $? -ne 0
  check T06-08 "compose nêu đúng tên $name" compose_names "$TMP/missing.log" "$name"
  check T06-08 "compose không lộ giá trị khi thiếu $name" no_secret "$TMP/missing.log"
done
run_without() { # <tệp chạy> <biến bỏ đi>
  local base=$TMP/$1.$2
  grep -v "^$2=" "$ENV_FILE" >"$base.env"
  timeout 45 docker run --rm --name "vpm-smoke-$1-$2" --network none --read-only \
    --env-file "$base.env" "$SERVER_IMAGE" node "apps/api/dist/$1.js" >"$base.log" 2>&1
  echo $? >"$base.code"
  docker rm -f "vpm-smoke-$1-$2" >/dev/null 2>&1
}
for entry in main worker; do
  RUNS=()
  for name in "${SERVER_VARS[@]}"; do
    run_without "$entry" "$name" &
    RUNS+=($!)
  done
  wait "${RUNS[@]}"
  for name in "${SERVER_VARS[@]}"; do
    # Mã 1: tự thoát vì cấu hình. Mã khác (124: hết giờ, 125: Docker lỗi) là hỏng.
    same T06-08 "$entry.js thoát mã 1 khi thiếu $name" 1 "$(cat "$TMP/$entry.$name.code")"
    check T06-08 "$entry.js nêu đúng tên $name, không lộ giá trị" \
      names_only "$TMP/$entry.$name.log" "$name"
  done
done

# --- T06-04 (tiếp): chạy HTTPS bằng chứng chỉ nội bộ của Caddy ------------------------------------

WEB_ONLY=("${COMPOSE[@]}" up -d --no-build --no-deps web)
check T06-04 'chuyển web sang HTTPS' logged env SITE_ADDRESS=https://localhost "${WEB_ONLY[@]}"
check T06-04 'HTTPS chạy được' wait_until 30 site_up "https://localhost:$HTTPS_PORT/" -k
same T06-04 'chạy HTTPS thì có Strict-Transport-Security' max-age=31536000 \
  "$(header_of site Strict-Transport-Security)"
check_headers site 'HTTPS /'
check T06-04 'chuyển web về HTTP' logged "${WEB_ONLY[@]}"
check T06-04 'HTTP chạy lại được' wait_until 30 site_up "$BASE_URL/"

check_logs_have_no_secret 'cuối cùng'

if [ "$FAILED" -ne 0 ]; then
  echo 'KẾT QUẢ: CHƯA ĐẠT'
  exit 1
fi
echo 'KẾT QUẢ: ĐẠT'
