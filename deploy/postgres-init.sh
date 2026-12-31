#!/bin/bash
# Ảnh PostgreSQL chạy tệp này đúng một lần, lúc tạo CSDL lần đầu.
# `vpm` là chủ CSDL `vpm`, dùng để đổi cấu trúc, sao lưu, phục hồi. `vpm_app` là vai trò của API và tiến
# trình nền: ở đây chưa có quyền gì, lệnh `migrate` mới cấp. Cả hai không có quyền quản trị.
set -e

# Mật khẩu đi từ biến môi trường thẳng vào psql, không nằm trên dòng lệnh. Câu lệnh hỏng cũng không
# được ghi ra nhật ký của máy chủ, vì `create role` có kèm mật khẩu.
psql -v ON_ERROR_STOP=1 --no-psqlrc --quiet --username "$POSTGRES_USER" --dbname postgres <<'SQL'
\getenv db_password DB_PASSWORD
\getenv app_db_password APP_DB_PASSWORD
set log_min_error_statement = panic;
create role vpm login nosuperuser nocreatedb nocreaterole noreplication password :'db_password';
create role vpm_app login nosuperuser nocreatedb nocreaterole noreplication password :'app_db_password';
create database vpm owner vpm;
SQL
