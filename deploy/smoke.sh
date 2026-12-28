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

COMPOSE=(docker compose -p vpm-smoke --env-file "$ENV_FILE" -f deploy/compose.yaml)
SERVER_IMAGE=vpm-server:${VPM_VERSION:-local}
WEB_IMAGE=vpm-web:${VPM_VERSION:-local}
BASE_URL=http://localhost
SERVER_VARS=(DATABASE_URL APP_ORIGIN DATA_KEYS DATA_KEY_CURRENT
  S3_ENDPOINT S3_BUCKET S3_ACCESS_KEY_ID S3_SECRET_ACCESS_KEY)
COMPOSE_VARS=("${SERVER_VARS[@]}" POSTGRES_PASSWORD SITE_ADDRESS)

TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT
FAILED=0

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

# same <mã ca> <mô tả> <mong đợi> <nhận được>. Hỏng thì in giá trị, nên không dùng cho bí mật.
same() {
  check "$1" "$2" test "$3" = "$4"
  [ "$3" = "$4" ] || printf '    mong đợi: %s\n    nhận được: %s\n' "$3" "$4"
}

not() { ! "$@"; }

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
  curl -sS --max-time 10 -D "$TMP/$name.h" -o "$TMP/$name.b" -w '%{http_code}' "$@" "$url"
}

# header_of <tên> <header>: mọi giá trị của header, mỗi giá trị một dòng.
header_of() { tr -d '\r' <"$TMP/$1.h" | sed -n "s/^$2: //Ip"; }

env_value() { sed -n "s/^$1=//p" "$ENV_FILE"; }

has_secret() { grep -qFf "$TMP/secrets" "$1"; }

sql() { "${COMPOSE[@]}" exec -T postgres psql -U vpm -d vpm -v ON_ERROR_STOP=1 -Atqc "$1"; }

logs_contain() {
  "${COMPOSE[@]}" logs --no-color --no-log-prefix "$1" >"$TMP/service.log" 2>&1
  grep -qF "$2" "$TMP/service.log"
}

check_logs_have_no_secret() {
  "${COMPOSE[@]}" logs --no-color >"$TMP/all.log" 2>&1
  check T06-08 "nhật ký dịch vụ không có giá trị bí mật ($1)" not has_secret "$TMP/all.log"
}

for name in POSTGRES_PASSWORD S3_ACCESS_KEY_ID S3_SECRET_ACCESS_KEY; do
  env_value "$name"
done >"$TMP/secrets"
env_value DATA_KEYS | sed 's/^[0-9]*://' >>"$TMP/secrets"
if [ "$(grep -c . "$TMP/secrets")" != 4 ]; then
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
    docker build -f - -o "type=local,dest=$TMP/context" . >"$TMP/context.log" 2>&1
  (cd "$TMP/context" && find . -type f -printf '%P\n') >"$TMP/context.txt"
}
list_image() { # <tên> <ảnh>
  local id
  id=$(docker create "$2") || return 1
  docker export "$id" | tar -t >"$TMP/$1.txt"
  docker rm "$id" >/dev/null
}
# Ba việc không phụ thuộc nhau nên chạy cùng lúc; tệp kết quả trống thì các ca dưới đỏ.
list_context &
list_image server "$SERVER_IMAGE" &
list_image web "$WEB_IMAGE" &
wait

check T06-01 'đọc được danh sách tệp đưa vào lúc dựng' grep -qx Dockerfile "$TMP/context.txt"
same T06-01 'lúc dựng không có .env, .git, reference, thư' '' \
  "$(grep -E "$FORBIDDEN" "$TMP/context.txt" | head -5)"
same T06-01 'lúc dựng chỉ có một tệp tài liệu là DESIGN.md' \
  docs/thiet-ke/giao-dien/DESIGN.md "$(grep '^docs/' "$TMP/context.txt" | head -5)"

check_image() { # <tên> <ảnh> <tệp phải có...>
  local name=$1 image=$2 file
  shift 2
  for file in "$@"; do
    check T06-01 "ảnh $name có $file" grep -qx "$file" "$TMP/$name.txt"
  done
  same T06-01 "ảnh $name không có tệp cấm" '' \
    "$(grep -E '^(app|srv|etc/caddy)/' "$TMP/$name.txt" | grep -E "$FORBIDDEN" | head -5)"
  docker history --no-trunc --format '{{.CreatedBy}}' "$image" >"$TMP/$name.history"
  check T06-01 "lịch sử ảnh $name đọc được" test -s "$TMP/$name.history"
  check T06-01 "lịch sử ảnh $name không nhắc tệp cấm" not grep -qE \
    '(^|[^A-Za-z0-9])\.(env|git)([^A-Za-z0-9]|$)|\.(eml|mbox|pst)|reference/' "$TMP/$name.history"
  check T06-01 "lịch sử ảnh $name không có giá trị bí mật" not has_secret "$TMP/$name.history"
}
check_image server "$SERVER_IMAGE" app/apps/api/dist/main.js app/apps/api/dist/worker.js \
  app/apps/api/src/migrations/meta/_journal.json
check_image web "$WEB_IMAGE" srv/index.html etc/caddy/Caddyfile
check T06-01 'ảnh web không phải bản demo' not grep -q mockServiceWorker "$TMP/web.txt"

# --- T06-02, T06-03, T06-04: đi qua Caddy ----------------------------------------------------------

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
  check T06-03 "$path không trả index.html" not grep -q '<div id="root">' "$TMP/missing.b"
  same T06-03 "$path không lưu cache" no-store "$(header_of missing Cache-Control)"
done
same T06-03 'favicon phải hỏi lại máy chủ' '200 no-cache' \
  "$(fetch icon "$BASE_URL/favicon.ico") $(header_of icon Cache-Control)"
"${COMPOSE[@]}" exec -T web caddy adapt --config /etc/caddy/Caddyfile >"$TMP/caddy.json" 2>/dev/null
check T06-03 'thân yêu cầu giới hạn 12 MB' grep -q '"max_size":12000000' "$TMP/caddy.json"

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
same T06-04 'chạy HTTP thì không có Strict-Transport-Security' '' \
  "$(header_of index Strict-Transport-Security)"

# --- T06-05, T06-09, T06-11: từng container --------------------------------------------------------

check T06-05 'nhật ký tiến trình nền có "VPM worker started"' \
  wait_until 60 logs_contain worker 'VPM worker started'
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
same T06-11 'web chỉ mở 80 và 443' '443/tcp=443 80/tcp=80 vpm-smoke_default' "$(ports_of web)"

# --- T06-10: trình duyệt ---------------------------------------------------------------------------

check T06-10 'smoke-ui.mjs chạy hết và đạt' node deploy/smoke-ui.mjs "$BASE_URL" "${COMPOSE[@]}"

# --- T06-06: dừng tiến trình nền --------------------------------------------------------------------

WORKER_ID=$("${COMPOSE[@]}" ps -q worker)
STOP_FROM=$SECONDS
"${COMPOSE[@]}" stop worker >/dev/null 2>&1
STOP_TOOK=$((SECONDS - STOP_FROM))
same T06-06 'thoát mã 0, không bị giết' 'exited 0 false' \
  "$(docker inspect -f '{{.State.Status}} {{.State.ExitCode}} {{.State.OOMKilled}}' "$WORKER_ID")"
check T06-06 "dừng trong 45 giây (mất ${STOP_TOOK} giây)" test "$STOP_TOOK" -lt 45
check T06-06 'nhật ký có "pg-boss stopped"' logs_contain worker 'pg-boss stopped'
check T06-06 'không chạm chốt chặn 40 giây' not logs_contain worker WORKER_SHUTDOWN_HARD_LIMIT
check_logs_have_no_secret 'trước khi dựng lại'

# --- T06-07: dựng lại toàn bộ, giữ volume -----------------------------------------------------------

MIGRATIONS="select count(*) || ' ' || md5(string_agg(id || hash || created_at, ',' order by id)) from drizzle.__drizzle_migrations"
MARK=$RANDOM$RANDOM
sql "create schema smoke; create table smoke.mark as select '$MARK' as value"
BEFORE=$(sql "$MIGRATIONS")
same T06-07 'mọi migration đã chạy đúng một lần' \
  "$(grep -c '"idx"' apps/api/src/migrations/meta/_journal.json)" "${BEFORE%% *}"
"${COMPOSE[@]}" down >/dev/null 2>&1
check T06-07 'dựng lại được sau khi xóa mọi container' \
  "${COMPOSE[@]}" up -d --no-build --wait --wait-timeout 180 --quiet-pull
same T06-07 'dữ liệu còn sau khi dựng lại' "$MARK" "$(sql 'select value from smoke.mark' 2>/dev/null)"
same T06-07 'không chạy lại migration' "$BEFORE" "$(sql "$MIGRATIONS")"
check T06-07 'tiến trình nền chạy lại được' wait_until 60 logs_contain worker 'VPM worker started'
same T06-07 'API khỏe sau khi dựng lại' 200 "$(fetch health "$BASE_URL/api/v1/health")"

# --- T06-08: thiếu biến bắt buộc --------------------------------------------------------------------

ALL_VARS=$(IFS='|' && echo "${COMPOSE_VARS[*]}")
# Tệp chỉ nêu đúng một tên biến và không kèm giá trị bí mật.
names_only() { [ "$(grep -owE "$ALL_VARS" "$1" | sort -u)" = "$2" ] && ! has_secret "$1"; }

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
  for name in "${SERVER_VARS[@]}"; do
    run_without "$entry" "$name" &
  done
  wait
  for name in "${SERVER_VARS[@]}"; do
    # Mã 1: tự thoát vì cấu hình. Mã khác (124: hết giờ, 125: Docker lỗi) là hỏng.
    same T06-08 "$entry.js thoát mã 1 khi thiếu $name" 1 "$(cat "$TMP/$entry.$name.code")"
    check T06-08 "$entry.js nêu đúng tên $name, không lộ giá trị" \
      names_only "$TMP/$entry.$name.log" "$name"
  done
done

# --- T06-04 (tiếp): chạy HTTPS bằng chứng chỉ nội bộ của Caddy ------------------------------------

site_up() { [ "$(fetch site "$@" 2>/dev/null)" = 200 ]; }

SITE_ADDRESS=https://localhost "${COMPOSE[@]}" up -d --no-build --no-deps web >/dev/null 2>&1
check T06-04 'HTTPS chạy được' wait_until 30 site_up https://localhost/ -k
same T06-04 'chạy HTTPS thì có Strict-Transport-Security' max-age=31536000 \
  "$(header_of site Strict-Transport-Security)"
check_headers site 'HTTPS /'
"${COMPOSE[@]}" up -d --no-build --no-deps web >/dev/null 2>&1
check T06-04 'trở lại HTTP' wait_until 30 site_up "$BASE_URL/"

check_logs_have_no_secret 'sau khi dựng lại'

if [ "$FAILED" -ne 0 ]; then
  echo 'KẾT QUẢ: CHƯA ĐẠT'
  exit 1
fi
echo 'KẾT QUẢ: ĐẠT'
