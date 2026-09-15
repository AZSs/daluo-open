#!/usr/bin/env bash
# 验收用真跑入口（accept-dedup.md / accept-truncation.md 的 harness）：真 CLI + 真 provider。
# 凭据从 /tmp/k4.env 读（hicode-sandbox 的 .env.local），只回显前缀——不写进仓库。
# 用法：accept-run.sh <工作区> <任务书文件名>   （旋钮经 env 传入，如 DALUO_VERIFY_MAX_TURNS=1）
# 真跑验收：把任务书喂给 daluo（真 provider），日志与产物留在工作区
set -euo pipefail
REPO=/Users/zhangzhi/Documents/myproject/daluo
WS="$1"; TASK="$2"; shift 2
KEYFILE=/tmp/k4.env
BASE_URL=$(grep -m1 -oE "AGENT_BASE_URL\s*=\s*['\"]?https?://[^'\"]+" "$KEYFILE" | grep -oE "https?://.*")
API_KEY=$(grep -m1 -oE "AGENT_API_KEY\s*=\s*['\"]?sk-[A-Za-z0-9_-]+" "$KEYFILE" | grep -oE "sk-[A-Za-z0-9_-]+")
echo "hub=$BASE_URL key=${API_KEY:0:8}…（len ${#API_KEY}）"
cd "$WS"
DALUO_LLM_BASE_URL="$BASE_URL" \
DALUO_LLM_API_KEY="$API_KEY" \
DALUO_LLM_MODEL="${DALUO_LLM_MODEL:-deepseek-flash}" \
DALUO_LLM_TIMEOUT_MS=600000 \
DALUO_LLM_CONTEXT_WINDOW_TOKENS=200000 \
DALUO_SESSION_MAX_TURNS=60 \
  node "$REPO/packages/cli/dist/run.js" run "读 $TASK 并按其中要求执行（这是本次唯一任务书，逐条照做）。" --trust "$@"
