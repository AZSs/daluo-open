/**
 * 团队/成员会话的**路径约定**（spec/agent-team.md 决策 28/29）。
 *
 * 为什么在 core（第 7 刀拆出 @daluo/team 后仍留内核）：同⑤ memory 先例——路径约定是
 * 「磁盘布局契约」，消费方横跨内核（runner 的 verifyPromptPersisted）、服务端（/team 面板
 * 的成员会话读取）、引擎包（@daluo/team 的 peer 执行器）。它跟着磁盘走、不跟引擎走；
 * 引擎可换，磁盘上已存在的席位会话不能跟着搬家。
 */
import { createHash } from 'node:crypto'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'

/**
 * peer 会话**基目录**（与 subagent 的 SUBAGENTS_DIR 分离：peer 按**成员名**寻址，subagent 按一次性 id）。
 *
 * 用 tmpdir 与 subagent 一致——**进程内可寻址、OS 重启即清理**（不宣称跨进程持久；
 * 跨进程 mailbox/session 是 spec 明确的 Out of Scope）。
 *
 * **注意**：这是**全局共享**路径，且**只是基目录**——临时成员会话实际落在
 * `PEERS_DIR/<项目键>/` 下（见 `projectKeyOf`）。测试**不得** delete 它——那会删掉别处
 * （另一个进程/另一个测试文件）正在运行的 peer 会话。真实事故（2026-09-11）：组队审查
 * 运行期间跑 `npm run test`，`team-e2e` 的 afterEach `rm -rf PEERS_DIR` 删掉了成员正在写的
 * 会话，导致「初始 prompt 落盘确认」读不回（判 failed）却**已经产出了结果**。
 * 测试请用 `setPeersDir()` 隔离到临时目录。
 */
export const PEERS_DIR = join(tmpdir(), 'daluo-peers')

/**
 * **席位会话**目录（项目级、跨进程持久——spec/agent-team.md 决策 28）。
 *
 * 为什么与 PEERS_DIR 分开：席会是**常设编制**（首场建立、此后场场唤醒复用、上下文需要积累），
 * 「常驻」若只到进程级就等于每重启一次忘光。对齐 claudecode 的布局（实读 `utils/sessionStorage.ts:198-257`：
 * 主会话与子代理 transcript 都在 `~/.claude/projects/<proj>/` 下、子代理嵌在 `<sessionId>/subagents/`，
 * **不是 tmpdir**）；dsh 亦有专门的 `session-persistence` 且 root 可配
 * （`packages/session/session-persistence`，见其测试里 `config: { root: join(root,'sessions') }`）。
 *
 * daluo 的落点：`<项目>/.daluo/seats/<authority>.jsonl`（与主会话同处项目 `.daluo/`）。
 * **临时成员仍走 PEERS_DIR（tmpdir）**——它们是「用完散伙」的（`released`），
 * 持久化只会攒垃圾；这是 daluo 自己的生命周期设计（claudecode 无「临时/常驻」之分）。
 */
export function seatsDirOf(projectDir: string): string {
  return join(projectDir, '.daluo', 'seats')
}

/** 席位会话路径（按 authority 寻址；名字里的分隔符归一化，防逃逸）。 */
export function seatLogFileIn(projectDir: string, authority: string): string {
  const safe = authority.replace(/[/\\]/g, '_').replace(/\.\./g, '_')
  return join(seatsDirOf(projectDir), `${safe}.jsonl`)
}

/** 基目录覆盖（可被测试隔离改写；生产恒为 PEERS_DIR）。 */
let peersDirOverride: string | undefined

/** 覆盖 peer **基目录**（**仅供测试隔离**——避免全局共享路径被测试删除/串扰）。 */
export function setPeersDir(dir: string | undefined): void {
  peersDirOverride = dir
}

/** 当前 peer 基目录（临时成员会话在它下面按项目分桶）。 */
function peersBaseDir(): string {
  return peersDirOverride ?? PEERS_DIR
}

/**
 * 项目身份键——绝对路径的 SHA-1 短摘要（12 hex，跨进程稳定）。
 *
 * **为什么临时成员会话必须分桶**：peer 按**名字**寻址（`reviewer` 恒得同一会话，这正是
 * 「唤醒续跑」的前提），可一旦这个「同名」落在全局共享的 tmpdir 基目录上，两个不同项目
 * 里各自的 `reviewer` 就会读写**同一份会话文件**——B 项目能看到 A 项目的任务文本，跨项目
 * 上下文泄漏。subagent 没有这个问题（会话 id 是一次性 UUID，天然唯一）；peer 既然按名
 * 寻址，就必须显式补上「哪个项目」这一维。
 *
 * 用路径哈希而非 basename：`/work/api` 与 `/home/me/api` 是同名不同项目，不得互撞。
 * 落点仍在 tmpdir（用完散伙，不往项目目录里攒垃圾）——只是 tmpdir 下按项目分桶。
 * 会话持久化的边界不变：仍是进程内可寻址，不宣称跨进程（OS 重启即清理）。
 */
export function projectKeyOf(projectDir: string): string {
  return createHash('sha1').update(resolve(projectDir)).digest('hex').slice(0, 12)
}

/** 临时成员会话目录：`<基目录>/<项目键>`。 */
export function tempPeersDirIn(projectDir: string): string {
  return join(peersBaseDir(), projectKeyOf(projectDir))
}

/** 成员名 → 文件名（分隔符/`..` 归一化，防逃逸出 peer 目录）。 */
function safeMemberFile(name: string): string {
  return name.replace(/[/\\]/g, '_').replace(/\.\./g, '_')
}

/**
 * 项目内临时成员会话路径——**生产走这条**（项目隔离 + 同名可寻址）。
 */
export function peerLogFileIn(projectDir: string, name: string): string {
  return join(tempPeersDirIn(projectDir), `${safeMemberFile(name)}.jsonl`)
}

/**
 * 无项目上下文的回落路径（**仅供未注入解析器的装配方与测试**；生产由 runner 注入
 * `tempLogFile` = `peerLogFileIn(项目目录, 名)`）。**全局共享**——同名跨项目互撞，
 * 故不得用于生产装配。
 *
 * 与 subagent（`sub-<uuid>`，一次性）的关键差别：peer 会话**可寻址**——同名必得同路径，
 * 同一成员跨 run 续跑回到同一会话（可被 `send_message` 投递后唤醒）；但那正是必须按项目
 * 分桶的原因（同名跨项目会互撞）。
 */
export function peerLogFile(name: string): string {
  return join(peersBaseDir(), `${safeMemberFile(name)}.jsonl`)
}
