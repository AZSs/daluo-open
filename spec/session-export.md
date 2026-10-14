# 会话日志导出（`GET /sessions/export`）

> 状态：**proposed（2026-09-15）**。`TODO.md`「对齐 dsh Web 端」里程碑 **M2-13**。
> 判据（TODO 原文）：**导出与 JSONL 真相逐字一致**。

## Problem Statement

会话的唯一真相是 `.daluo/sessions/*.jsonl`，但没有任何**导出通路**：
UI 要「导出这个会话」（dsh 的会话菜单里有它），用户要备份/带走，出问题时还要把日志交给别人看。
命令行 `cat` 能凑合，但导出需要三件 `cat` 给不了的东西：**同一道路径门**（那是用户可控的文件名）、
**认证**（HTTP 侧）、以及**一个可断言的「这就是真相」**。

## Solution

### 决策 1：导出**原样回吐文件字节**（不做「读进来再序列化」）

`GET /sessions/export?session=<会话文件名>` → 200，body = 该文件的**字节原样**：
`content-type: application/x-ndjson; charset=utf-8` + `content-disposition: attachment; filename="<basename>"` + `content-length`。

**为什么必须是字节而不是重新序列化**（这是本里程碑唯一的实现要点）：把日志 parse 成事件数组再
`JSON.stringify` 回去，看起来「内容一样」，实际会丢/改：首行格式头（`{"$daluoFormat":1}` 不是事件，
parse 时就被剥离）、字段顺序、空白与转义形式。**判据是逐字一致，所以实现只能是字节搬运。**

**与 dsh 的分歧（如实记）**：dsh 的导出是**打 ZIP**（`session-log-export/src/archive.ts` 的
`streamSessionLogZip` + 压缩级别配置 + `flushLiveSessionLog` + `SESSION_LOG_FILENAME`，
路由 `/api/session.export`）。我们**不做压缩**：压缩属于传输关切，而本里程碑的判据正是字节一致——
套一层 ZIP 会把判据本身遮住。要压缩时它是**外层**（对导出结果再压），不是这一层的事。

### 决策 2：门与认证沿用既有约定，不新开

- **同一道路径门**：`session` 走 `resolveSessionFile`（basename + `isWithinDir` + realpath 后判包含）——
  这是**唯一会回吐文件内容**的端点，门必须与 `/events`、`/chat`、`/answer` 完全一致（越界 → 400）。
- 需要 cookie（围栏 + 会话 cookie），与其它端点相同。
- 缺 `session` / 非 `.jsonl` / 含分隔符 → 400；文件不存在或不可读 → **404**（不静默回空体）。

### 决策 3：运行中导出 = 可能撞上「正在写的尾行」，且这是**可接受且可验证**的

daluo 的写入侧每条事件都 `fsync`（`log-io.ts` 的 `appendEventLine`），所以**不存在「未落盘」的缓冲**——
dsh 需要 `flushLiveSessionLog` 是因为它的写入侧有缓冲；我们不需要。
但**并发读**仍可能看到正在写入的那一行（半行）。这不影响正确性：

- 导出的字节是**当时的真相**（不做补写、不做截断——任何「修正」都会破坏逐字一致）；
- daluo 的读侧**容忍末行撕裂**（`spec/jsonl-store.md` 的 torn tail：`EventLog.restore` 会截掉残行并告知），
  故导出的字节能**原样回灌**成一个合法会话——这条用判据 2 钉住。

## Testing Decisions

1. **字节一致（判据核心）**：真起服务跑一个会话 → `GET /sessions/export` → 与磁盘上的文件
   **逐字节比较**（`Buffer.equals`，不是「看起来一样」）。这条会同时钉住「首行格式头没丢」。
2. **回灌等价**：把导出的字节写成新文件 → `EventLog.restore` 成功且**事件序列与原文件一致**
   （导出是可用真相，不是一段装饰性文本）。
3. **门/认证**：越界 `session`（`../x.jsonl`、`sub/x.jsonl`、会话目录内指向目录外的软链）→ 400；
   无 cookie → 401；缺 `session` → 400；不存在的文件 → 404。
4. **响应头**：`content-disposition` 带**正确的 basename**（浏览器据此命名下载文件）、`content-type` 是 ndjson。

**变异记录**（断言式：命中恰好 1 次 + 还原核 md5 + 前后基线）：
① 去掉路径门（`session` 直用）→ 判据 3 红；② 改成「读快照再序列化」→ 判据 1 红（丢格式头）；
③ 文件不存在也回 200 空体 → 判据 3 的 404 红。

## 演进

- **2026-10-13（`G8-26`，CLI 薄壳落地）**：把 Out of Scope 第 3 条那一笔补上 —— `daluo log [<会话文件>] --export`。
  - **同一语义**：字节原样回吐（`readFile` → **独立字节口** `io.outBytes`），**不做**「读进来再序列化」；
    判据与 HTTP 侧同款（`Buffer.equals`，丢首行格式头当场红）。
  - **通道分离**：人类可读的行出口（`io.out`，逐行 + 补换行）与导出字节口（不补换行、不转码）分开 ⇒
    导出档 stdout 上**只许有字节**，表头 / 尾行渲染 / 提示一条都不混入。无会话时提示走 **stderr** 并以
    输入错误（`EXIT.input` = 42）收尾，而不是把「无历史会话」混进导出流。
  - **互斥**：`--repairs` / `--export` / `--lines` 三者互斥（静默取其一 = 脚本拿到「不是它要的那段」却无从察觉）。
  - **为什么不是 `cp`**：`--export` 复用 `daluo log` 既有的**会话名解析门**（`resolveResumeTarget`：basename 补
    `.daluo/sessions/` 前缀）与**缺省取最近会话**，并沿用本仓退出码契约 —— `cp` 给不了这三件。
  - **不做**：ZIP/压缩（同决策 1）、多会话批量导出（Out of Scope 第 2 条）、导出审计（第 4 条）。
  - **测试**：`packages/cli/test/log-export.test.ts`（5 条）—— ① 与磁盘逐字节一致 + stdout 无别行 + 源文件未动；
    ② 导出字节可**原样回灌**（`EventLog.restore` 事件序列一致）；③ 缺省取最近 + 无会话 ⇒ 42 且 stdout 零字节；
    ④ 与 `--lines`/`--repairs` 互斥；⑤ 会话不存在 ⇒ 42 + stderr。
  - **行号**：`spec/side-channel-fail-safe.md` 引用的 `cli/src/log.ts:164` 随本片位移到 `:174`（**已同步更正**）；
    `run.ts` **零位移**（仍 369 行、既有 7 处行号引用一字未动）。

## Out of Scope（本文不排，附理由）

1. **ZIP/压缩导出**：见决策 1（压缩是外层关切，且会遮住本里程碑的判据）。真需要时另立一项。
2. **多会话批量导出 / 附件打包**：要设计打包格式与体积上限，与「单会话真相」是两件事。
3. ~~**CLI 子命令**（`daluo session export`）：本地场景 `cp` 就够了，HTTP 才是缺的那条路；真要做也应是同一
   实现的薄壳（下一笔，若有人要）。~~ **已做（2026-10-13，`G8-26`）**：落在 `daluo log --export`
   （**不是** `daluo session export` —— `daluo log` 才是会话日志检视的家，三出口同处）。见下方「演进」。
4. **导出历史/审计**（谁导出了什么）：导出是读操作，不落日志——**如实记**：它不进会话真相
   （若将来要审计，应是一个独立通道，不是塞进被导出的那份日志）。

## 演进：**先预扫体积** + 诚实响应头（2026-10-14，`G2-41`）

**缺口**：`/sessions/export` 此前是 `readFile(exportFile)` 一把梭 —— 一份几百 MB 的会话会把**整个文件**
拉进内存（并且按住事件循环），而客户端还在傻等：一次导出变成一次内存事故，且**没有任何体积上限**。

**落法**：

- **先 `stat` 再看**：缺失 ⇒ 404（原样）；体积 > 上限（缺省 **64 MiB**，`DaluoServerOptions.maxExportBytes`
  可注入）⇒ **413 + 一个字节都不读**。判据只注入上限（1 KiB），不写 64 MiB 夹具 —— 那才是「可注入」的用处；
- **边界是「超过」而不是「达到」**：体积 == 上限放行（判据专钉，免得实现悄悄改成 `>=`）；
- **读用流**（`createReadStream` 转 `ReadableStream`）：体积已过门，但仍不该为一次下载把整份塞进内存。
  `content-length` 取自 `stat`，字节仍与磁盘**逐字一致**（既有判据 1 继续绿）；
- **两个响应头在成功与 413 上都出现**（脚本两端读同一组头，不必分叉）：
  `x-daluo-bytes` = **原始体积**；`x-daluo-excluded` = **排除清单**。

**「排除清单」在本仓写成 `none`（如实记）**：`G2-41` 的原话是「把**排除清单**与原始体积写进响应头」——
那是**多文件打包导出**（上游导出工作区，排除 `node_modules`/`.git` 之类）的形态；本仓的导出是**单会话文件**，
**没有任何排除项**，于是如实写 `none`，而不是留空或省略那个头（留空会让人分不清「没有排除」与「这家不报排除」）。
`DEFAULT_MAX_EXPORT_BYTES` 也是同理：单文件导出不需要「打包前预扫目录树」，只要挡住「一次拉进内存」这件事。
