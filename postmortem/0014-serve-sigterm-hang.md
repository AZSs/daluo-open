# 0014 — serve 收到 SIGTERM 后不退：一次没复现出来的收尾卡死

> 状态：已归档（2026-11-26）。触发条件：`CLAUDE.md` 提交前清单第 5 条 —— **真跑验收才暴露的缺陷**。
> **这篇复盘与别的不同：根因没有定位。** 记下来的是「现场、四次失败的复现、以及把它变成可自解释的兜底」，
> 不是「修好了」。

## Executive summary

停一台机器上的三个 daluo 时发现：`serve`（pid 51774）收到**第一次 `SIGTERM`** 之后，
**放掉了 POPO 通道的实例锁、关掉了 3000 端口**（`lsof` 里一条 socket 都不剩），
但**进程本身又活了 2.5 分钟**（`ps` 状态 `S`），第二次 `TERM` 才退。

「锁放了、端口关了」说明 `stopServeServer` 的 `await` 链**跑完了**（放锁在 `dispose` 里、`dispose` 在
`close()` 之后 `await`）；也就是说收尾逻辑本身完成了，是**收尾之后**还有东西吊着事件循环。

四次复现尝试**全部没有复现**（都在 2s 内正常退出）。因此这次不认「修好了」，只做两件事：
①如实记现场；②加一个**只在真卡住时才发动的**兜底（收尾后仍有活动句柄 ⇒ 点名 + 2s 后强制退出）。

## Impact

- **面**：所有 `daluo serve` / `daluo web` 的停止动作（用户按 Ctrl+C 或 `kill`）。不退出意味着
  端口不释放、脚本里的 `kill` 后续步骤拿不到干净状态。
- **表现**：`kill <pid>` 之后进程还在（但端口已关、锁已放），必须再发一次信号或 `-KILL`。
- **阶段**：未能定位引入点（四次复现都在当前 HEAD 上失败）。
- **代价**：一次现场 + 四次定向复现尝试 + 兜底实现与 4 条判据。

## Timeline

- 现场：停 pid 51774（`daluo serve`，:3000）第一次 `SIGTERM` 后锁在 5s 内消失、端口关闭，但进程 2.5 分钟内仍在（`S`、无 socket），第二次 `TERM` 才退 [证据: file packages/cli/src/serve.ts:396]
- 复现①：干净实例（无插件装配、无连接）`SIGTERM` ⇒ **2s 内退出** [证据: file postmortem/logs/0014-repro1-clean.txt:3]
- 复现②：带 POPO 长连接（`phase: connected`、持锁、`lsof` 见 `1.95.22` 连接）`SIGTERM` ⇒ **2s 内退出** [证据: file postmortem/logs/0014-repro2-popo.txt:5]
- 复现③：挂着一条永续 `/events` SSE 再 `SIGTERM` ⇒ **2s 内退出**（`closeAllConnections()` 生效） [证据: file packages/cli/src/serve.ts:246]
- 复现④：经 `/plugin-ui` 触发 9 个插件装配后再 `SIGTERM` ⇒ **1s 内退出**，且收尾后残留的 `TCPServerWrap · TCPSocketWrap · Immediate` 在 1s 内自行释放 [证据: file postmortem/logs/0014-repro4-plugins.txt:2]
- 落法：`收尾兜底()` —— 收尾完成后若 `process.getActiveResourcesInfo()` 非空，挂**已 unref** 的 2s 定时器；到点先点名剩了什么再强制退出 [证据: file packages/cli/src/serve.ts:270]
- 判据 +4（无句柄零噪音 / 有句柄才挂 / unref / **源码级接线**）；变异 4 处全红（去掉调用、兜底不 unref、无句柄也挂、诊断打回收尾后） [证据: file packages/cli/test/serve.test.ts:700]

## Root cause

**未定位。** 已排除的方向（都有实测）：
- 关闭逻辑顺序（`closeAllConnections` → `close` → `await dispose`）：现网代码就是对的 [证据: file packages/cli/src/serve.ts:245]；
- 永续 SSE 吊住 `server.close`：挂着 SSE 也 2s 内退出；
- POPO 长连接的定时器泄漏：带长连接也 2s 内退出；
- 插件装配留下的句柄：走 `/plugin-ui` 触发 9 个插件后仍 1s 内退出。

**唯一确定的观察**：正常收尾之后**确实**还会短暂残留 `TCPServerWrap · TCPSocketWrap · Immediate`，
但它们 1s 内自行释放。现场那次疑似「某个句柄**没有**自行释放」——是哪个、为什么，没抓到
（第一次没想到去 `sample` 它，第二次已经退了）。

## Guardrails added

- `收尾兜底()`：把「某句柄不释放」从**无限挂住**降级为**最多 2s 延迟 + 一行点名诊断**。
  unref 让它平时完全不出现（正常收尾零噪音），只在真卡住时发动。
- **源码级接线判据**：第一版只测函数本身，把调用整段删掉**全绿**（这又是一次「闸没红过」）——
  现在有一条判据钉「收尾之后真的调了它、喂的是真实句柄表」。
- 诊断挪进定时器回调：第一版打在收尾之后，实测每次 `Ctrl+C` 都刷一行（含误报「强制退出」）。

## Lessons

- **没复现就别声称修好了**：这次能做对的是「把不可观测变成可观测 + 有界」，而不是编一个根因。
- **同一个坑反复出现**：「函数测得很细，但产品没调它」已经是本仓第三次（`entry-wiring` 立规的原因）。
  凡是「新加一个收尾/兜底函数」，都要一条接线判据。
- **诊断打在正确的时刻**：打在「可能会走」的分支上会变成噪音；打在「真的走到了」的时刻才有用。
