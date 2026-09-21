# 致命 LLM 错误的退出码：复现与现状（2026-09-21）

起因：TODO 里挂了三天的一条「**LLM 致命错误仍 exit 0**」（2026-09-14 `064afad` 记，口径「先记不改」）。
查它的时候先量了三件事，结论与证据都在这里，**脚本可复跑**。

## 一、三档致命错误在主循环里**已经是非 0**（不是 bug）

| 场景 | 步骤 | 实测 |
|---|---|---|
| `network` | `DALUO_LLM_BASE_URL` 指向没人听的端口 | **exit 1** |
| `timeout` | 起 `repro-hang-server.mjs`（接了连接永不应答）+ `DALUO_LLM_TIMEOUT_MS=1500` | **exit 1** + hint 含「重试」 |
| 跑到第 N 轮才超时 | 先让模型调一次工具、下一次请求挂住（`repro-subagent-timeout.mjs` 的第 1/2 步同形） | **exit 1** |

```bash
node .scratch/llm-exit-code/repro-hang-server.mjs &
DALUO_LLM_BASE_URL=http://127.0.0.1:34599/v1 DALUO_LLM_API_KEY=x DALUO_LLM_MODEL=m \
  DALUO_LLM_TIMEOUT_MS=1500 node packages/cli/dist/run.js run "写个东西" --trust; echo "exit=$?"
```

## 二、查到一处**真的分类错误**（已修）

超时类是本仓的 `LlmTimeoutError`（`packages/core/src/llm/retry.ts:34`，name 就是它），
而分类器原先只认 `TimeoutError` 这个类名 + 文案里的 `timeout`。于是两条超时路径表现不一致：

- 首字节超时的文案是 `LLM request timeout after Xms` ⇒ **碰巧**分类对（靠文案撞上的）；
- **流式 idle watchdog** 的文案是 `LLM streaming: idle 超过 Xms 无数据（watchdog）`——
  一个 timeout 字样都没有 ⇒ 落到 `unknown`：退出码仍是 1（不致误报成功），但 **kind 与 hint 全错**，
  用户看不到「可重试」。

修法：**按类名认**（`name === 'LlmTimeoutError'`），文案只留作兜底。判据见
`packages/cli/test/errors.test.ts`「按类名认」那条（修前红：`expected 'unknown' to be 'timeout'`）。

## 三、**子运行**里的致命错误确实会 exit 0（复现得到，口径待定）

```bash
node .scratch/llm-exit-code/repro-subagent-timeout.mjs &   # 第 1 次请求→让模型派子代理；第 2 次→挂住；第 3 次→正常收尾
DALUO_LLM_BASE_URL=http://127.0.0.1:34601/v1 DALUO_LLM_API_KEY=x DALUO_LLM_MODEL=m \
  DALUO_LLM_TIMEOUT_MS=1000 node packages/cli/dist/run.js run "写个东西" --trust; echo "exit=$?"
# 实测：⚠ subagent 失败 → 主 run 继续 → 正常回复 → exit 0
```

链路（逐跳有据）：
1. 子运行那次请求超时 → `LlmTimeoutError`；
2. `packages/core/src/agent/tools/subagent.ts:227` 的 catch 把它**降级成普通工具失败**
   （`{kind:'error', message:'subagent: 子代理执行失败（…）'}`）——这是**刻意的**（工具失败是数据，
   模型看得见、可重试、可改用别的路径）；
3. 主 run 继续（mock 的第 3 次请求）→ 正常收尾 → `packages/cli/src/run.ts` 打 reply 就返回 ⇒
   **exit 0**。

⇒ 这正是 2026-09-14 那次观察的形状：长跑（读 16 分钟）里某个子运行被超时掐死，主 run 收尾，
**CI 看到的是成功**。

**口径待定（本文件只记现状与代价，不替你拍）**：

- **甲·维持现状**（工具失败即数据）：致命错误发生在子运行里就不影响进程退出码。代价 = CI 分不出
  「环境故障导致实质工作没做」。
- **乙·本次 run 内出现过致命环境错误（含子运行）⇒ 非 0**：需要在 3 层各加一处结构化标记
  （子代理工具标出「这是致命环境错误，不是普通失败」→ run 结果带出来 → CLI 映射退出码 + 一行说明）。
  代价 = 模型后来重试成功的那些 run 也会非 0（**假红**）。
- 相关但独立的一条（同一类口径问题，一并拍更好）：`daluo run` 现在**完全不看 `stopReason`**——
  被预算截断（`maxTurns` 到顶）、目标未确认完成、循环熔断这些「没真正干完」的收尾，
  进程退出码也都是 0（`packages/cli/src/run.ts` 只打 reply）。

## 四、这一笔新增的判据（钉住已确定的那部分）

`packages/cli/test/exit-code-e2e.test.ts`——**真起子进程**量退出码（network/timeout/config 三档，
只碰本机回环，确定性）。此前只有 `classifyCliError` 的纯函数单测，**「`run` 这条路真的把错误抛到顶层、
`main().catch` 真的按分类退出」一句都没被钉住**——这就是那条 TODO 能一直挂着、既无法复现也无法防回归的原因。

**变异验证**（新判据必须能红）：把 `main().catch` 里的 `process.exit(classified.exitCode)` 改成
`process.exit(0)` ⇒ 三档全红（`expected +0 to be 1` / `+0 to be 3`），还原后逐字节一致。
