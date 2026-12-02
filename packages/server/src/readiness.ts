/**
 * **就绪探针**（`spec/web-readiness.md`，2026-12-02，下游审查清单 #7）：`GET /ready` 查四件便宜的本地事实，
 * **不打模型**；`/health` 一个字不动（存活端点不查依赖——依赖一抖就把好容器重启一遍是常见错法）。
 *
 * 为什么是纯函数 + 壳：四项检查各自要能独立配阴性样本（根没了 / 只读挂载 / 凭据不全），判据直接喂输入，
 * 不必起服务；路由只负责把 `activeRoot` / 配置目录 / 配置面 env / 用户配置里的提供方这几件**装配期事实**喂进去。
 *
 * **低细节**：响应不带绝对路径、token、缺了哪个键——它免认证，谁都看得到（参考 LiteLLM 的 readiness 载荷口径）。
 * **要判「模型通不通」不在这里**：那需要真打一次，归 `POST /provider/test`（要认证、有成本）。
 */
import { accessSync, constants, existsSync, mkdirSync, statSync } from 'node:fs'
import { join, sep } from 'node:path'

import { loadLlmConfig } from '@daluo/core'

import { json } from './http-primitives.ts'
import type { RouteDef } from './routes.ts'

export type ReadinessCheck = 'ok' | 'missing' | 'unreadable' | 'read-only' | 'not-configured'

export type ReadinessName = 'workspace' | 'sessions' | 'config' | 'llm'

export interface ReadinessReport {
  status: 'ready' | 'not_ready'
  checks: Record<ReadinessName, ReadinessCheck>
}

export interface ReadinessInput {
  /** 活动工作区根。 */
  root: string
  /** 用户级配置目录（设置页要往这里落盘）。 */
  configDir: string
  /** 配置面 env（宿主合成的那份；三键从这里认）。 */
  env: Record<string, string | undefined>
  /** 用户配置里当前提供方是否带 key（读文件是异步的，由壳层算好喂进来——纯函数只认布尔）。 */
  userProviderConfigured: boolean
}

/** 活动根存在且是可读目录。 */
function 工作区(root: string): ReadinessCheck {
  try {
    if (!existsSync(root)) return 'missing'
    if (!statSync(root).isDirectory()) return 'unreadable'
    accessSync(root, constants.R_OK)
    return 'ok'
  } catch {
    return 'unreadable'
  }
}

/**
 * `<根>/.daluo/sessions` 建得出来且可写——与首次 `/chat` 落会话时做的是同一件事（`mkdir -p` 幂等）。
 * **根不在时不建**（否则探针自己把缺失的根补出来了，`workspace` 那条检查就被它掩盖）。
 */
function 会话目录(root: string): ReadinessCheck {
  try {
    // 根不在 ⇒ 报 `missing`（2026-12-02 对抗审查）：报 `read-only` 会让编排器以为「挂载是只读的」，
    // 而实际是工作区没了，处置完全不同。
    if (!existsSync(root)) return 'missing'
    const dir = join(root, '.daluo', 'sessions')
    mkdirSync(dir, { recursive: true })
    accessSync(dir, constants.W_OK)
    return 'ok'
  } catch {
    return 'read-only'
  }
}

function 配置目录(configDir: string, root: string): ReadinessCheck {
  try {
    // **不许把丢失的工作区根建出来**（2026-12-02 对抗审查）：配置目录若落在根之下、而根已经不在，
    // `mkdir -p` 会顺手创建根，`workspace=missing` 于是被探针自己掩盖。这种配置下直接报 `missing`。
    if (!existsSync(root) && (configDir === root || configDir.startsWith(root.endsWith(sep) ? root : root + sep))) return 'missing'
    mkdirSync(configDir, { recursive: true })
    accessSync(configDir, constants.W_OK)
    return 'ok'
  } catch {
    return 'read-only'
  }
}

/**
 * 凭据齐全 = 配置面 env 三键能解析，**或**用户配置里有带 key 的当前提供方（桌面形态凭据不在 env）。
 * 只看「配没配」，不去连：配了但 key 是错的归 `/provider/test`。
 */
function 凭据(env: Record<string, string | undefined>, userProviderConfigured: boolean): ReadinessCheck {
  try {
    loadLlmConfig(env)
    return 'ok'
  } catch {
    return userProviderConfigured ? 'ok' : 'not-configured'
  }
}

/** 求值就绪（纯函数、同步、无网络）：四项全 `ok` 才 ready。 */
export function evaluateReadiness(input: ReadinessInput): ReadinessReport {
  const checks: Record<ReadinessName, ReadinessCheck> = {
    workspace: 工作区(input.root),
    sessions: 会话目录(input.root),
    config: 配置目录(input.configDir, input.root),
    llm: 凭据(input.env, input.userProviderConfigured),
  }
  const ready = (Object.keys(checks) as ReadinessName[]).every((name) => checks[name] === 'ok')
  return { status: ready ? 'ready' : 'not_ready', checks }
}

export interface ReadinessRouteDeps {
  root: () => string
  configDir: () => string
  env: Record<string, string | undefined>
  /** 用户配置里当前提供方是否带 key（读文件，异步；失败当没有——配置坏了不该让探针 500）。 */
  userProviderConfigured: () => Promise<boolean>
}

/** `GET /ready`：免认证；围栏例外 `readiness`（对外模式下不判 Host——kubelet 直连 Pod IP）；全过 200，否则 503。 */
export function readinessRoute(deps: ReadinessRouteDeps): RouteDef {
  return {
    method: 'GET',
    path: '/ready',
    auth: 'public',
    fence: 'readiness',
    run: async () => {
      const report = evaluateReadiness({
        root: deps.root(),
        configDir: deps.configDir(),
        env: deps.env,
        userProviderConfigured: await deps.userProviderConfigured(),
      })
      // 503 的 `code` 由 `withErrorCode` 按缺省表补成 `service-unavailable`；`error` 是 spec/web-errors 对 4xx/5xx 的
      // 必备字段（2026-12-02 对抗审查：此前只回 {status,checks,code}）。文案保持低细节：只列失败的检查名。
      const 失败 = Object.entries(report.checks).filter(([, v]) => v !== 'ok').map(([k]) => k)
      // `no-store`：探针结果是即时事实，被中间层缓存会让编排器读到过期的「就绪」
      const 头 = { 'cache-control': 'no-store' }
      return report.status === 'ready'
        ? json(200, report, 头)
        : json(503, { error: `未就绪：${失败.join('、')}`, ...report }, 头)
    },
  }
}
