#!/bin/bash
# G4-56 第七轮：换成本地另一家网关重跑「第六轮没测出的 4 条」+ 2 条校准（网关地址不写进仓库）。
# 凭证从 /tmp/eval-env.sh 读，**不写进仓库**（该文件在仓外、600）。
# 校准条：01（旧读数 `有`）、04（旧读数 `漏召回`）—— 若这两条与旧读数一致，说明新网关行为同族，
# 4 条新读数才与前 11 条可比；不一致就整批只能当「另一台仪器」，不能混进同一张表。
set -u
ROOT=$(cd "$(dirname "$0")/../../.." && pwd)
D="$ROOT/.scratch/g4-56-ablate/r7"
cd "$ROOT" || exit 1
if ! . /tmp/eval-env.sh; then echo "缺 /tmp/eval-env.sh" >&2; exit 1; fi
: > "$D/exits.txt"
echo "=== 开始 $(date +%H:%M:%S) 模型=$DALUO_LLM_MODEL ===" >> "$D/exits.txt"
node scripts/run-evals.ts --suite "$D/suite" --real --ablate > "$D/r7.out" 2> "$D/r7.err"
echo "EXIT=$?" >> "$D/exits.txt"
echo "=== 结束 $(date +%H:%M:%S) ===" >> "$D/exits.txt"
