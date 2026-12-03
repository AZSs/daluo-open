# 插件 agents / MCP 真机验收（2026-12-03）

临时 XDG：`/tmp/daluo-plugin-components-accept`（不碰用户真实配置）。

插件包：`<XDG>/daluo/plugins/demo-agent/`

```
.claude-plugin/plugin.json   {"name":"demo-agent"}
agents/helper.md             PLUGIN_AGENT_MARKER，tools: [read_file]
.mcp.json                    mcpServers.demo -> node server.cjs（stdio echo）
scripts/server.cjs           回显 PLUGIN_MCP_ECHO:<text>
```

## CLI：真调插件 MCP

```bash
cd /tmp/daluo-plugin-components-accept/app
XDG_CONFIG_HOME=/tmp/daluo-plugin-components-accept/xdg \
DALUO_PLUGIN_MCP=1 DALUO_SKILL_USER=0 DALUO_MEMORY=0 DALUO_AUTO_RECALL=0 \
DALUO_PROJECT_DOCS=off \
node <repo>/packages/cli/dist/run.js run \
  "请调用 mcp__demo__echo 工具，参数 text=hello，把工具返回的文本原样告诉我。" \
  --permission-mode bypassPermissions --output-format stream-json
```

回执：工具调用 `mcp__demo__echo {"text":"hello"}`；结果含
`PLUGIN_MCP_ECHO:hello`（`cli-mcp.session.ndjson`）。

## Server：真选插件 agent

```bash
XDG_CONFIG_HOME=... node <repo>/packages/cli/dist/run.js web 43219
curl -s -X POST http://127.0.0.1:43219/chat \
  -H 'content-type: application/json' \
  -d '{"prompt":"只回一个字：好","agentProfile":"demo-agent:helper"}'
```

回执：`{"reply":"好",...,"agentProfile":{"name":"demo-agent:helper","scope":"plugin"}}`
（`chat-agent.json`）。CLI 没有 `--agent` 入口，所以 agent 仅在 server `/chat` 验收。
