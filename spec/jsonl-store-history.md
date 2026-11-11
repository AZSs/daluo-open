# jsonl-store.md 的演进记录（2026-11 从 `spec/jsonl-store.md` 迁出）

主文件只留**当前契约**；每次改动追加的「为什么这么改 / 实测读数 / 哪条判据变红」逐字保留在这里。

**这不是删除**：原文每一行要么原样留在主文件、要么原样出现在本文件。判据见
`.scratch/spec-slim/对账.ts`（标题逐条保留 + 逐行多重集对账，零豁免）。

读法：主文件那节只剩「标题 + 2 行指针」，在**本文件里搜那个标题**就落到原文。

---

## 演进：文件身份校验（2026-09-11）


**问题**：`EventLog` 在内存累积事件，`appendEvent` 每次重新 `open`。若文件被**外部删除或替换**，
`open` 会新建空文件 → 从零重写 → **内存态与磁盘态静默分叉**，且磁盘那份残缺的反被 `restore`
当完整日志读回（违反原则①）。

实证：append 2 条 → 外部 `unlink` → 再 append 1 条 → 内存 3 条、磁盘 1 条（`seq=3`）。

**修法**：`FileIdentity`（`dev + ino + size`）。`EventLog` 持有磁盘身份，每次 `append` 前比对，
不符即 **fail loud**（拒写，不静默重建）。

- `dev + ino` 识别「同一路径但换了文件」——删除后重建的 inode 必然不同
- `size` 兜住「同一文件被截断」
- `appendEvent(file, event, expected?)` 的 `expected` 为**可选**：不传保持旧行为，
  强制校验落在 `EventLog` 层（storage 层保持「纯文件读写」定位）

## 演进：IO 纪律收口到 log-io.ts（2026-09-15）


会话日志之外的记忆日志、工作区注册表是另两种真相日志，它们的 JSONL IO 已抽成共享原语
`packages/core/src/session/storage/log-io.ts`（`appendEventLine` / `loadEventLines`）。
此前它只继承了本 spec 纪律的**子集**（版本头 + fsync + 回滚 + 损坏行 throw），缺 torn-tail 两件，
与文件头「同一套 IO 纪律」的自述不符——已补齐对齐：

- **append 前补尾换行**：末字节非 `\n`（上次崩溃留的残行）先补一个换行再写新行——
  否则新事件与残行拼成一行被写坏（与本 spec `appendEvent` 的 torn tail 隔离同款）。
- **load 容忍残尾**：末行 **JSON 解析失败**且前面已有完整事件（崩溃锚点）→ 丢弃该残行不抛
  （`tolerateTornTail` 缺省开，`onTruncated` 供上层告知）；中间行损坏、末行 JSON 合法但
  schema 非法（=逻辑脏数据）、整体非 JSON → 仍 fail loud。

至此三种日志（会话/记忆/工作区）的落盘与读取纪律是**同一份实现**——本 spec 的纪律即 log-io 的纪律，
错误文案/fsync/回滚/残尾任何一处都不再有第二份可漂移的拷贝。

## 演进：行级校验和（2026-09-21，G3-07）


**问题**：torn-tail 只能发现「物理写一半」（JSON 解析失败）；文件身份校验只能发现「整份文件被
外部替换/截断」。**两者都发现不了「这一行 JSON 仍合法、但内容被工具或人改过」**——例如
`session/created` 被改成 `message/user`，seq/ts 都还在，schema 照样 parse 通过，fold 就把这份被改过的
历史当真相继续推。**这类改写比物理残行更危险**：它不会让 `--resume` 失败，只会让推理前提悄悄错。

**修法**：`serializeEvent` 在事件本体之外附一个**存储字段** `$sha256`（sha256 前 16 位十六进制）。
load 读到该字段就重算并比对，不匹配 → `corrupt session log ... 事件校验和不匹配`。

**为什么不用 CRC32**：CRC 只防随机位翻转，防不了「合法 JSON 的有意/工具性改写」（重新排版、字段
顺序调整、语义替换后仍可能碰撞）。sha256-64 足以把这类改动判成不同。

**为什么只取前 16 位十六进制（64 bit）**：控制日志体积（每事件固定 +27 字节）。它不是密码学签名，
不防有能力重算校验和的攻击者；目的是**读侧防篡改/防工具静默改写**。

**为什么是存储字段而不是事件 schema 字段**：`$sha256` 不是会话领域态，是**落盘完整性元数据**。
`SessionEvent.parse` 对它不做契约建模（zod 默认 strip），读回的**事件本体不含它**；fold/seq/类型
均不受影响。这是**格式向后兼容**的：老日志没有 `$sha256` 照读（零迁移），新日志自动带上。

**写侧已有纪律**（G3-07 的另外两件，已在此前实现）：
- `appendEvent`：单事件一次 write + 一次 `fsync`，失败回滚到写前 size，不留半行；
- `appendEvents`：成批已知合法事件（fork 前缀）拼成**一次 write + 一次 fsync**，中断仍是 torn tail
  （不引入新的原子性承诺，也不绕过校验和）。

**判据（+5）**：append 自动带 `$sha256` 且 load 剥掉存储字段（事件不变）/ 老日志无 `$sha256` 照读
（零迁移）/ **★ 内容被外部改过但 JSON 仍合法 → fail loud** / `$sha256` 本身被改坏 → fail loud /
批量 append 同样带校验和（fork 前缀不绕过）。

**变异**：
- **M-A** 写入时不带 `$sha256` ⇒ **4 红**（serialize、append、tamper、batch）；
- **M-B** 读侧不校验 `$sha256` ⇒ **2 红**（tamper、badsum）；
- **M-C** 校验和不匹配也放行 ⇒ **2 红**（同上）。三者 vitest 退出码均 **1**，还原后逐字节一致、27 全绿。
