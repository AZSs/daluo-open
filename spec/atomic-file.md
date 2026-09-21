# 整文件原子写（配置 / 设置）

> 状态：**accepted（已实现）**。对应 `TODO.md` 的 `G3-08`。

## Problem Statement

`saveUserConfig` 与 `saveSettings` 都是**一次性 JSON 快照**：
直接 `writeFileSync(target)` 在崩溃/断电时可能留下 **0 字节或半截 JSON**——下一次读取只能当空配置
（这两个 reader 的容错纪律就是损坏当空），于是用户看起来是“设置全丢了”。
这不是读侧能修的：必须在**写侧**保证目标文件要么是旧内容，要么是完整新内容。

## Solution

`packages/core/src/session/storage/atomic-file.ts`：

1. 在**同目录**创建 `target.<8hex>.tmp`（`open(..., 'wx', 0600)`）；
2. 写入 → `fsync` → `close`；
3. `rename(tmp, target)`；
4. 尽力 `fsync` 父目录（平台不支持则忽略——文件本体已 sync，不会出现半截 JSON）。

### 为什么是同目录

跨目录 `rename` 不保证原子（不同文件系统/挂载点会退化成 copy+unlink）。
同目录能保证 rename 在同一文件系统上执行。

### 为什么 `wx`

临时文件名虽随机，但**撞名必须 fail loud**（几乎不可能，但不是零），不能覆盖别人正在写的文件。

### 为什么 0600

这两个调用方（用户配置/设置）都可能含敏感值：

- 用户配置里有 `apiKey`；
- 设置里有路径、模型、偏好等用户级状态。

tmp 以 `0600` 创建，rename 后目标文件**继承**该权限。这比“先写目标再 chmod”少一个
可见宽权限窗口，也解决 POSIX `writeFile({ mode })` 只在**创建**时生效的问题。

### 崩溃残留 tmp 回收

`cleanupAtomicTempFiles(dir)` 在每次写前执行：

- **只认 `.<8hex>.tmp`**（本模块生成的形态），绝不碰别的临时文件；
- **按 mtime 超时**（缺省 1 小时）清，不按“存在即删”——另一个进程可能正在写自己的 tmp。

清不掉不让本次保存失败（下次保存/启动还会再试）。

## 不适用

- **事件日志**：append-only + torn-tail + 行级 `$sha256` 是另一套纪律，不在本文件。
- **agent 的 `write_file` / `edit`**：那是用户文件，语义由对应工具 spec 决定。

## Testing Decisions

判据（`packages/core/test/session/storage/atomic-file.test.ts`）：

1. 覆盖已有文件：内容替换、0600、不留 tmp；
2. 新文件：自动建父目录；
3. `rename` 失败：原目标不动、tmp 被清掉；
4. 崩溃残留 tmp：超 1h 清掉、新鲜的保留（不误删并行写者）；
5. 只认 `.<8hex>.tmp`，不碰 `config.tmp` / 非 hex 后缀；
6. `atomicWriteFile` 每次写前真清理残留（不是只有独立 cleanup 函数）；
7. `saveUserConfig` 接线：0600、可读回、无 tmp；
8. `saveSettings` 接线：内容/未知键保留、0600、无 tmp。

变异验证（记录于 commit message）：

- **M-A** 去掉 `0600`（用默认权限）⇒ 权限判据红；
- **M-B** 不清理残留 tmp ⇒ 残留回收判据红；
- **M-C** rename 失败后不删 tmp ⇒ “失败不留垃圾”判据红。
