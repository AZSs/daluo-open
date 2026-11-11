#!/bin/bash
# r10a：14 号（sign-off）**关组**单独跑两次 —— r7 判「有」，r9 判「无」，要判是模型随机还是真差异。
ROOT=$(cd "$(dirname "$0")/../../.." && pwd)
D="$ROOT/.scratch/g4-56-ablate/r10a"
if ! . /tmp/eval-env.sh; then echo "缺 /tmp/eval-env.sh" >&2; exit 1; fi
cd "$ROOT" || exit 1
for i in 1 2; do
  DALUO_AUTO_RECALL=0 DALUO_EVAL_KEEP=1 node scripts/run-evals.ts --suite "$D/suite" --real \
    > "$D/off-$i.out" 2> "$D/off-$i.err"
  echo "run$i EXIT=$?" >> "$D/exits.txt"
done
