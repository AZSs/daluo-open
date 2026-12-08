# 0021 — `daluo ports` 把 IPv4/IPv6 双栈 socket 输出成重复端口

> 冻结于 2026-12-08。GitHub issue #156 给出了真机最小复现：同一 `rapportd` 在 `*:49171` 上的
> IPv4 与 IPv6 listener 被 `daluo ports --json` 输出成两个完全相同的对象。体例见 `spec/postmortem.md`；
> 本条属提交前清单第 5 条（用户踩到的缺陷）。

## Executive summary

macOS 的 `lsof -nP -iTCP -sTCP:LISTEN` 对双栈服务会返回两行：同一 pid、同一地址、同一端口，
只是 `TYPE` 分别为 `IPv4` 与 `IPv6`。`解析lsof()` 丢弃了 `TYPE`，两条记录解析后字段完全相同；
`runPortsCommand()` 又直接按采集数组输出和计数，于是 `--json` 出现重复对象，`本仓` / `新出现`
的数量也按 socket 而不是按端口放大。修复是在 core 增加端口级去重，并让解析与 CLI 入口共用同一函数。

## Impact

- 影响面：macOS 上任何同时监听 IPv4/IPv6 的进程都会出现；系统服务与开发服务器都可能命中。
- 严重度：中。人读输出重复、JSON 消费者会把一个端口当成两个，影响端口数量判断与基线统计。
- 未波及：进程归属判定、基线新旧判断、采集失败处理；这些仍按原有语义工作。

## Timeline

- 2026-12-07：GitHub #156 记录真机复现——`rapportd` 的 IPv4/IPv6 两行在 `--json` 里变成两个相同对象。 [证据: file packages/core/test/agent/ports.test.ts:49]
- 同日：定位到 `解析lsof()` 丢弃 `TYPE`，而呈现层按记录计数；重复记录因此无法在解析后被区分。 [证据: file packages/core/src/agent/ports.ts:60]
- 2026-12-08：core 新增 `去重监听项`，按 `(pid, 地址, 端口)` 保序去重，`解析lsof()` 返回前调用。 [证据: file packages/core/src/agent/ports.ts:37]
- 同日：CLI 入口再调用一次去重，保证注入路径与未来采集器也不会绕过；地址不同的 IPv4/IPv6 监听保留。 [证据: file packages/cli/src/ports.ts:55]
- 同日：兼容旧版本写下的重复基线，`读基线()` 按 `(地址, 端口)` 去重，避免基线条数继续虚高。 [证据: file packages/core/src/agent/ports.ts:139]
- 同日：补回归判据并跑绿——core ports 8/8、CLI ports 6/6；撤掉去重调用时新判据真红。 [证据: file packages/cli/test/ports.test.ts:83]
- 同日：并发对抗探针发现 `写基线` 直接 `writeFileSync` 会让读侧读到半截 JSON（旧实现 3 秒 420 次坏读）；改为同目录 tmp + `rename` 后，跨进程并发读 905 次 0 坏读。 [证据: file packages/core/test/agent/ports.test.ts:116]

## Root cause

**把 socket 记录当成端口记录。** `lsof` 的输出粒度是 file descriptor / socket：双栈监听天然有两行。
`解析lsof()` 只保留命令、PID、地址、端口，协议族字段被丢弃后，两行在领域模型里变成完全相同的对象；
模型没有“这是双栈的两条 socket、但属于同一个端口”的信息，呈现层自然只能按数组长度计数。

为什么此前没被抓到：既有单测把双栈两行逐字写进期望数组，等于把“重复”固化成了契约。
判据只验证“能解析出几条”，没有验证“用户看到的端口集合是否唯一”。

## Guardrails added

- `packages/core/test/agent/ports.test.ts`：双栈同地址重复项只保留一条；地址不同的 `127.0.0.1:5173`
  与 `[::1]:5173` 仍是两条；旧基线重复项读取后也去重。
- `packages/cli/test/ports.test.ts`：`--json` 的 `新出现` 不出现重复对象，长度不按 socket 放大。
- `spec/ports.md` 新增决策 4，明确“端口级唯一”的边界：同 pid/地址/端口合并，不同地址不合并；基线写入用原子替换。
- 跨进程并发读判据：改回 `writeFileSync` 时 905 次读出现 111 次半写/缺失并真红。
- `postmortem/0021` 与本条 TODO `U-44` 共同留档；复跑命令：
  `npx vitest run packages/core/test/agent/ports.test.ts packages/cli/test/ports.test.ts`。

## Lessons

1. **外部命令的输出粒度不等于产品模型的粒度**：`lsof` 给 socket，用户要端口；解析层必须显式完成这层归并。
2. **“完全相同的对象”是去重契约的强信号**：当输出里出现字段全等的条目，先问它是否代表同一件事，而不是接受它。
3. **旧持久化数据要跟着新契约修**：只修实时采集会留下历史重复基线，读侧兼容才能让计数真正收口。
4. **测试不能把缺陷当契约**：原有期望数组逐字包含双栈两行，导致缺陷长期绿灯；回归判据要盯用户可见的唯一性。
