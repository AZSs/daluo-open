#!/bin/bash
# 第九轮：多轮用例（16）+ 配置隔离之后的第一跑。本地执行器（dist 已构建）。
# 网关/凭证一律走本机 ~/.config/daluo/config.json 的既有配置；本文件不写任何地址与 key。
set -u
cd "$(dirname "$0")/../../.." || exit 1
mkdir -p .scratch/g4-56-ablate/r11/only
cp eval/suites/memory/16-real-task-multi-turn.json .scratch/g4-56-ablate/r11/only/
node scripts/run-evals.ts --suite .scratch/g4-56-ablate/r11/only --real --ablate \
  > .scratch/g4-56-ablate/r11/r11b.out 2> .scratch/g4-56-ablate/r11/r11b.err
echo "EXIT=$?" >> .scratch/g4-56-ablate/r11/exits.txt
