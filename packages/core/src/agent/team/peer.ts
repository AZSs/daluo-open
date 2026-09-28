/**
 * peer 执行器（spec/agent-team.md 决策 7）：对等成员的会话执行 + teamDepth 防递归。
 *
 * **为什么不是 runSubagent**：subagent 是「派一次活拿结果」的从属执行体——工具面被收窄且
 * **不继承 subagent 能力**，「子 run 不 enable」的硬编码单层防线正建立在这一点上。
 * peer 恰恰相反：它是对等成员，必须保留**团队工具面**（发消息 / 认领任务板），
 * 否则 mailbox 与 task board 无消费者，Teams 退化成 subagent。
 * peer 保留了团队能力 → 旧防线失效 → 换成这里的显式深度控制。
 *
 * **防线是结构性的**：超深时由装配方**不注册** `spawn_teammate`（模型看不到该工具），
 * 而非调用后才拒。TeamService 的 `TEAM_LEAD_REQUIRED` 是第二道防线，两者并存。
 */
import { createHash } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { tmpdir } from 'node:os'

/**
 * 组队深度上限（spec/agent-team.md 约束表：`teamDepth` 缺省 1）。
 * Root/Lead = 深度 0；peer = 深度 1（扁平花名册的深度表达——成员不能再组队）。
 */
export const TEAM_MAX_DEPTH = 1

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

/** 该深度是否还能组队（Root 0 可 / peer 1 不可）。 */
export function canSpawnTeam(depth: number): boolean {
  return depth < TEAM_MAX_DEPTH
}

/** 注入的执行器（装配方复用 AgentRunner.run——解 peer→runner 循环依赖，对齐 subagent 的 deps seam）。 */
export interface RunPeerDeps {
  /**
   * 跑一次成员会话，返回其回复（供 Lead 收集产出）。
   * 装配方在此把 depth/teamTools 落到真实 RunInput（本模块不 import runner，避免循环依赖）。
   */
  run: (input: {
    name: string
    prompt: string
    context: 'fresh' | 'fork'
    /** 成员专属模型（缺省 = 会话模型）。装配方据此换 LlmClient（spec 决策 9 异构议事会）。 */
    model?: string
    /** peer 的会话深度（已 +1）。 */
    depth: number
    /** 可寻址的持久 session 路径（同名 = 同会话）。 */
    logFile: string
    /** 是否携带团队工具面（peer 恒 true——保留此位是为了让装配方显式看到该决策）。 */
    teamTools: boolean
    /** 成员专属中断信号（`interrupt_agent` 用；装配方须贯穿到会话 run）。 */
    signal?: AbortSignal
    /** 成员种类（决定会话落点：seat 持久 / temp 临时——决策 28）。 */
    kind: 'temp' | 'seat'
    /**
     * **哪一次调用派的**（S-06）：`spawn_teammate` 那一次 tool-call 的 id（dispatch 注入）——
     * 装配方把它贴进成员的权限请求来源（`origin.parentToolCallId`）。拿不到就不带。
     */
    parentToolCallId?: string
  }) => Promise<string>
  /** 当前深度（Root/Lead 传 0）。 */
  depth: number
  /**
   * 席位会话路径解析（装配方注入——本模块不知道项目目录）。
   * 缺省回落到 PEERS_DIR（未注入 = 席位也临时；既有调用方行为不变）。
   */
  seatLogFile?: (authority: string) => string
  /**
   * 临时成员会话路径解析（装配方注入——本模块不知道项目目录）。
   * 缺省回落到 `peerLogFile`（全局共享——**同名跨项目互撞**，仅测试/未装配场景可用）。
   */
  tempLogFile?: (name: string) => string
}

/**
 * 造一个 `runPeer`——供 TeamService 的 `spawnPeer` 缝注入（见 service.ts TeamServiceOptions）。
 *
 * 每次执行把深度 +1 下传，且**恒保留团队工具面**：peer 是对等成员，不是从属子代理。
 * 返回成员回复——TeamService 经 `spawnTeammate` 回给 Lead（成员产出回流）。
 */
export function createRunPeer(
  deps: RunPeerDeps,
): (name: string, prompt: string, context: 'fresh' | 'fork', model?: string, signal?: AbortSignal, kind?: 'temp' | 'seat', parentToolCallId?: string) => Promise<string> {
  const depth = deps.depth + 1
  return async (name, prompt, context, model, signal, kind, parentToolCallId) => {
    const resolvedKind = kind ?? 'temp'
    // 席位走装配方注入的项目级路径（跨进程持久，决策 28）；临时成员走装配方注入的
    // **项目分桶**路径（决策 29，仍在 tmpdir——用完散伙，但不与别项目同名互撞）。
    // 未注入对应解析器时回落到 peerLogFile（全局共享；既有行为不变——测试与未装配场景）。
    const logFile = resolvedKind === 'seat'
      ? (deps.seatLogFile?.(name) ?? peerLogFile(name))
      : (deps.tempLogFile?.(name) ?? peerLogFile(name))
    mkdirSync(dirname(logFile), { recursive: true })
    return deps.run({
      name,
      prompt,
      context,
      ...(model ? { model } : {}),
      depth,
      logFile,
      teamTools: true,
      ...(signal ? { signal } : {}),
      kind: resolvedKind,
      ...(parentToolCallId ? { parentToolCallId } : {}),
    })
  }
}
