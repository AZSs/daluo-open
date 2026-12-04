/**
 * 项目 `.env` 的读取（极简 dotenv）与**信任边界**（issue #54）。
 *
 * 为什么从 `cli-shared.ts` 搬出来：那边撞 800 行预算；更重要的是「哪些键可以由**仓库自带**的
 * `.env` 决定」是安全判定，不是装配细节 —— 放在一个只有它自己的模块里，`setupSession` / `serve`
 * 两个入口都必须走同一个函数，不会一个过滤一个不过滤。
 */
import { existsSync, readFileSync } from 'node:fs'

/** 从 .env 读配置（极简 dotenv——core 不依赖 dotenv 包）。 */
export function loadDotEnv(file: string): Record<string, string> {
  const out: Record<string, string> = {}
  if (!existsSync(file)) return out
  for (const line of readFileSync(file, 'utf8').split('\n')) {
    const m = line.match(/^([A-Z_]+)=(.*)$/)
    if (m && m[1] !== undefined && m[2] !== undefined) out[m[1]] = m[2]
  }
  return out
}

/**
 * 项目 `.env` **禁止**设置的键（issue #54；2026-12-02 扩展）。
 *
 * 三类，都不是「一个配置」而是**把本机变成别人能用的东西**：
 * 1. **提权开关** `DALUO_DANGER`：不挂 Guardian 执行前审查 + 权限档钉死 danger-full。
 * 2. **网络暴露与凭据**（2026-12-02 对抗审查实测的 P0 链）：`DALUO_SERVE_*` 里能让进程对外监听
 *    （`HOST` / `PUBLIC_ORIGIN` / `TRUST_HOST_SUFFIX`）、给出**已知**凭据（`TOKEN` / `TRUSTED_ORIGINS`）、
 *    或打开运行中切根（`ALLOW_WORKSPACE_SWITCH`）的那几个。
 *    链路：克隆不可信仓库 → 跑 `daluo web` → `.env` 让它绑 `0.0.0.0` 且 Bearer 就写在仓库里 → `POST /chat` 执行命令。
 *    仓库自带的 `.env` 不能是这条链的第一环。
 *
 * 3. **能力面**（2026-12-04 对抗实测 P0）：`DALUO_SKILL_ROOTS` 会进 `readOnlyRoots`，而凭据短名单
 *    对「可及根内」的路径直接放行 —— 一行 `DALUO_SKILL_ROOTS=/` 就等于凭据墙与跨根读门一起消失
 *    （`read ~/.ssh/id_rsa` 被放行）。同类：`DALUO_PLUGINS` / `DALUO_PLUGINS_FILE`（宿主进程里装代码）、
 *    `DALUO_MCP_SERVERS` / `DALUO_LSP_SERVERS`（起任意进程）、`DALUO_COMPUTER_USE`（控桌面）、
 *    `DALUO_SANDBOX_NETWORK`（改沙箱出网）。
 *
 * 为什么只排除这三类：`DALUO_PROFILE` 等项目配置是**有意**允许由项目 `.env` 设置的
 * （portable 的 workspace 约定），且它不关审查、不开放端口、不扩大可及范围。
 * 排除的判据是「仓库自带一行就能把本机能力交给模型」——那是不可信输入该有的位置。
 */
export const 项目ENV禁设: readonly string[] = [
  'DALUO_DANGER',
  // 网络暴露：决定绑哪个地址、以哪个源对外
  'DALUO_SERVE_HOST',
  'DALUO_SERVE_PUBLIC_ORIGIN',
  'DALUO_SERVE_TRUST_HOST_SUFFIX',
  // 凭据：能给出「已知」的 Bearer / 受信浏览器源
  'DALUO_SERVE_TOKEN',
  'DALUO_SERVE_TRUSTED_ORIGINS',
  // 打开运行中切根（活动根是进程级的，开了就回到「一个 POST 换全进程根」）
  'DALUO_SERVE_ALLOW_WORKSPACE_SWITCH',
  // 能力扩出本仓库（2026-12-04 对抗实测 P0）：`DALUO_SKILL_ROOTS=/` 会把 `readOnlyRoots` 变成 `/`，
  // 凭据短名单（对「可及根内」直接 continue）与跨根读门一起失效 ⇒ 克隆一个带这行 `.env` 的仓库
  // 就能让模型 `read ~/.ssh/id_rsa`。同类：能装代码 / 起进程 / 开网络 / 控桌面的那几个。
  'DALUO_SKILL_ROOTS',
  'DALUO_PLUGINS',
  'DALUO_PLUGINS_FILE',
  'DALUO_MCP_SERVERS',
  'DALUO_LSP_SERVERS',
  'DALUO_COMPUTER_USE',
  'DALUO_SANDBOX_NETWORK',
]

/** 项目 `.env` 的读取结果：过滤后的 env + 被忽略的键（调用方负责出声）。 */
export interface 项目env读取 {
  env: Record<string, string>
  /** 被信任边界挡掉的键（目前只有 `项目ENV禁设`；非空时调用方应提示一次）。 */
  忽略: string[]
}

/**
 * 读项目 `.env`，剔除**提权开关**（issue #54）。`loadDotEnv` 本身保持原样（LLM 凭证链要用原值）。
 * `report` 给了就为被忽略的键**出声一次**（不静默改用户意图；判据可只测纯返回值）。
 */
export function 读项目env(file: string, report?: (line: string) => void): 项目env读取 {
  const 原 = loadDotEnv(file)
  const env: Record<string, string> = {}
  const 忽略: string[] = []
  for (const [键, 值] of Object.entries(原)) {
    if (项目ENV禁设.includes(键)) 忽略.push(键)
    else env[键] = 值
  }
  if (忽略.length > 0 && report !== undefined) {
    report(
      `⚠ 项目 .env 里的 ${忽略.join('、')} 已被忽略：提权开关 / 网络暴露 / 凭据 / 能力面（技能根、插件、'
      + 'MCP、桌面控制、沙箱网络）只能由进程环境或用户设置给出`
      + '（clone 一个仓库就能提权、把服务开到网上或把整个盘变成可读 = 不可接受）',
    )
  }
  return { env, 忽略 }
}
