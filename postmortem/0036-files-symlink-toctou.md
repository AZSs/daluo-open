# 0036 — 工作区文件面 symlink TOCTOU 越界读/泄露元数据

> 冻结于 2026-12-08。GitHub #142 用真实工作区 + 原子 symlink 换靶稳定复现：`/file` 回吐根外文本、
> `/file/raw` 回吐根外原始字节、`/file-version` 泄露根外 size/mtime。体例见 `spec/postmortem.md`。

## Executive summary

三条文件读面都先 `resolveWorkspacePath` 做 realpath 包含判定，但返回的是路径字符串；随后的读取/探测
再按该路径 `open`/`stat`。攻击者在两次路径解析之间原子替换 symlink，第二次解析落到工作区外。修复是
复用静态面的 fd 身份复核：打开 fd → realpath 仍在根内 → lstat(real) 非软链 → dev/ino 与 fd 一致；
文本/原始字节只从 fd 读，版本探针只信 fd 的 fstat。

## Impact

- 影响面：`GET /file`、`GET /file/raw`、`GET /file-version`；只需工作区可写 + 已认证 cookie。
- 严重度：高。前两者直接泄露根外文件内容；版本面泄露 size/mtime，可被用于探测。
- 未波及：列表面、路径形状门、分页/大小上限、文本解码与原始 MIME。

## Timeline

- 2026-12-07：GitHub #142 报告 `/file` 500 次第 68 次回 `OUTSIDE_SECRET`。 [证据: file packages/server/test/files.test.ts:476]
- 同日：补充 `/file/raw` 原始字节与 `/file-version` 元数据同根因证据。 [证据: file packages/server/src/files.ts:189]
- 2026-12-08：三条面统一走 `openVerifiedStaticFile`；文本/字节读 fd、版本用 fd fstat。 [证据: file packages/server/src/files.ts:300]
- 同日：新增三端点真实 HTTP 原子换链压力判据；files/static/tool-assembly 38/38。 [证据: file packages/server/test/files.test.ts:476]

## Root cause

**共因：校验的是路径，读取的是另一次路径解析。** `resolveWorkspacePath` 的 realpath 检查只能证明
**那一刻**路径指向根内；`open(file)`/`stat(file)` 会重新解析 symlink。最终安全边界必须在 fd 上：
打开后复核 realpath 在根内、`lstat(real)` 非软链、dev/ino 与 fd 一致，之后只从 fd 读/取 fstat。
版本探针虽然不返回内容，也必须用 fd 的元数据，否则 size/mtime 仍会泄露根外目标。

为什么此前没抓到：既有判据只测“软链一开始就指向外面”的静态场景，realpath 直接拒绝；没有覆盖
“校验通过后再换靶”的 TOCTOU，也没有把三条读面视为同一类边界。

## Guardrails added

- `files.ts` 新增统一的 `打开工作区文件`：路径门后调用 `openVerifiedStaticFile(file, root)`。
- `readWorkspaceText` / `readWorkspaceBytes` 只从复核过的 fd 读；`statWorkspaceVersion` 只信 fd fstat。
- 错误分档保留：非普通文件 400 `not-regular-file`；打不开/身份不符 404 `not-found`。
- 判据：`/file`、`/file/raw`、`/file-version` 在 symlink 原子换链压力下不泄漏内容/尺寸、不 500。
- `spec/web-files.md` 路径门补 fd 身份复核；TODO `U-59` 与本文留档。

## Lessons

1. **三条读面共享同一根因时，要一起收口**：内容、原始字节、元数据都不能按路径二次解析。
2. **元数据也是泄露面**：size/mtime 足以探测根外文件，不能只守正文。
3. **路径门之后仍可能换靶**：安全边界要落到 fd/inode，而不是校验过的字符串。
4. **端到端压力判据要覆盖多个读写形态**，只测 `/file` 会漏掉 raw 与 version。
