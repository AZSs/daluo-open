# 归档会话日志的压缩出口

## Problem Statement

`daluo session archive` 只改**可见性**（append 一条 `session/archived`）—— **文件一个字节不动**。
于是「归档」对磁盘**没有任何回收作用**，而归档正是给「旧会话不再动」这个场景用的。

上游 dsh 的切法值得抄：`JsonlCompression = 'zstd' | 'none'`，物理后缀 `.jsonl.zstd` / `.jsonl`
—— **编码与格式正交**：格式没变，变的只是「这一串字节怎么躺在盘上」，**读侧按后缀选解码**。

## 决策

### 1. 只压**已归档**（不再 append）的日志；活动日志保持明文

压缩与「真相可 append / 可 grep」是冲突的。本仓的选择是把冲突**挡在门外**而不是折中：

- `daluo session compress <文件>` 要求该会话 `archived: true`，否则**拒**并指路 `daluo session archive`；
- **压缩件不可 append**：`openForAppend` 见到压缩后缀**直接抛**，错误里给出补救（`daluo session decompress`）。

### 2. 编码：Node 内置 zstd（零依赖）

`node:zlib` 的 `zstdCompressSync` / `zstdDecompressSync`（Node ≥ 22.15 / 23.8；本仓实测 v26 有）。
运行时没有 ⇒ **fail-soft 不压缩**并如实报原因（**不偷偷换个编码**：后缀说了是 zstd，就必须是 zstd）。

### 3. 四条判据（照 codex `compression.rs` 的形状，逐条落）

| 判据 | 落点 |
|---|---|
| **换一层编码必须保身份** | 压缩件保留原件的 `mtime`（`utimes`）与**权限位**（`writeFile(..., { mode })`）—— 默认 0644 会把「只有我能读的日志」变成人人可读 |
| **替换前身份 CAS** | 重 `stat` 原件，`(size, mtimeMs, mode)` 任一变化 ⇒ **不替换**、原件不动、tmp 清掉（否则会把期间新写的事件压丢） |
| **解码校验通过才删原件** | ① 内存里「压→解」逐字节比对（`压缩并校验`）；② **落盘那份**也解回来再比一次；两步都过才 `rename` + `unlink` 原件 |
| **残留 tmp 按龄回收** | 写到 `<file>.jsonl.zstd.zstd.tmp`；崩了留着 —— 由 `daluo gc` 的 `atomic-temp` 档按龄收（`spec/session-gc.md`） |

### 4. 读侧：编码与格式正交

- `loadEventsDetailed` / `readTailEvents`（`storage/jsonl.ts`）**按后缀解码**；尾读对压缩件退化为
  「整体解压后再取尾」——**如实记**：这是 O(全文) 的代价，换来的是「不假装能随机访问压缩字节」。
- **枚举侧单一来源**：`是会话日志名(name)`（认 `.jsonl` 与 `.jsonl.zstd`），全仓 8 处枚举（`ls` / `usage` /
  `log` / `doctor` / server / search index / gc 的引用扫描）都换成它 —— 否则压缩过的会话会从列表里**消失**，
  而那是「静默丢历史」。
- `daluo gc` 的**引用扫描也要解压**：否则「被压缩日志提到的溢出件」会被误判成孤儿 —— 那是**删错东西**。

### 5. 解压回明文

`daluo session decompress <文件>`：同样保 mtime 与权限位。**要 `--resume` 续跑就得先解**
（压缩件不可 append 这条纪律的补救出口）。

## Testing 判据

`core/test/session/compress.test.ts` 7 条 + `cli/test/session.test.ts` 1 条：
往返等价（事件逐条相同、尾读也走解码）· **保身份**（mtime + 权限位）· **压缩件不可 append**（错误指路 decompress）·
解压回明文逐字节相同 + 再压幂等拒 · **CAS 拒绝**（原件被改过 ⇒ 不替换、原件还在、无 tmp）·
**判据 3 直测**（编码器给不出等价内容 ⇒ 判失败）· 坏压缩件读起来**抛**（不静默给半个会话）·
CLI：**未归档 ⇒ 42 并指路** / 归档后压缩 ⇒ **枚举侧照样看得到**（`ls --archived`）/ 解压回明文。

**变异 3/3 真红**：去掉权限位 ⇒ 保身份判据红；关掉 CAS 比较 ⇒ CAS 判据红；关掉解码校验 ⇒ 判据 3 直测红。

## 边界（如实记）

- **不做自动压缩**：什么时候压是用户的决定（归档之后、磁盘紧张时）；本仓只提供出口。
- **`.repairs` 旁路账本不压**（它极小，且是审计材料）；压缩只作用于会话日志本体。
- **不改格式、不加新的读入口**：`isSessionLogName` 之外没有第二套命名知识。
