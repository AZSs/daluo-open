#!/bin/bash
# 第十轮补：`memory/16` 在「判据放宽成全文含、最多请求 8→12」之后的第一次读数补跑。
# 第九轮那次放宽后一次都没跑成（provider 402），所以这条读数一直空着。
# 只跑这一条，`--ablate` ⇒ 开组 / 关组各一次。
set -u
cd "$(dirname "$0")/../../.." || exit 1
mkdir -p .scratch/g4-56-ablate/r13/only
cp eval/suites/memory/16-real-task-multi-turn.json .scratch/g4-56-ablate/r13/only/
node scripts/run-evals.ts --suite .scratch/g4-56-ablate/r13/only --real --ablate \
  > .scratch/g4-56-ablate/r13/r13.out 2>&1
echo "EXIT=$?" >> .scratch/g4-56-ablate/r13/exits.txt
