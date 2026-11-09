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
import { mkdirSync } from 'node:fs'
import { dirname } from 'node:path'

import { peerLogFile } from '@daluo/core/internal'

/**
 * 组队深度上限（spec/agent-team.md 约束表：`teamDepth` 缺省 1）。
 * Root/Lead = 深度 0；peer = 深度 1（扁平花名册的深度表达——成员不能再组队）。
 */
export const TEAM_MAX_DEPTH = 1

/**
 * peer 会话**基目录**与全部路径约定已留内核（`packages/core/src/session/team-paths.ts`，
 * 2026-11-05 第 7 刀）：路径是磁盘布局契约，消费方横跨内核（verifyPromptPersisted）/
 * 服务端（/team 面板）/ 本包（peer 执行器），不跟引擎走。这里只留执行器逻辑。
 */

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
