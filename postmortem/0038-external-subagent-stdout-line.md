# 0038 — external-subagent stdout 单行无界增长

> 冻结于 2026-12-08。GitHub #140 用真实 Node 子进程稳定复现：先写 32 MiB 无换行单行，再写终态；
> 结果返回成功，但解析器收到的第一行长度就是 33,554,432 字符。体例见 `spec/postmortem.md`。

## Executive summary

`runExternal` 的 stdout handler 把每个 chunk 直接追加到 `pending`，只在遇到 `\n` 时切行。
只要外部进程一直不写换行，pending 就无界增长，父进程内存可被一个不受信任的子进程耗尽。
stderr 已有 2KB 尾部预算，stdout 没有对应预算。修复是给半行缓冲加 1,000,000 字节上限：
超限即清缓冲、杀整棵进程树、立即按 `invalid-result` 结算，后续 data 全部丢弃。

## Impact

- 影响面：所有走 `runExternal` 的 external subagent 产品；外部 stdout 完全不受信任。
- 严重度：高。一个畸形/恶意子进程可用单行输出撑爆宿主内存；即使最终退出，峰值也已发生。
- 未波及：正常逐行 JSONL、切片到达、终端解析、timeout/abort、整树击杀。

## Timeline

- 2026-12-07：GitHub #140 报告 32 MiB 单行被完整拼成一行。 [证据: file packages/plugin-external-subagent/test/external-subagent.test.ts:328]
- 同日：定位到 stdout handler 的 `pending += chunk` 无单行预算。 [证据: file packages/plugin-external-subagent/src/run.ts:197]
- 2026-12-08：新增 `MAX_STDOUT_LINE_BYTES`；超限清缓冲、terminate、settle invalid-result。 [证据: file packages/plugin-external-subagent/src/run.ts:207]
- 同日：真子进程超限判据转绿；external-subagent 53/53。 [证据: file packages/plugin-external-subagent/test/external-subagent.test.ts:328]

## Root cause

**共因：把“按行解析”当成“单行大小有界”。** 分行只决定何时解析，不限制未结束行的大小；外部 stdout
是不可信输入，必须有字节预算。正确做法是在累积前按 UTF-8 字节计数，超限立即止损——清缓冲、杀进程树、
结算失败，而不是继续等换行或进程退出。

为什么此前没抓到：既有切片测试只把一条正常长度的 JSON 行切成小块，证明“能拼回来”，没有覆盖
“永远不换行且总量远超预期”；stderr 的尾部限制也容易让人误以为输出面整体已有预算。

## Guardrails added

- `MAX_STDOUT_LINE_BYTES = 1_000_000`，stdout pending 按 UTF-8 字节累计。
- 超限立即清空 `pending/pendingBytes`、销毁 stdout、`terminate()` 整棵进程树；不直接 settle，统一走 `classify()`：
  abort 最高、已到终态次之、timeout/stdout-limit 再按各自原因。
- `stdoutTooLong` 后丢弃后续 data，保证内存不继续增长。
- 判据：真子进程写 `MAX+1` 字节单行 + `END`，结果必须 `invalid-result`、detail 含“单行超过”、5s 内结束；
  1.5MB 无换行且进程常驻必须早停；30 万 emoji（1.2MB UTF-8）必须按字节早停；恰好 1MB 合法行放行；
  已收到成功终态后出现超大尾行仍成功；abort/timeout 先发生、随后才超限仍按 aborted/timeout 结算；
  无换行分支恰好 1MB 边界放行；超限后孙进程心跳停止（整树已杀）。
- `spec/external-subagent.md` 同步；TODO `U-61` 与本文留档。

## Lessons

1. **分行不等于有界**：未结束行必须有自己的字节预算。
2. **不可信流要尽早止损**：超限清缓冲 + 杀进程 + 结算，不能等对方写换行。
3. **stderr 已有预算不代表 stdout 有**：每个流向要分别审计。
4. **判据要证明“提前终止”**：不仅断言失败类别，还要量耗时，避免其实是等到了 timeout。
