#!/usr/bin/env bash
# Kiểm gói triển khai sau khi dựng (Task 06, 09a đợt 2.3). In từng dòng `T06-xx PASS/FAIL`, chạy hết các
# ca rồi mới thoát mã 1 nếu có ca hỏng. Chạy thế nào thì xem job `docker` ở .github/workflows/ci.yml.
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

# keep_secret <giá trị>: từ đây giá trị này không được có trong đầu ra nào.
keep_secret() {
  echo "$1" >>"$TMP/secrets"
  [ "${GITHUB_ACTIONS:-}" != true ] || echo "::add-mask::$1"
}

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
# exits <mã thoát> <câu phải in> <lệnh...>: đúng mã, và in đúng câu đó. Đầu ra ở `exits.log`.
exits() {
  local expected=$1 message=$2 code
  shift 2
  "$@" >"$TMP/exits.log" 2>&1
  code=$?
  [ "$code" = "$expected" ] && grep -qF -e "$message" "$TMP/exits.log" && return 0
  printf '    thoát mã %s, dòng cuối: %s\n' "$code" "$(show "$(tail -n 1 "$TMP/exits.log")")"
  return 1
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

# --- T09: sao lưu, phục hồi CSDL --------------------------------------------------------------------

# Biến đặt như ở deploy/README.md. Mỗi phần của một ca có mã con riêng.
DB_ENV=(env COMPOSE_PROJECT_NAME=vpm-smoke COMPOSE_FILE=deploy/compose.yaml COMPOSE_ENV_FILES="$ENV_FILE")
backup() { "${DB_ENV[@]}" bash deploy/db-backup.sh "$1"; }
restore() { "${DB_ENV[@]}" bash deploy/db-restore.sh "$1"; }
INTACT='CSDL đang dùng vẫn nguyên'
RESTORED_MESSAGE='Đã phục hồi. Mọi phiên đăng nhập đã bị thu hồi.'
UNKNOWN='không rõ đã đổi tên CSDL chưa'
MUST_STOP='phải dừng web, api, worker trước'
NO_ADMIN='không còn quản trị nào đăng nhập được, tạo quản trị phục hồi trước khi mở web'
mkdir -m 700 "$TMP"/{chinh,cu,trong,hong,cat,trung-ten,khong-ro,ban-khac,gia,gio-gia}
echo 'không phải bản sao lưu' >"$TMP/rac.dump"

# Tên mọi CSDL; phần giờ trong tên CSDL cũ được bỏ đi.
databases() {
  sql_as postgres postgres "select string_agg(regexp_replace(datname, '^vpm_truoc_[0-9_]+\$', 'vpm_truoc'), ' ' order by datname) from pg_database where not datistemplate"
}
# Dữ liệu mồi, bảng `smoke.them` có vắng mặt không, rồi tới các CSDL.
db_state() {
  echo "$(sql 'select value from smoke.mark') $(sql "select to_regclass('smoke.them') is null") $(databases)"
}
accounts_state() {
  sql "select string_agg(concat_ws(':', username, locked, version), ' ' order by username collate \"C\") from \"user\" where username like 't9.%'"
}
change_data() { sql "update smoke.mark set value = 'da-doi'; create table if not exists smoke.them (id int)"; }
CHANGED='da-doi f postgres vpm'
RESTORED="$MARK t postgres vpm vpm_truoc"
drop_kept() {
  local names name
  names=$(sql_as postgres postgres "select datname from pg_database where datname like 'vpm\\_truoc\\_%'") || return 1
  for name in $names; do
    "${COMPOSE[@]}" exec -T postgres dropdb -U postgres "$name" || return 1
  done
}
# next_round <mã ca>: dọn CSDL cũ, đổi dữ liệu để lần phục hồi sau có thứ để đưa về.
next_round() {
  check "$1" 'dọn CSDL cũ và đổi lại dữ liệu cho ca sau' logged drop_kept
  check "$1" 'đổi được dữ liệu' logged change_data
}

# `docker` giả: biến FAKE chọn chỗ hỏng, mọi lệnh khác chuyển cho docker thật.
REAL_DOCKER=$(command -v docker)
export REAL_DOCKER
cat >"$TMP/gia/docker" <<'FAKE_DOCKER'
#!/usr/bin/env bash
state=$(dirname "$0")/$FAKE
[ ! -e "$state.down" ] || exit 1
case "$FAKE:$*" in
  restarting:'inspect '*) echo restarting && exit ;;
  inspect-fails:'inspect '*) exit 1 ;;
  ps-fails:'compose ps '*) exit 1 ;;
  no-container:'compose ps '*) exit ;;
  short-dump:*' pg_dump '*) "$REAL_DOCKER" "$@" | head -c -200 && exit ;;
  # Máy chủ đã đổi tên xong mà lệnh báo hỏng; `lost-all` thì sau đó mất luôn kết nối.
  lost-reply:*'alter database vpm rename to '*) "$REAL_DOCKER" "$@"; exit 1 ;;
  lost-all:*'alter database vpm rename to '*) "$REAL_DOCKER" "$@"; touch "$state.down"; exit 1 ;;
  # Mất kết nối trước khi lệnh đổi tên tới máy chủ.
  down:*'alter database vpm rename to '*) touch "$state.down"; exit 1 ;;
  # Lệnh đổi tên tới muộn: xong sau khi script đã hỏi lại, ngay trước khi script xóa CSDL tạm.
  late:*'alter database vpm rename to '*) printf '%s' "${!#}" >"$state.sql"; exit 1 ;;
  late:*'drop database '*)
    [ ! -e "$state.sql" ] ||
      "$REAL_DOCKER" compose exec -T postgres psql -U postgres -d postgres -Atqc "$(cat "$state.sql")"
    ;;
esac
exec "$REAL_DOCKER" "$@"
FAKE_DOCKER
# Đồng hồ giả, để tên trùng với tên đã có.
cat >"$TMP/gio-gia/date" <<'FAKE_DATE'
#!/bin/sh
case $1 in
  *_*) echo 20260101_000000 ;;
  *) echo 20260101-000000 ;;
esac
FAKE_DATE
chmod 700 "$TMP/gia/docker" "$TMP/gio-gia/date"
with_fake() { # <chỗ hỏng> <lệnh...>
  local FAKE=$1
  shift
  export FAKE
  PATH="$TMP/gia:$PATH" "$@"
}
with_fake_date() { PATH="$TMP/gio-gia:$PATH" "$@"; }

# Tài khoản quản trị duy nhất chưa khóa, đang đăng nhập lúc sao lưu. API vừa dựng lại ở T06-07 nên giới
# hạn đăng nhập đếm lại từ đầu.
create_admin() { # <tên đăng nhập>: mật khẩu tạm nằm ở tệp <tên đăng nhập>.password
  "${COMPOSE[@]}" exec -T api node apps/api/dist/cli/create-admin.js \
    --username "$1" --full-name 'Kiem phuc hoi' >"$TMP/admin.log" 2>&1
  local code=$? password
  password=$(sed -n 's/^Temporary password (shown once): //p' "$TMP/admin.log")
  [ -z "$password" ] || keep_secret "$password"
  printf '%s' "$password" >"$TMP/$1.password"
  [ "$code" -eq 0 ] && [ -n "$password" ]
}
# login <tên đăng nhập>: in mã HTTP. Cookie, phản hồi nằm ở tệp mang tên đăng nhập.
login() {
  jq -n --arg username "$1" --rawfile password "$TMP/$1.password" \
    '{username: $username, password: $password}' >"$TMP/login.json"
  fetch "$1" "$BASE_URL/api/v1/auth/login" -c "$TMP/$1.cookies" \
    -H 'Content-Type: application/json' --data "@$TMP/login.json"
}
# write_api <tên đăng nhập> <phương thức> <đường dẫn> <tệp JSON>: in mã HTTP.
write_api() {
  fetch write "$BASE_URL/api/v1$3" -X "$2" -b "$TMP/$1.cookies" -H 'Content-Type: application/json' \
    -H "X-CSRF-Token: $(jq -r .user.csrf_token "$TMP/$1.b")" --data "@$4"
}
session_code() { fetch me "$BASE_URL/api/v1/me" -b "$TMP/$1.cookies"; }

check T09-07a 'tạo được quản trị' create_admin smoke.quantri
same T09-01a 'đăng nhập được trước lúc sao lưu' 200 "$(login smoke.quantri)"
same T09-01a 'phiên dùng được trước lúc sao lưu' 200 "$(session_code smoke.quantri)"
check T09-07a 'khóa mọi quản trị khác' logged sql \
  "update \"user\" set locked = true where username <> 'smoke.quantri'"

# T09-06: mỗi tài khoản đổi đúng một thứ sau lúc sao lưu, tên tài khoản nói thứ đó. Vai trò T9_VAI_TRO,
# T9_KHAC có cùng bộ quyền (trống), nên đổi vai trò chỉ thấy được qua mã vai trò.
check T09-06t 'tạo được các tài khoản thử' logged sql "
  insert into customer (name, register_address, created_at, updated_at)
    select 't9.' || n, 'x', now(), now() from generate_series(1, 2) n;
  insert into branch (customer_id, name, created_at, updated_at)
    select id, 't9.chi-nhanh', now(), now() from customer where name = 't9.1';
  insert into station (name, type, created_at, updated_at)
    select 't9.' || n, 'OPT', now(), now() from generate_series(1, 3) n;
  insert into role (code, name_vi, name_en, created_at, updated_at)
    select code, 'x', 'x', now(), now() from unnest(array['T9_VAI_TRO', 'T9_KHAC', 'T9_QUYEN']) code;
  insert into role_permission (role_id, permission, created_at, updated_at)
    select id, 'team.view', now(), now() from role where code = 'T9_QUYEN';
  insert into \"user\" (username, full_name, password_hash, created_at, updated_at)
    select 't9.' || name, 'x', 'x', now(), now() from unnest(array['khoa', 'khoa-tam', 'khoa-tam-het',
      'mat-khau', 'phai-doi-mat-khau', 'vai-tro', 'quyen', 'moi-tram', 'tram', 'tram-con', 'khach-hang',
      'chi-nhanh', 'nhom', 'truong-nhom', 'khoa-san', 'khong-doi', 'chi-ban-sao', 'hai-phan']) name;
  update \"user\" set locked = true where username = 't9.khoa-san';
  update \"user\" set updated_by = id where username = 't9.khoa';
  insert into user_role (user_id, role_id, created_at, updated_at)
    select u.id, r.id, now(), now() from \"user\" u, role r
    where (u.username, r.code) in
      (('t9.vai-tro', 'T9_VAI_TRO'), ('t9.quyen', 'T9_QUYEN'), ('t9.khong-doi', 'T9_KHAC'));
  insert into user_station (user_id, station_id, created_at, updated_at)
    select u.id, s.id, now(), now() from \"user\" u, station s
    where (u.username, s.name) in (('t9.tram', 't9.1'), ('t9.tram-con', 't9.2'));
  update \"user\" set customer_id = (select id from customer where name = 't9.1')
    where username in ('t9.khach-hang', 't9.chi-nhanh');
  insert into user_branch (user_id, branch_id, created_at, updated_at)
    select u.id, b.id, now(), now() from \"user\" u, branch b
    where u.username = 't9.chi-nhanh' and b.name = 't9.chi-nhanh';
  insert into team (station_id, name, lead_user_id, created_at, updated_at)
    select s.id, 't9.nhom', u.id, now(), now() from station s, \"user\" u
    where s.name = 't9.3' and u.username = 't9.khong-doi';
  update \"user\" set team_id = (select id from team where name = 't9.nhom') where username = 't9.nhom'"
change_accounts() {
  sql "
  update \"user\" set locked = true where username = 't9.khoa';
  update \"user\" set locked_until = now() + interval '1 day' where username = 't9.khoa-tam';
  update \"user\" set locked_until = now() - interval '1 second' where username = 't9.khoa-tam-het';
  update \"user\" set password_hash = 'y' where username in ('t9.mat-khau', 't9.hai-phan');
  update \"user\" set must_change_password = true where username = 't9.phai-doi-mat-khau';
  update user_role set role_id = (select id from role where code = 'T9_KHAC')
    where user_id = (select id from \"user\" where username = 't9.vai-tro');
  delete from role_permission where role_id = (select id from role where code = 'T9_QUYEN');
  update \"user\" set all_stations = true where username in ('t9.moi-tram', 't9.hai-phan');
  delete from user_station where user_id = (select id from \"user\" where username = 't9.tram');
  insert into station (parent_id, name, type, created_at, updated_at)
    select id, 't9.con', 'BRANCH', now(), now() from station where name = 't9.2';
  update \"user\" set customer_id = (select id from customer where name = 't9.2')
    where username = 't9.khach-hang';
  delete from user_branch where user_id = (select id from \"user\" where username = 't9.chi-nhanh');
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

# T09-09: mỗi lần chỉ một dịch vụ còn chạy. Tệp đưa vào không phục hồi được, nên bỏ phép kiểm dịch vụ thì
# script báo câu khác chứ không đổi CSDL.
ONE_SERVICE=("${COMPOSE[@]}" up -d --no-build --no-deps --wait)
check T09-09e 'chỉ còn worker chạy' logged "${COMPOSE[@]}" stop web api
check T09-09e 'từ chối khi worker đang chạy' exits 1 "$MUST_STOP" restore "$TMP/rac.dump"
check T09-09a 'chỉ còn api chạy' logged eval '"${COMPOSE[@]}" stop worker && "${ONE_SERVICE[@]}" api'
check T09-09a 'từ chối khi api đang chạy' exits 1 "$MUST_STOP" restore "$TMP/rac.dump"
check T09-09b 'tạm ngưng api' logged "${COMPOSE[@]}" pause api
check T09-09b 'từ chối khi api đang tạm ngưng' exits 1 "$MUST_STOP" restore "$TMP/rac.dump"
check T09-09b 'cho api chạy tiếp' logged "${COMPOSE[@]}" unpause api
check T09-09d 'chỉ còn web chạy' logged eval '"${COMPOSE[@]}" stop api && "${ONE_SERVICE[@]}" web'
check T09-09d 'từ chối khi web đang chạy' exits 1 "$MUST_STOP" restore "$TMP/rac.dump"
check T09-09d 'dừng web' logged "${COMPOSE[@]}" stop web
check T09-09c 'từ chối khi dịch vụ đang khởi động lại' \
  exits 1 "$MUST_STOP" with_fake restarting restore "$TMP/rac.dump"
check T09-09f 'từ chối khi không đọc được trạng thái' \
  exits 1 'không hỏi được trạng thái dịch vụ' with_fake inspect-fails restore "$TMP/rac.dump"
check T09-09g 'từ chối khi không hỏi được danh sách container' \
  exits 1 'không hỏi được trạng thái dịch vụ' with_fake ps-fails restore "$TMP/rac.dump"
same T09-09i 'các lần bị từ chối không đổi CSDL' 'postgres vpm' "$(databases)"

# T09-10, và bản sao lưu chính: `api` đang dừng, VPM_VERSION của phiên khác bản đang chạy.
ACCOUNTS=$(accounts_state)
AUDIT_LAST=$(sql 'select max(id) from audit_log')
BACKUP_FROM=$SECONDS
check T09-01b 'sao lưu được' exits 0 "$TMP/chinh/vpm-" env VPM_VERSION=ban-khac "${DB_ENV[@]}" \
  bash deploy/db-backup.sh "$TMP/chinh"
DUMP=$(tail -n 1 "$TMP/exits.log")
echo "T09-01b INFO sao lưu mất $((SECONDS - BACKUP_FROM)) giây, tệp $(stat -c %s "$DUMP") byte"
same T09-01b 'dòng cuối là đường dẫn, thư mục chỉ có đúng tệp đó' "${DUMP##*/}" "$(ls -A "$TMP/chinh")"
same T09-10h 'tên tệp có giờ và phiên bản của container đang dừng' "vpm-GIỜ-${VPM_VERSION:-local}.dump" \
  "$(sed -E 's/^vpm-[0-9]{8}-[0-9]{6}-/vpm-GIỜ-/' <<<"${DUMP##*/}")"
same T09-10b 'chỉ chủ tệp đọc được bản sao lưu' 600 "$(stat -c %a "$DUMP")"
check T09-10a 'sao lưu vào thư mục chưa có' logged backup "$TMP/moi"
same T09-10a 'chỉ chủ thư mục vào được thư mục mới' 700 "$(stat -c %a "$TMP/moi")"
mkdir -m 755 "$TMP/quyen-khac"
check T09-10c 'từ chối thư mục có quyền khác' exits 1 'phải có quyền 700' backup "$TMP/quyen-khac"
same T09-10c 'không đổi quyền, không ghi gì vào thư mục đó' '755 ' \
  "$(stat -c %a "$TMP/quyen-khac") $(ls -A "$TMP/quyen-khac")"
check T09-10d 'sao lưu nêu tên COMPOSE_FILE khi thiếu' exits 1 'thiếu biến COMPOSE_FILE,' \
  "${DB_ENV[@]}" COMPOSE_FILE= bash deploy/db-backup.sh "$TMP/khong-tao"
check T09-10e 'sao lưu nêu tên COMPOSE_ENV_FILES khi thiếu' exits 1 'thiếu biến COMPOSE_ENV_FILES,' \
  "${DB_ENV[@]}" COMPOSE_ENV_FILES= bash deploy/db-backup.sh "$TMP/khong-tao"
check T09-10f 'phục hồi nêu tên COMPOSE_FILE khi thiếu' exits 1 'thiếu biến COMPOSE_FILE,' \
  "${DB_ENV[@]}" COMPOSE_FILE= bash deploy/db-restore.sh "$TMP/rac.dump"
check T09-10g 'phục hồi nêu tên COMPOSE_ENV_FILES khi thiếu' exits 1 'thiếu biến COMPOSE_ENV_FILES,' \
  "${DB_ENV[@]}" COMPOSE_ENV_FILES= bash deploy/db-restore.sh "$TMP/rac.dump"
check T09-10i 'không có container api thì vẫn sao lưu được' logged with_fake no-container backup "$TMP/khong-ro"
check T09-10i 'tên tệp ghi khong-ro' quiet compgen -G "$TMP/khong-ro/vpm-*-khong-ro.dump"

# T09-03: một bản mã khác của cùng bản cài, chỉ chung tệp biến môi trường.
cp -r deploy "$TMP/ban-khac/"
ln -s "$ENV_FILE" "$TMP/lien-ket.env"
BUSY='đang có lần sao lưu hoặc phục hồi khác'
other_backup() { "${DB_ENV[@]}" bash "$TMP/ban-khac/deploy/db-backup.sh" "$1"; }
other_restore() { "${DB_ENV[@]}" COMPOSE_ENV_FILES="$1" bash "$TMP/ban-khac/deploy/db-restore.sh" "$TMP/rac.dump"; }
exec 8<"$(dirname "$ENV_FILE")"
check T09-03a 'giữ được khóa' flock -n 8
check T09-03a 'đang khóa thì bản mã khác không sao lưu' exits 1 "$BUSY" other_backup "$TMP/bi-khoa"
check T09-03a 'bị khóa thì chưa tạo thư mục, tệp nào' not test -e "$TMP/bi-khoa"
check T09-03b 'đang khóa thì bản mã khác không phục hồi' exits 1 "$BUSY" other_restore "$ENV_FILE"
check T09-03c 'đường dẫn qua liên kết vẫn chung khóa' exits 1 "$BUSY" other_restore "$TMP/lien-ket.env"
check T09-03d 'nhiều tệp biến môi trường thì khóa theo tệp đầu' \
  exits 1 "$BUSY" other_restore "$ENV_FILE,$TMP/lien-ket.env"
exec 8<&-
check T09-03e 'thả khóa thì sao lưu được' logged other_backup "$TMP/bi-khoa"
check T09-03f 'thả khóa thì phục hồi đi tiếp tới bước đọc tệp' \
  exits 1 'tệp sao lưu không đọc được' other_restore "$ENV_FILE"

# T09-02: hỏng thì CSDL và mọi bản sao lưu đã có giữ nguyên từng byte. Lần hỏng để lại tệp `loi-*`.
fingerprint() { (cd "$1" && ls -A --ignore='loi-*' && sha256sum -- *.dump); }
check T09-02a 'đổi dữ liệu sau lúc sao lưu' logged change_data
SAVED=$(fingerprint "$TMP/chinh")
check T09-02b 'đọc được các bản đã có để so' test -n "$SAVED"
check T09-02b 'dừng CSDL' logged "${COMPOSE[@]}" stop postgres
check T09-02b 'CSDL dừng thì sao lưu báo lỗi' exits 1 'pg_dump hỏng' backup "$TMP/chinh"
same T09-02b 'không đụng tới bản đã có, không để lại tệp tạm' "$SAVED" "$(fingerprint "$TMP/chinh")"
head -c $(($(stat -c %s "$DUMP") / 2)) "$DUMP" >"$TMP/cat/nua.dump"
check T09-02a 'từ chối tệp bị cắt nửa' exits 1 "$INTACT" restore "$TMP/cat/nua.dump"
same T09-02a 'tệp bị cắt thì CSDL giữ nguyên, không sót CSDL tạm' "$CHANGED" "$(db_state)"
echo 'bản đã có' >"$TMP/trung-ten/vpm-20260101-000000-${VPM_VERSION:-local}.dump"
SAVED=$(fingerprint "$TMP/trung-ten")
check T09-02c 'trùng tên thì báo lỗi' exits 1 'không đặt được tên' with_fake_date backup "$TMP/trung-ten"
same T09-02c 'trùng tên thì không ghi đè, không để lại tệp tạm' "$SAVED" "$(fingerprint "$TMP/trung-ten")"
check T09-02d 'pg_dump báo xong mà thiếu dữ liệu thì báo lỗi' \
  exits 1 'không đọc lại được trọn vẹn' with_fake short-dump backup "$TMP/cat"
same T09-02d 'không có tệp nào mang tên thật' nua.dump "$(ls -A --ignore='loi-*' "$TMP/cat")"

# T09-04: hai bản sao lưu luôn nạp hỏng, vì `a_dong` nạp trước `z_cho_phep`. Bản đầu có dữ liệu ở phần
# DETAIL, bản sau có dữ liệu ngay trong câu lỗi chính.
check_bad_dump() { # <mã: màn hình> <mã: nhật ký> <mã: tệp lỗi> <giá trị giả> <nhánh khi chưa có z_cho_phep>
  local dump
  keep_secret "$4"
  check "$1" 'tạo được dữ liệu không phục hồi được' logged sql "
    create table smoke.z_cho_phep (value int);
    insert into smoke.z_cho_phep values (1);
    create function smoke.cho_phep(value text) returns boolean language plpgsql as '
      begin
        if exists (select from smoke.z_cho_phep) then return true; end if;
        return $5;
      end';
    create table smoke.a_dong (value text check (smoke.cho_phep(value)));
    insert into smoke.a_dong values ('$4')"
  rm -f "$TMP"/hong/*
  check "$1" 'sao lưu được dữ liệu đó' logged backup "$TMP/hong"
  dump=$(tail -n 1 "$TMP/cmd.log")
  check "$1" 'dọn được dữ liệu đó' logged sql \
    'drop table smoke.a_dong; drop function smoke.cho_phep(text); drop table smoke.z_cho_phep'
  check "$1" 'nạp hỏng thì báo lỗi' exits 1 "phục hồi hỏng, $INTACT" restore "$dump"
  check "$1" 'màn hình không có dữ liệu' no_secret "$TMP/exits.log"
  check "$2" 'đọc được nhật ký postgres' read_logs "$TMP/postgres.log" postgres
  check "$2" 'nhật ký postgres không có dữ liệu' no_secret "$TMP/postgres.log"
  # Tệp lỗi có dữ liệu, chứng tỏ hai phép kiểm trên có thứ để bắt.
  check "$3" 'chi tiết nằm ở tệp lỗi' quiet grep -F -e "$4" "$TMP"/hong/loi-phuc-hoi.*
  same "$3" 'chỉ chủ tệp đọc được tệp lỗi' 600 "$(stat -c %a "$TMP"/hong/loi-phuc-hoi.*)"
}
check_bad_dump T09-04a T09-04b T09-04c "bi-mat-gia-$RANDOM$RANDOM$RANDOM" false
check_bad_dump T09-04d T09-04e T09-04f "bi-mat-gia-$RANDOM$RANDOM$RANDOM" 'value::int > 0'
same T09-04a 'nạp hỏng thì CSDL giữ nguyên, không sót CSDL tạm' "$CHANGED" "$(db_state)"

# T09-11, T09-12: lệnh đổi tên báo hỏng.
check T09-11b 'tạo CSDL trùng tên với CSDL cũ sẽ được giữ' \
  logged sql_as postgres postgres 'create database vpm_truoc_20260101_000000'
check T09-11b 'trùng tên thì báo lỗi' \
  exits 1 "không đổi được tên CSDL, $INTACT" with_fake_date restore "$DUMP"
same T09-11b 'trùng tên thì CSDL giữ nguyên, không sót CSDL tạm' "$CHANGED vpm_truoc" "$(db_state)"
next_round T09-11b

check T09-12b 'mất kết nối trước khi đổi tên thì báo không rõ' exits 4 "$UNKNOWN" with_fake down restore "$DUMP"
check T09-12b 'không nói CSDL vẫn nguyên' lacks "$INTACT" "$TMP/exits.log"
same T09-12b 'không xóa gì' "$CHANGED vpm_phuc_hoi" "$(db_state)"
check T09-09h 'CSDL tạm còn sót thì vẫn phục hồi được' exits 0 "$RESTORED_MESSAGE" restore "$DUMP"
same T09-09h 'dữ liệu về lúc sao lưu, CSDL tạm không còn' "$RESTORED" "$(db_state)"
next_round T09-09h

check T09-11a 'đổi tên xong mà lệnh báo hỏng thì vẫn là đã phục hồi' \
  exits 0 "$RESTORED_MESSAGE" with_fake lost-reply restore "$DUMP"
same T09-11a 'dữ liệu về lúc sao lưu, CSDL cũ được giữ' "$RESTORED" "$(db_state)"
next_round T09-11a

check T09-12a 'đổi tên xong rồi mất kết nối thì báo không rõ' \
  exits 4 "$UNKNOWN" with_fake lost-all restore "$DUMP"
check T09-12a 'không nói CSDL vẫn nguyên' lacks "$INTACT" "$TMP/exits.log"
same T09-12a 'không CSDL nào bị xóa' "$RESTORED" "$(db_state)"
next_round T09-12a

check T09-12c 'lệnh đổi tên xong muộn thì báo không rõ' exits 4 "$UNKNOWN" with_fake late restore "$DUMP"
check T09-12c 'không nói CSDL vẫn nguyên' lacks "$INTACT" "$TMP/exits.log"
same T09-12c 'không CSDL nào bị xóa' "$RESTORED" "$(db_state)"
next_round T09-12c

# T09-08: hai CSDL khác cấu trúc, CSDL cũ trống, bản sao lưu trống.
NOT_COMPARED='KHÔNG so được tài khoản với CSDL cũ'
check T09-08a 'đổi tên hai cột mà script cần' logged sql \
  'alter table "user" rename column locked_until to cot_cu; alter table role rename column code to cot_cu'
check T09-08d 'sao lưu được cấu trúc khác' logged backup "$TMP/cu"
OTHER_DUMP=$(tail -n 1 "$TMP/cmd.log")
check T09-08a 'CSDL cũ thiếu cột thì mã 3 và cảnh báo' exits 3 "$NOT_COMPARED" restore "$DUMP"
same T09-08a 'vẫn phục hồi xong' "$RESTORED" "$(db_state)"
same T09-08a 'không khóa ai' "$ACCOUNTS" "$(accounts_state)"
check T09-08a 'dọn CSDL cũ' logged drop_kept
check T09-08d 'bản sao lưu thiếu cột thì mã 3 và cảnh báo' exits 3 "$NOT_COMPARED" restore "$OTHER_DUMP"
check T09-08e 'báo khi không đếm được quản trị' grep -qF 'không đếm được quản trị' "$TMP/exits.log"
same T09-08d 'vẫn phục hồi xong' 'da-doi f postgres vpm vpm_truoc' "$(db_state)"
same T09-08d 'không khóa ai' "$ACCOUNTS" "$(accounts_state)"
check T09-08d 'dọn CSDL cũ' logged drop_kept

check T09-08b 'thay bằng CSDL trống như máy mới dựng' logged eval \
  'sql_as postgres postgres "drop database vpm" && sql_as postgres postgres "create database vpm owner vpm"'
check T09-08c 'sao lưu được CSDL trống' logged backup "$TMP/trong"
check T09-08c 'từ chối bản sao lưu của CSDL trống' \
  exits 1 "không có bảng tài khoản, $INTACT" restore "$(tail -n 1 "$TMP/cmd.log")"
same T09-08c 'CSDL giữ nguyên, không sót CSDL tạm' 'postgres vpm' "$(databases)"
check T09-08b 'CSDL cũ trống thì mã 0, nói rõ là không so' \
  exits 0 'CSDL cũ chưa có bảng tài khoản: không so, không khóa ai.' restore "$DUMP"
check T09-07b 'còn quản trị thì không báo hết quản trị' lacks "$NO_ADMIN" "$TMP/exits.log"
same T09-08b 'phục hồi xong' "$RESTORED" "$(db_state)"
same T09-08b 'không khóa ai' "$ACCOUNTS" "$(accounts_state)"
next_round T09-08b

# Lần phục hồi chính: T09-01, 05, 06, 07.
list_accounts() { sql "select id || '|' || username from \"user\""; }
list_accounts >"$TMP/accounts"
check T09-06t 'đổi được các tài khoản sau lúc sao lưu' logged change_accounts
list_accounts >>"$TMP/accounts"
rm -f "$TMP"/chinh/loi-*
RESTORE_FROM=$SECONDS
check T09-01c 'phục hồi được' exits 0 "$RESTORED_MESSAGE" restore "$DUMP"
cp "$TMP/exits.log" "$TMP/main.log"
echo "T09-01c INFO phục hồi mất $((SECONDS - RESTORE_FROM)) giây"
same T09-01c 'dữ liệu về lúc sao lưu, bảng thêm không còn, CSDL cũ được giữ' "$RESTORED" "$(db_state)"
check T09-01c 'xong thì không để lại tệp lỗi' not quiet compgen -G "$TMP/chinh/loi-phuc-hoi.*"

# Danh sách script in ra, đổi id thành tên: mỗi dòng `tên|các phần`.
sed -n 's/^  id \([0-9]*\): /\1|/p' "$TMP/main.log" |
  awk -F'|' 'NR == FNR { name[$1] = $2; next } { print name[$1] "|" $2 }' "$TMP/accounts" - |
  LC_ALL=C sort >"$TMP/changed"
# listed <mã ca> <tên tài khoản> <các phần>; để trống phần thứ ba là không được có trong danh sách.
listed() {
  local found='(không có danh sách)'
  [ ! -s "$TMP/changed" ] || found=$(sed -n "s/^t9\.$2|//p" "$TMP/changed")
  same "$1" "tài khoản $2: ${3:-không bị báo}" "$3" "$found"
}
listed T09-06a khoa 'khóa'
listed T09-06b khoa-tam 'khóa tạm'
listed T09-06c khoa-tam-het ''
listed T09-06d mat-khau 'mật khẩu'
listed T09-06e phai-doi-mat-khau 'mật khẩu'
listed T09-06f vai-tro 'vai trò'
listed T09-06g quyen 'vai trò'
listed T09-06h moi-tram 'phạm vi'
listed T09-06i tram 'phạm vi'
listed T09-06j tram-con 'phạm vi'
listed T09-06k khach-hang 'phạm vi'
listed T09-06l chi-nhanh 'phạm vi'
listed T09-06m nhom 'phạm vi'
listed T09-06n truong-nhom 'phạm vi'
listed T09-06o khoa-san 'khóa'
listed T09-06p khong-doi ''
listed T09-06q tao-moi 'không có trong bản sao lưu'
listed T09-06r chi-ban-sao 'không có ở CSDL cũ'
listed T09-06s hai-phan 'mật khẩu, phạm vi'
same T09-06t 'đúng toàn bộ danh sách' \
  'smoke.quantri|mật khẩu;t9.chi-ban-sao|không có ở CSDL cũ;t9.chi-nhanh|phạm vi;t9.hai-phan|mật khẩu, phạm vi;t9.khach-hang|phạm vi;t9.khoa-san|khóa;t9.khoa-tam|khóa tạm;t9.khoa|khóa;t9.mat-khau|mật khẩu;t9.moi-tram|phạm vi;t9.nhom|phạm vi;t9.phai-doi-mat-khau|mật khẩu;t9.quyen|vai trò;t9.tao-moi|không có trong bản sao lưu;t9.tram-con|phạm vi;t9.tram|phạm vi;t9.truong-nhom|phạm vi;t9.vai-tro|vai trò;' \
  "$(tr '\n' ';' <"$TMP/changed")"
same T09-06u 'đúng các tài khoản bị khóa, version chỉ tăng khi vừa bị khóa' \
  't9.chi-ban-sao:t:2 t9.chi-nhanh:t:2 t9.hai-phan:t:2 t9.khach-hang:t:2 t9.khoa:t:2 t9.khoa-san:t:1 t9.khoa-tam:t:2 t9.khoa-tam-het:f:1 t9.khong-doi:f:1 t9.mat-khau:t:2 t9.moi-tram:t:2 t9.nhom:t:2 t9.phai-doi-mat-khau:t:2 t9.quyen:t:2 t9.tram:t:2 t9.tram-con:t:2 t9.truong-nhom:t:2 t9.vai-tro:t:2' \
  "$(accounts_state)"
same T09-06v 'mỗi tài khoản vừa bị khóa đúng một dòng nhật ký, không có dòng khác' \
  "$(printf '%s:user:locked:false:true:null:SYSTEM ' smoke.quantri t9.chi-ban-sao t9.chi-nhanh \
    t9.hai-phan t9.khach-hang t9.khoa t9.khoa-tam t9.mat-khau t9.moi-tram t9.nhom t9.phai-doi-mat-khau \
    t9.quyen t9.tram t9.tram-con t9.truong-nhom t9.vai-tro | sed 's/ $//')" \
  "$(sql "select string_agg(concat_ws(':', u.username, a.entity, a.field, a.old_value, a.new_value, coalesce(a.user_id::text, 'null'), a.source), ' ' order by u.username collate \"C\") from audit_log a left join \"user\" u on u.id::text = a.entity_id where a.id > $AUDIT_LAST")"
same T09-06w 'giờ sửa tài khoản là giờ ghi nhật ký, không ghi người sửa' t \
  "$(sql "select bool_and(u.updated_at = a.at and u.updated_by is null) from audit_log a join \"user\" u on u.id::text = a.entity_id where a.id > $AUDIT_LAST")"

same T09-05a 'CSDL vpm không còn thiết lập riêng' 0 \
  "$(sql_admin "select count(*) from pg_db_role_setting s join pg_database d on d.oid = s.setdatabase where d.datname = 'vpm'")"
check T09-05b 'câu lỗi cố ý bị từ chối' not quiet sql "select 'loi-co-y-t09'::int"
error_logged() { read_logs "$TMP/postgres.log" postgres && grep -qF loi-co-y-t09 "$TMP/postgres.log"; }
check T09-05b 'nhật ký postgres ghi lỗi trở lại' wait_until 10 error_logged

OLD_DB=$(sql_as postgres postgres "select datname from pg_database where datname like 'vpm\\_truoc\\_%'")
check T09-01d 'vai trò vpm không nối được vào CSDL cũ' \
  exits 2 'permission denied for database' sql_as vpm "$OLD_DB" 'select 1'
check T09-01e 'vai trò vpm không xóa được CSDL cũ' \
  exits 1 'must be owner of database' sql "drop database \"$OLD_DB\""
same T09-01c 'quản trị CSDL đọc được CSDL cũ' da-doi \
  "$(sql_as postgres "$OLD_DB" 'select value from smoke.mark')"

check T09-07a 'script báo không còn quản trị' grep -qF "$NO_ADMIN" "$TMP/main.log"
check T09-07c 'chỉ chạy api' logged "${UP[@]}" api
same T09-07c 'web và worker vẫn dừng' 'api postgres' \
  "$("${COMPOSE[@]}" ps --services --status running | LC_ALL=C sort | xargs)"
check T09-07c 'tạo được quản trị phục hồi khi web còn dừng' create_admin smoke.phuchoi
UP_FROM=$(now)
check T09-01f 'chạy lại mọi dịch vụ' logged "${UP[@]}"
check T09-01f 'web nhận kết nối trở lại' wait_until 30 site_up "$BASE_URL/"
check T09-01f 'tiến trình nền chạy lại được' wait_until 60 worker_started "$UP_FROM"
same T09-01f 'API khỏe sau khi phục hồi' 200 "$(fetch health "$BASE_URL/api/v1/health")"

cp "$TMP/smoke.quantri.cookies" "$TMP/phien-cu.cookies"
same T09-07d 'quản trị cũ bị từ chối đăng nhập' '401 ACCOUNT_DISABLED' \
  "$(login smoke.quantri) $(grep -o ACCOUNT_DISABLED "$TMP/smoke.quantri.b" | head -1)"
same T09-07e 'quản trị phục hồi đăng nhập được' 200 "$(login smoke.phuchoi)"
NEW_PASSWORD="Smoke!$(openssl rand -hex 16)"
keep_secret "$NEW_PASSWORD"
jq -n --rawfile current_password "$TMP/smoke.phuchoi.password" --arg new_password "$NEW_PASSWORD" \
  '{current_password: $current_password, new_password: $new_password}' >"$TMP/password.json"
same T09-07e 'đổi được mật khẩu tạm' 204 \
  "$(write_api smoke.phuchoi POST /auth/password "$TMP/password.json")"
ADMIN_ID=$(sed -n 's/|smoke\.quantri$//p' "$TMP/accounts" | head -1)
same T09-07f 'đọc được quản trị cũ' 200 \
  "$(fetch user "$BASE_URL/api/v1/users/$ADMIN_ID" -b "$TMP/smoke.phuchoi.cookies")"
jq '{full_name, email, phone, locale, role_codes: .roles, station_ids, all_stations, team_id, customer_id,
  locked: false, base_version: .version}' "$TMP/user.b" >"$TMP/unlock.json"
same T09-07f 'mở khóa được quản trị cũ' 200 \
  "$(write_api smoke.phuchoi PUT "/users/$ADMIN_ID" "$TMP/unlock.json")"
# Tài khoản đã mở khóa mà phiên cũ vẫn bị từ chối thì đúng là do phiên đã bị thu hồi.
same T09-01g 'phiên có trước lúc sao lưu bị từ chối' 401 "$(session_code phien-cu)"
same T09-07g 'quản trị cũ đăng nhập lại được' 200 "$(login smoke.quantri)"

check T09-01h 'xóa được CSDL cũ bằng dropdb như lệnh đã in' logged drop_kept
same T09-01h 'không để lại CSDL nào' 'postgres vpm' "$(databases)"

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
