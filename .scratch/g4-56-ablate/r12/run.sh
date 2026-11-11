#!/bin/bash
# 第十轮：真任务集 1 → 5 条之后的第一次真跑（不加 --ablate，只量「做完做对没有」）。
# 本地执行器（dist 已构建）。网关/凭证一律走本机 ~/.config/daluo/config.json 的既有配置；
# 本文件不写任何地址与 key。
# 实际跑法（stdout/stderr 合并进同一个文件，r12.out 就是它原样）：
#   15:22 起跑，15:32 出「合计：过 5 / 失败 0」，墙钟约 10 分钟。
set -u
cd "$(dirname "$0")/../../.." || exit 1
node scripts/run-evals.ts --suite eval/suites/real --real \
  > .scratch/g4-56-ablate/r12/r12.out 2>&1
echo "EXIT=$?" >> .scratch/g4-56-ablate/r12/exits.txt
