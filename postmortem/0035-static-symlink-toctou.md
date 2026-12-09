# 0035 — 静态挂载 symlink TOCTOU 可读根外文件

> 冻结于 2026-12-08。GitHub #143 用真实 public 静态挂载 + symlink/rename 压力复现：700 次请求中
> 第 39 次回吐根外 `STATIC_OUTSIDE_SECRET`。体例见 `spec/postmortem.md`。

## Executive summary

静态路径门用 `realpath` 与 `stat` 确认候选文件在挂载根内，但返回的是**路径字符串**。真正读取时
`readStaticFile` 重新 `open(path)`，插件资产也重新 `stat(path)+createReadStream(path)`。校验与打开之间
攻击者用原子 rename 把 symlink 指向根外，第二次路径解析就落到 secret。修复是打开 fd 后复核身份，
并只从该 fd 读取。

## Impact

- 影响面：所有静态挂载与插件静态资产；`auth:'public'` 时无需凭证即可读取根外文件。
- 严重度：高。任意可写工作区进程可把宿主机上 web 服务进程可读的文件通过 HTTP 送出。
- 未波及：路径形状门、404/400/500 分档、MIME/CSP、缓存与 Range 语义。

## Timeline

- 2026-12-07：GitHub #143 报告 symlink 替换下静态端点回吐根外 secret。 [证据: file packages/server/test/static.test.ts:177]
- 同日：定位到 `resolveStaticTarget` 返回路径、`readStaticFile`/`createReadStream` 再按路径打开。 [证据: file packages/server/src/static.ts:290]
- 2026-12-08：新增 `openVerifiedStaticFile`；整读与插件 Range 流都改走 fd。 [证据: file packages/server/src/plugin-page.ts:103]
- 同日：补确定性“resolve 后换外部 symlink”与内部软链阳性判据；核心面 49/49（完整相关面 119 条中既有 SSE 取消抖动 1 条，单跑绿）。 [证据: file packages/server/test/static.test.ts:177]

## Root cause

**共因：把“校验过的路径”当成“校验过的文件”。** 路径是可变命名空间；symlink/rename 能在 check 与 use
之间改变它。安全边界必须落在**打开后的 inode/fd** 上：fstat 的 dev/ino 与 realpath 后的 stat 一致，
realpath 仍在根内，之后只从该 fd 读。`O_NONBLOCK` 同时挡住 FIFO 把请求吊死。

为什么此前没抓到：既有软链判据是静态的“链接一开始就指向外面”，校验阶段就拒绝；没有覆盖“校验通过后
再替换”的 TOCTOU。插件资产的流式路径又各自打开一次，是第二个同形入口。

## Guardrails added

- `openVerifiedStaticFile(file, root)`：fd 打开 → realpath → `verifyOpenedStaticPath`：fstat 普通文件、realpath 在 root 内、`lstat(real)` 拒末段软链、identity 等于 fd、`realpath(real)===real`。
- `readStaticFile(file, root, maxBytes)` 只从该 fd 整读；所有生产调用方必须传挂载根。
- 插件资产 Range/流式改用 `FileHandle.createReadStream`，不再 `createReadStream(path)`。
- 判据：内部软链可读（阳性对照）；resolve 后把 pivot 换成根外 symlink，读取必须拒绝且不回 secret；fd/路径 identity 不符与 realpath 后末段换链都拒；FIFO 立即拒（O_NONBLOCK）。
- `spec/web-static.md` / `spec/plugin-page.md` 同步；TODO `U-58` 与本文留档。

## Lessons

1. **校验路径 ≠ 校验文件**：路径是可变的，安全边界要落到 fd/inode。
2. **TOCTOU 必须用“check 后替换”的样本测**，静态外部软链样本不够。
3. **每个二次打开都是同一类洞**：整读与流式两条路径都要收口，不能只修一条。
4. **fd 身份复核要包含根内 realpath 与 dev/ino 两道**：单看 realpath 或单看 inode 都不够。
