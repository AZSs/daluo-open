# 网页 `!` 本机命令（2026-11-20）

> **需求来源**：用户走查——输入卡里敲 `!git status` 没任何反应（`!` 按钮标题写着「跑本机命令」，
> 但发送路径把它当普通正文发给了模型）。TUI 早在 `spec/tui.md` 刀21 有这条（`!` 整行走本机 shell、
## 不进模型）；本页补网页这一面。

## 契约

`POST /shell`（cookie 或 Bearer，`auth: 'any'`）：

```jsonc
// 请求
{ "command": "git status" }
// 200（命令跑完，无论退出码）
{ "ok": true, "command": "git status", "cwd": "/repo", "exitCode": 0,
  "stdout": "…", "stderr": "", "truncated": false, "durationMs": 42 }
```

- 有界：`command` ≤ **8,000** 字符（空/含 NUL 拒 400）；整体超时 **120s**（超时 `ok:false` +
  `exitCode:null` + `error` 原话）；返回输出合并上限 **64KB**，超了 `truncated:true`。
- 非零退出码**不是 HTTP 错误**：200 + `ok:false` + `exitCode`（`grep`/`git` 这类「失败但输出有用」）。
- 起不来（bash 缺失等）→ 500 + 原话。

## 口径（与 TUI 刀21 对齐）

1. **不进会话日志**：命令没有 assistant 发起 ⇒ 不伪造 `tool-call`（伪造就是伪造溯源）；
   所以**模型看不到**输出，页面必须明说。要让它参与，把输出贴给模型，或让模型自己跑一遍。
2. **不是越权近路**：网页终端面板（`/terminal*`）本来就能跑任意 shell，同一枚 cookie/同一条 loopback 门；
   本端点只是「一次性执行 + 拿回输出」，不新开信任域。
3. **信任面如实记**：能开这个页面的人本来就能在该机器的活动工作区里跑命令；真正的信任决定是
   「要不要把 serve 暴露给别人用」。

## 页面行为

输入卡里以 `!` 开头（只认**第一个非空白字符**）→ 走 `/shell`，不调 `onSend`；
结果卡显示在输入卡内（命令、状态/退出码、stdout+stderr、截断提示、耗时），带「不进会话日志」提示，
可收起。空命令给用法提示、不执行。

## 验证

- `packages/server/test/shell.test.ts`：真跑（stdout/stderr/退出码）、cwd = 活动根、空命令/坏 body 400、
  无身份 401、非零退出码走 200 + `ok:false`。
- 载荷门纯常量：`SHELL_COMMAND_MAX` / `SHELL_TIMEOUT_MS` / `SHELL_OUTPUT_MAX`（上限只有一处真源）。
