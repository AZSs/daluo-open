#!/bin/bash
# 分辨力退化对照：把 real 5 条的 预算 压到「最多请求 2 / 最多 prompt 6 万」，其余一字不改。
# 问的问题只有一个：全绿到底是「这批任务真容易」，还是「判据是橡皮图章」？
set -u
cd "$(dirname "$0")/../../../.." || exit 1
node scripts/run-evals.ts --suite .scratch/g4-56-ablate/deg --real \
  > .scratch/g4-56-ablate/deg/deg.out 2>&1
echo "EXIT=$?" >> .scratch/g4-56-ablate/deg/exits.txt
