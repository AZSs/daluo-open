# 插件包内 skills 真机验收（2026-12-02）

验收对象：`github.com/netease-lcap/procode-client-agent` 的 **Wave 插件包**（仓库里的 `plugin/` 子目录，
`.wave-plugin/plugin.json` + `skills/procode-client/SKILL.md` + `scripts/manage-client.cjs`）。

## 可复现命令

```bash
# 0) 构建（本仓）
npm run build

# 1) 临时 XDG（不碰用户真实配置；凭证从真实配置复制，不回显）
ROOT=/tmp/daluo-plugin-skill-accept
mkdir -p "$ROOT/xdg/daluo/plugins" "$ROOT/app"
cp "${XDG_CONFIG_HOME:-$HOME/.config}/daluo/config.json" "$ROOT/xdg/daluo/config.json"
git clone --depth 1 https://github.com/netease-lcap/procode-client-agent.git /tmp/procode-client-agent
cp -R /tmp/procode-client-agent/plugin "$ROOT/xdg/daluo/plugins/procode-client-agent"

# 2) 真实 daluo 会话（模型自己发现技能 → 调 skill → 按展开路径跑 status）
cd "$ROOT/app"
XDG_CONFIG_HOME="$ROOT/xdg" \
DALUO_PLUGIN_SKILLS=1 DALUO_SKILL_USER=0 DALUO_MEMORY=0 DALUO_AUTO_RECALL=0 \
DALUO_PROJECT_DOCS=off DALUO_SESSION_MAX_TURNS=8 \
node <repo>/packages/cli/dist/run.js run \
  "请先调用 skill 工具加载 procode-client 技能（不要凭记忆），然后严格按技能正文只执行 status 查询，--workdir 用当前工作目录。不要启动流水线、不要安装任何包、不要调用 start。把 status 返回的 JSON 原样告诉我。" \
  --permission-mode bypassPermissions --output-format stream-json
```

## 回执（节选自 `procode-status.session.ndjson`）

```
[context:skill]
- procode-client〔来源：plugin:procode-client-agent〕: 启动或查询 ProCode client 本地流水线，向用户提供 Markdown 格式的工作目录和交互页面链接；…

tool-call skill {"name":"procode-client"}
tool-result: [技能：procode-client] 技能目录：<XDG>/daluo/plugins/procode-client-agent/skills/procode-client
             正文中的 ${WAVE_PLUGIN_ROOT} 已展开为 .../procode-client-agent（无未解析 token）

tool-call bash node "<XDG>/daluo/plugins/procode-client-agent/scripts/manage-client.cjs" status --workdir "<ROOT>/app"
tool-result {"connected":false,"workdir":"<ROOT>/app"}

result: status 返回的 JSON 原文 … 没有启动流水线、没有安装包、没有调用 start。
```

- 实际工具调用只有两条：`skill(procode-client)` 与 `bash(status)`；**没有** `start`/安装调用。
- `manage-client.cjs status` 在无已有服务时只回 `{connected:false}`，不安装运行包、不启动流水线。
- 会话日志的完整副本：`procode-status.session.ndjson`；过滤回执：`procode-status.receipt.json`。
- 同目录的 `registry-dump.json` 直接打印真实插件的候选：`source = plugin:procode-client-agent`、
  `resourceBase` 指向技能目录、正文根变量已展开。
- **Wave manifest 只进 skills 面**：`读插件包` 的缺省候选仍不认 `.wave-plugin`，mods loader 不会把 Wave 包的
  hooks/commands 带进执行面；回归在 `packages/core/test/skill-plugin.test.ts` 的 `[AC-20]`。

## 官方 code-modernization：skills 缺失时零变化

`packages/core/test/fixtures/plugins/code-modernization` 只有 `commands/` 与 `pane.js`，没有 `skills/`。
用同一份 `SkillRegistry` 在开关关/开两种装配下列技能：

```
$ node_modules/.bin/vite-node .../zero-change.mts
{
  "package": "code-modernization",
  "off": [],
  "on": [],
  "identical": true
}

> `code-modernization-zero-change.json` 由一次性 `vite-node` 脚本生成（脚本未入库；判据也在 AC-27 测试里）。

## 边界

- 本轮只验 **status**；没有启动 procode 的完整流水线，没有安装它的运行包。
- 插件 `agents/` 与插件自带 MCP 声明未接；依赖它们的技能要显式报缺口。
- 插件热重载不向技能 provider 推送；技能面在下一次 run 生效。
