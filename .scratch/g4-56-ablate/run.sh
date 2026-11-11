#!/bin/bash
# G4-56 第六轮：15 条真跑消融，拆三批（每批一份独立日志，中途断了已跑完的那批读数还在）。
# 日志落在仓内 .scratch/ 而不是 /tmp：上一轮进程被连带清掉，临时目录里的读数一起没了。
set -u
ROOT=$(cd "$(dirname "$0")/../.." && pwd)
D="$ROOT/.scratch/g4-56-ablate"
cd "$ROOT" || exit 1
: > "$D/exits.txt"
for s in s1 s2 s3; do
  echo "=== $s 开始 $(date +%H:%M:%S) ===" >> "$D/exits.txt"
  node scripts/run-evals.ts --suite "$D/$s" --real --ablate > "$D/$s.out" 2> "$D/$s.err"
  echo "$s EXIT=$?" >> "$D/exits.txt"
done
echo "=== 全部结束 $(date +%H:%M:%S) ===" >> "$D/exits.txt"
