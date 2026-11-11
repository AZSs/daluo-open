#!/bin/bash
# r10b：污染检测扩面（`recall` 工具也算读了记忆）之后，重跑四条真任务形态用例。
# 12/14 是 r9 里判「无」的两条；07/08 是第五轮的「有」，真任务形态同样可能被关组自己 recall 抹掉。
ROOT=$(cd "$(dirname "$0")/../../.." && pwd)
D="$ROOT/.scratch/g4-56-ablate/r10b"
if ! . /tmp/eval-env.sh; then echo "缺 /tmp/eval-env.sh" >&2; exit 1; fi
cd "$ROOT" || exit 1
node scripts/run-evals.ts --suite "$D/suite" --real --ablate > "$D/r10b.out" 2> "$D/r10b.err"
echo "EXIT=$?" > "$D/exits.txt"
