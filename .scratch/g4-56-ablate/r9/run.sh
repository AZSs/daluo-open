#!/bin/bash
# r9：r7 里 09/12/14 的读数是在「上下文块冒充用户提问」的缺陷下取到的，修完必须重测。
ROOT=$(cd "$(dirname "$0")/../../.." && pwd)
D="$ROOT/.scratch/g4-56-ablate/r9"
if ! . /tmp/eval-env.sh; then echo "缺 /tmp/eval-env.sh" >&2; exit 1; fi
cd "$ROOT" || exit 1
node scripts/run-evals.ts --suite "$D/suite" --real --ablate > "$D/r9.out" 2> "$D/r9.err"
echo "EXIT=$?" > "$D/exits.txt"
