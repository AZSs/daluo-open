# plugin-tools.md 的演进记录（2026-11 从 `spec/plugin-tools.md` 迁出）

主文件只留**当前契约**；每次改动追加的「为什么这么改 / 实测读数 / 哪条判据变红」逐字保留在这里。

**这不是删除**：原文每一行要么原样留在主文件、要么原样出现在本文件。判据见
`.scratch/spec-slim/对账.ts`（标题逐条保留 + 逐行多重集对账，零豁免）。

读法：主文件那节只剩「标题 + 2 行指针」，在**本文件里搜那个标题**就落到原文。

---

## 演进


### 1. 落地（2026-09-16，本笔）

- `packages/core/src/plugin/tools.ts`：`PluginToolRegistry`（cordis Service，同 `pluginUi` 口径）、
  `toolProblem` 形状校验（`readOnly` 必填照抄 `Tool` 契约）、`mergeTools`（撞名抛错）、`pluginToolsProvider()`。
- 装配顺序改为 **`plugin-ui` → `plugin-tools` → 用户插件 → 内置**；`DecisionAssembly.tools` 给出插件工具。
- 四个消费点全部走 `mergeTools`（判定只有一份）：`cli-shared.setupSession`（`SessionSetup.tools` = 合并结果，
  run/chat/tui 三处改用它）、`server.ts` 的 `/chat`、`mcp.ts` 的 registry 注册前。
  结构门 `wiring.test.ts` 断言这几个载体都出现 `mergeTools(`。
- 判据 14 条（core 9 / server 2 e2e / 结构门 3）；**变异 3 条全红**（去掉撞名判定 / 去掉 readOnly 必填 /
  注册表条目排到最后），每条还原后 md5 一致。

### 2. 真跑（2026-09-16）

配置在仓库外（`/tmp/daluo-plugin-realrun/tools/plugins.ts`，指向 `fixtures/plugins/tool-contrib.ts`），
真 provider 跑一轮，提示词要求模型用 `plugin_echo` 回显「你好」。审计行：
`plugin-ui / plugin-tools / tool-contrib / policy / guardian` 五条全 active。
留档日志用真实 `loadEvents`/`isToolCallPart` 回放得出：

```
这一轮模型调用的工具: ["plugin_echo","goal"]
plugin_echo 结果条数: 1
  output : "plugin-echo:你好"
  present: {"title":"插件回显：你好"}
```

即三件都通了：①工具进了模型的候选面（它真调了）；②dispatch 找得到它（结果是插件的输出）；
③插件的 `present` 纯函数进了 `tool/result.present`（页面那套工具卡无需改一行就用了它）。

### 3. 顺带查实的**既有安全缺口**（2026-09-16 当天随后修掉，见本节末与 `spec/policy.md` 演进）

决策 5 那条探针的原样输出（`packages/core/src/agent/policy.ts`，非路径工具 `readOnly:false`）：

| profile | 结论 |
|---|---|
| read-only | `allow` |
| workspace | `allow` |
| danger-full | `allow` |
| 对照：`write_file`（pathScoped）在 read-only | `ask` |

`web_fetch` 的注释写着「此前标 true 的真实后果……2026-09-13 修」——**那次修只覆盖了 plan 模式与 MCP 暴露面**，
profile 档位这条路没修（探针可复现）。插件工具与它同类，所以本片**不改 policy**：改它会动既有工具的行为，
属单独一次拍板（下面是建议）。
