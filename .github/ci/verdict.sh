#!/usr/bin/env bash
# Kết luận của job tổng `check`, `web`. Mỗi đối số là <tên>:<cờ>:<kết quả của job>.
#
#   MERGEABLE=<cờ> SCOPE_RESULT=<kết quả> verdict.sh static:true:success tests:false:skipped ...
#
# Cờ `false` thì job phải bị bỏ qua, còn lại phải `success`. Hỏng, bị hủy, bị bỏ qua ngoài dự tính, hay job
# `scope` không chạy được đều là không đạt.
failed=0
if [ "$SCOPE_RESULT" != success ]; then echo "scope: $SCOPE_RESULT"; failed=1; fi
if [ "$MERGEABLE" != true ]; then echo 'Nhánh đối chứng, hoặc không rõ phạm vi: không được gộp'; failed=1; fi
[ $# -gt 0 ] || failed=1
for item in "$@"; do
  IFS=: read -r name flag result <<<"$item"
  expected=success
  [ "$flag" != false ] || expected=skipped
  echo "$name: $result, phải là $expected"
  [ "$result" = "$expected" ] || failed=1
done
exit "$failed"
