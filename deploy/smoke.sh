#!/usr/bin/env bash
# Kiểm gói triển khai sau khi dựng (Task 06 đợt 2.3). In từng dòng `T06-xx PASS/FAIL`, chạy hết các ca
# rồi mới thoát mã 1 nếu có ca hỏng. Chạy thế nào thì xem job `docker` ở .github/workflows/ci.yml.
#
#   bash deploy/smoke.sh <tệp biến môi trường>
#
# Script tạo tài khoản quản trị, dừng và dựng lại mọi dịch vụ, nên chỉ làm việc với project
# `vpm-smoke`, không đụng được vào bản chạy thật (project `vpm`). Không in giá trị bí mật.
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
COMPOSE_VARS=("${SERVER_VARS[@]}" POSTGRES_PASSWORD DB_PASSWORD SITE_ADDRESS)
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

# In giá trị để dò lỗi: có bí mật thì ẩn, dài thì cắt. grep trả 1 là chắc chắn không có.
show() {
  grep -qFf "$TMP/secrets" <<<"$1"
  if [ $? -eq 1 ]; then printf '%s' "${1:0:300}"; else printf '(ẩn)'; fi
}

# same <mã ca> <mô tả> <mong đợi> <nhận được>
same() {
  check "$1" "$2" test "$3" = "$4"
  [ "$3" = "$4" ] || printf '    mong đợi: %s\n    nhận được: %s\n' "$(show "$3")" "$(show "$4")"
}

quiet() { "$@" >/dev/null 2>&1; }
not() { ! "$@"; }

# logged <lệnh...>: hỏng thì in vài dòng cuối của lệnh.
logged() {
  "$@" >"$TMP/cmd.log" 2>&1 && return 0
  printf '    %s\n' "$(show "$(tail -n 5 "$TMP/cmd.log")")"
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
# refuses <câu phải báo> <lệnh...>: lệnh hỏng, và hỏng đúng vì lý do đó.
refuses() {
  local message=$1
  shift
  "$@" >"$TMP/refused.log" 2>&1 && return 1
  grep -qF -e "$message" "$TMP/refused.log"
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

# sql_as <vai trò> <CSDL> <câu lệnh>
sql_as() { "${COMPOSE[@]}" exec -T postgres psql -U "$1" -d "$2" -v ON_ERROR_STOP=1 -Atqc "$3"; }
sql() { sql_as vpm vpm "$1"; }
sql_admin() { sql_as postgres vpm "$1"; }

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

for name in POSTGRES_PASSWORD DB_PASSWORD S3_ACCESS_KEY_ID S3_SECRET_ACCESS_KEY; do
  env_value "$name"
done >"$TMP/secrets"
env_value DATA_KEYS | sed 's/^[0-9]*://' >>"$TMP/secrets"
if [ "$(grep -c . "$TMP/secrets")" != 5 ]; then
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

# --- T06-05, T06-09, T06-11, T06-12: từng container ------------------------------------------------

check T06-05 'nhật ký tiến trình nền có "VPM worker started"' \
  wait_until 60 worker_started 1970-01-01T00:00:00Z
same T06-05 'hàng đợi có trong schema pgboss' 'email.process email.process.dead' \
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

# API vừa trả lời thì còn giữ kết nối. Lệnh psql ở đây đi qua socket nên không có client_addr.
fetch health "$BASE_URL/api/v1/health" >/dev/null
same T06-12 'API và tiến trình nền nối CSDL bằng vai trò không có quyền quản trị' \
  'vpm super=f createdb=f createrole=f replication=f bypassrls=f' \
  "$(sql_admin "select distinct format('%s super=%s createdb=%s createrole=%s replication=%s bypassrls=%s', r.rolname, r.rolsuper, r.rolcreatedb, r.rolcreaterole, r.rolreplication, r.rolbypassrls) from pg_stat_activity a join pg_roles r on r.oid = a.usesysid where a.client_addr is not null")"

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

# --- T06-13: sao lưu rồi phục hồi, đúng lệnh ở deploy/README.md -------------------------------------

DB_ENV=(env COMPOSE_PROJECT_NAME=vpm-smoke COMPOSE_FILE=deploy/compose.yaml
  COMPOSE_ENV_FILES="$ENV_FILE" VPM_VERSION="${VPM_VERSION:-local}")
BACKUPS=$TMP/sao-luu
backup() { "${DB_ENV[@]}" bash deploy/db-backup.sh "$BACKUPS"; }
restore() { "${DB_ENV[@]}" bash deploy/db-restore.sh "$1"; }
# Lần hỏng để lại tệp lỗi `loi-*`; mọi thứ khác trong thư mục phải nguyên.
fingerprint() { (cd "$BACKUPS" && ls -A --ignore='loi-*' && sha256sum -- *.dump); }
mark_value() { sql 'select value from smoke.mark'; }
kept_databases() { sql_admin "select count(*) from pg_database where datname like 'vpm_truoc_%'"; }

# Một tài khoản đang đăng nhập lúc sao lưu. API vừa dựng lại nên giới hạn đăng nhập đếm lại từ đầu.
create_admin() {
  "${COMPOSE[@]}" exec -T api node apps/api/dist/cli/create-admin.js \
    --username smoke.phien --full-name 'Kiem phien' >"$TMP/admin.log" 2>&1
}
check T06-13 'tạo được tài khoản để giữ phiên' create_admin
PASSWORD=$(sed -n 's/^Temporary password (shown once): //p' "$TMP/admin.log")
if [ -n "$PASSWORD" ]; then
  [ "${GITHUB_ACTIONS:-}" != true ] || echo "::add-mask::$PASSWORD"
  echo "$PASSWORD" >>"$TMP/secrets"
fi
jq -n --arg password "$PASSWORD" '{username: "smoke.phien", password: $password}' >"$TMP/login.json"
same T06-13 'đăng nhập được' 200 "$(fetch login "$BASE_URL/api/v1/auth/login" -c "$TMP/cookies" \
  -H 'Content-Type: application/json' --data "@$TMP/login.json")"
same T06-13 'phiên dùng được trước lúc sao lưu' 200 "$(fetch me "$BASE_URL/api/v1/me" -b "$TMP/cookies")"

check T06-13 'dừng web, api, worker' logged "${COMPOSE[@]}" stop web api worker

# Bản sao lưu luôn phục hồi hỏng: `a_dong` nạp trước `z_cho_phep` nên không qua được CHECK. PostgreSQL
# báo lỗi kèm cả dòng dữ liệu; dòng đó không được ra màn hình hay nhật ký dịch vụ.
FAKE_SECRET=bi-mat-gia-$RANDOM$RANDOM$RANDOM
echo "$FAKE_SECRET" >>"$TMP/secrets"
check T06-13 'tạo được dữ liệu không phục hồi được' sql "
  create table smoke.z_cho_phep (value text);
  insert into smoke.z_cho_phep values ('$FAKE_SECRET');
  create function smoke.cho_phep(text) returns boolean language sql
    as 'select exists (select from smoke.z_cho_phep where value = \$1)';
  create table smoke.a_dong (value text check (smoke.cho_phep(value)));
  insert into smoke.a_dong values ('$FAKE_SECRET')"
check T06-13 'sao lưu được dữ liệu đó' logged backup
BAD_DUMP=$(tail -n 1 "$TMP/cmd.log")
check T06-13 'phục hồi hỏng thì báo lỗi' refuses 'phục hồi hỏng' restore "$BAD_DUMP"
check T06-13 'lỗi phục hồi không in dữ liệu ra màn hình' no_secret "$TMP/refused.log"
check T06-13 'đọc được nhật ký CSDL' read_logs "$TMP/postgres.log" postgres
check T06-13 'nhật ký CSDL không có dữ liệu của dòng lỗi' no_secret "$TMP/postgres.log"
# Tệp lỗi có dòng dữ liệu, chứng tỏ hai phép kiểm trên có thứ để bắt.
check T06-13 'chi tiết nằm ở tệp lỗi' grep -qF "$FAKE_SECRET" "$BACKUPS"/loi-phuc-hoi.*
same T06-13 'chỉ chủ tệp đọc được tệp lỗi' 600 "$(stat -c %a "$BACKUPS"/loi-phuc-hoi.*)"
check T06-13 'dọn được dữ liệu đó' sql \
  'drop table smoke.a_dong; drop function smoke.cho_phep(text); drop table smoke.z_cho_phep'
rm -f "$BACKUPS"/loi-phuc-hoi.*

check T06-13 'sao lưu được' logged backup
DUMP=$(tail -n 1 "$TMP/cmd.log")
same T06-13 'chỉ chủ tệp đọc được bản sao lưu' '700 600' \
  "$(stat -c %a "$BACKUPS") $(stat -c %a "$DUMP")"
LOCKED_ID=$(sql "select min(id) from \"user\" where username <> 'smoke.phien'")
check T06-13 'đổi dữ liệu và khóa một tài khoản sau lúc sao lưu' sql "
  update smoke.mark set value = 'da-doi';
  create table smoke.them (id int);
  update \"user\" set locked = true where id = $LOCKED_ID"

# Đồng hồ giả để tên của lần sao lưu này trùng với một tệp đã có.
mkdir "$TMP/bin"
printf '#!/bin/sh\necho 20260101-000000\n' >"$TMP/bin/date"
chmod 755 "$TMP/bin/date"
echo 'bản đã có' >"$BACKUPS/vpm-20260101-000000-${VPM_VERSION:-local}.dump"
SAVED=$(fingerprint)
check T06-13 'đọc được các bản đã có để so' test $? -eq 0
backup_same_name() { PATH="$TMP/bin:$PATH" backup; }
check T06-13 'trùng tên thì báo lỗi' refuses 'không đặt được tên' backup_same_name
same T06-13 'trùng tên thì không ghi đè' "$SAVED" "$(fingerprint)"

BUSY='đang có lần sao lưu hoặc phục hồi khác'
exec 8<deploy/compose.yaml
check T06-13 'giữ được khóa' flock -n 8
check T06-13 'đang có lần khác chạy thì không sao lưu' refuses "$BUSY" backup
check T06-13 'đang có lần khác chạy thì không phục hồi' refuses "$BUSY" restore "$DUMP"
exec 8<&-
same T06-13 'bị khóa thì các bản sao lưu vẫn nguyên' "$SAVED" "$(fingerprint)"
same T06-13 'bị khóa thì CSDL vẫn nguyên' 'da-doi 0' "$(mark_value) $(kept_databases)"

check T06-13 'dừng CSDL để sao lưu hỏng' logged "${COMPOSE[@]}" stop postgres
check T06-13 'sao lưu hỏng thì báo lỗi' refuses 'pg_dump hỏng' backup
same T06-13 'sao lưu hỏng không đụng tới bản đã có' "$SAVED" "$(fingerprint)"

head -c $(($(stat -c %s "$DUMP") / 2)) "$DUMP" >"$TMP/cut.dump"
check T06-13 'từ chối tệp sao lưu bị cắt' refuses 'CSDL đang dùng vẫn nguyên' restore "$TMP/cut.dump"
same T06-13 'phục hồi hỏng thì CSDL đang dùng vẫn nguyên' 'da-doi 0' "$(mark_value) $(kept_databases)"

check T06-13 'phục hồi được' logged restore "$DUMP"
same T06-13 'in đúng id tài khoản khác với CSDL cũ' "id $LOCKED_ID: khóa" \
  "$(sed -n 's/^  \(id .*\)/\1/p' "$TMP/cmd.log")"
check T06-13 'phục hồi xong không để lại tệp lỗi' not quiet compgen -G "$BACKUPS/loi-phuc-hoi.*"
same T06-13 'dữ liệu về đúng lúc sao lưu' "$MARK t" \
  "$(mark_value) $(sql "select to_regclass('smoke.them') is null")"
same T06-13 'CSDL cũ được giữ lại' 1 "$(kept_databases)"
OLD_DB=$(sql_admin "select datname from pg_database where datname like 'vpm_truoc_%'")
check T06-13 'vai trò vpm không nối được vào CSDL giữ lại' \
  refuses 'permission denied for database' sql_as vpm "$OLD_DB" 'select 1'
check T06-13 'vai trò vpm không xóa được CSDL giữ lại' \
  refuses 'must be owner of database' sql "drop database \"$OLD_DB\""
same T06-13 'quản trị đọc được CSDL giữ lại' da-doi \
  "$(sql_as postgres "$OLD_DB" 'select value from smoke.mark')"

UP_FROM=$(now)
check T06-13 'chạy lại mọi dịch vụ' logged "${UP[@]}"
check T06-13 'web nhận kết nối trở lại' wait_until 30 site_up "$BASE_URL/"
check T06-13 'tiến trình nền chạy lại được' wait_until 60 worker_started "$UP_FROM"
same T06-13 'API khỏe sau khi phục hồi' 200 "$(fetch health "$BASE_URL/api/v1/health")"
same T06-13 'phiên có trước lúc sao lưu bị từ chối' 401 \
  "$(fetch me "$BASE_URL/api/v1/me" -b "$TMP/cookies")"
check T06-13 'từ chối phục hồi khi dịch vụ đang chạy' \
  refuses 'phải dừng web, api, worker' restore "$DUMP"
same T06-13 'lần bị từ chối không đổi gì' "$MARK 1" "$(mark_value) $(kept_databases)"
check T06-13 'xóa được CSDL giữ lại bằng dropdb như lệnh đã in' \
  logged "${COMPOSE[@]}" exec -T postgres dropdb -U postgres "$OLD_DB"
same T06-13 'không còn CSDL giữ lại' 0 "$(kept_databases)"

# --- T06-08: thiếu biến bắt buộc --------------------------------------------------------------------

ALL_VARS=$(IFS='|' && echo "${COMPOSE_VARS[*]}")
# Tệp chỉ nêu đúng một tên biến và không kèm giá trị bí mật.
names_only() { [ "$(grep -owE "$ALL_VARS" "$1" | sort -u)" = "$2" ] && no_secret "$1"; }

for name in "${COMPOSE_VARS[@]}"; do
  grep -v "^$name=" "$ENV_FILE" >"$TMP/missing.env"
  docker compose -p vpm-smoke --env-file "$TMP/missing.env" -f deploy/compose.yaml config -q \
    >"$TMP/missing.log" 2>&1
  check T06-08 "compose dừng khi thiếu $name" test $? -ne 0
  check T06-08 "compose nêu đúng tên $name, không lộ giá trị" names_only "$TMP/missing.log" "$name"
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
