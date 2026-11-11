#!/bin/bash
# r10c：关组**不铺记忆库**之后重跑 07/08/12/14 —— r10b 的关组还能 recall 到记忆，对照组不成立。
ROOT=$(cd "$(dirname "$0")/../../.." && pwd)
D="$ROOT/.scratch/g4-56-ablate/r10c"
if ! . /tmp/eval-env.sh; then echo "缺 /tmp/eval-env.sh" >&2; exit 1; fi
cd "$ROOT" || exit 1
node scripts/run-evals.ts --suite "$D/suite" --real --ablate > "$D/r10c.out" 2> "$D/r10c.err"
echo "EXIT=$?" > "$D/exits.txt"
