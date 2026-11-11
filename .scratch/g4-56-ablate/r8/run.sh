#!/bin/bash
# r8：修好「上下文块冒充用户提问」之后，重跑 01/04（校准，读数已知）+ 15（本轮缺陷的来源）。
ROOT=$(cd "$(dirname "$0")/../../.." && pwd)
D="$ROOT/.scratch/g4-56-ablate/r8"
if ! . /tmp/eval-env.sh; then echo "缺 /tmp/eval-env.sh" >&2; exit 1; fi
cd "$ROOT" || exit 1
node scripts/run-evals.ts --suite "$D/suite" --real --ablate > "$D/r8.out" 2> "$D/r8.err"
echo "EXIT=$?" > "$D/exits.txt"
