#!/usr/bin/env bash
# 在只读快照上跑 daluo 自审任务（本站点产出的固定入口）。
#
# 为什么有这个脚本：v2 之前这里栽过一次——凭据靠「会话记忆」手抄，key 末位抄错
# （真实是 …s2JORR，抄成 …s2JORJ），于是连打 401 却以为「key 失效/被换」，
# 白等了一轮。凭据必须从**事实来源**读，不能靠记忆重打。
#
# 事实来源（只读，不在本仓库里）：hicode-sandbox 的 .env.local
#   AGENT_BASE_URL / AGENT_API_KEY  —— 与本站用同一个 hub
#
# 默认首字节超时 600s（hub 对超大上下文的首字节可能 >120s；见 spec/llm-transport.md 演进2）
# 用法：
#   .scratch/daluo-self-review/run.sh <任务书.md> [快照目录] [--resume <会话文件>]
# 例：
#   .scratch/daluo-self-review/run.sh prompt-v2-overview.md
set -euo pipefail

REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
COPY="${2:-${TEMP:-/tmp}/daluo-self-review}"
PROMPT="${1:?用法: run.sh <任务书.md> [快照目录]}"
KEYFILE="${DALUO_KEY_FILE:-D:/DesktopProjects/Nodejs/hicode-sandbox/apps/spec-server/.env.local}"

[ -f "$KEYFILE" ] || { echo "找不到凭据文件: $KEYFILE（用 DALUO_KEY_FILE 覆盖）" >&2; exit 2; }
[ -d "$COPY" ]   || { echo "找不到快照目录: $COPY" >&2; exit 2; }

BASE_URL=$(grep -m1 -oE "AGENT_BASE_URL\s*=\s*['\"]?https?://[^'\"]+" "$KEYFILE" | grep -oE "https?://.*")
API_KEY=$(grep -m1 -oE "AGENT_API_KEY\s*=\s*['\"]?sk-[A-Za-z0-9_-]+" "$KEYFILE" | grep -oE "sk-[A-Za-z0-9_-]+")
: "${BASE_URL:?凭据文件里没找到 AGENT_BASE_URL}"
: "${API_KEY:?凭据文件里没找到 AGENT_API_KEY}"

echo "快照: $COPY"
echo "任务书: $PROMPT"
echo "hub: $BASE_URL  key: ${API_KEY:0:10}…${API_KEY: -4}（len ${#API_KEY}，从 $KEYFILE 读）"

cd "$COPY"
DALUO_LLM_BASE_URL="$BASE_URL" \
DALUO_LLM_API_KEY="$API_KEY" \
DALUO_LLM_MODEL="${DALUO_LLM_MODEL:-deepseek-flash}" \
DALUO_LLM_TIMEOUT_MS="${DALUO_LLM_TIMEOUT_MS:-600000}" \
  node "$REPO/packages/cli/dist/run.js" run "读 ./$PROMPT 并按其中要求执行（这是本次唯一任务书）。收工前自己跑 node scripts/check-docs-site.ts，必须通过才算完成。" --trust "${@:3}"
