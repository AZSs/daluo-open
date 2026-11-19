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
 * 项目 `.env` **禁止**设置的键（issue #54）。
 *
 * `DALUO_DANGER=1` 不是「一个配置」而是**提权开关**：不挂 Guardian 执行前审查 + 权限档钉死
 * danger-full。它只能来自进程环境/用户设置——否则 CI 里克隆一个不可信仓库并 `daluo run`，
 * 非 TTY 的 trust 检查本来就直接放行，仓库自带的 `.env` 再静默提权，整条链没有一步需要人确认。
 *
 * 为什么只排除这一个：`DALUO_PROFILE` 等项目配置是**有意**允许由项目 `.env` 设置的
 * （portable 的 workspace 约定），且它不关审查；只把「关审查」这一档排除在仓库可写范围之外。
 */
export const 项目ENV禁设: readonly string[] = ['DALUO_DANGER']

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
    report(`⚠ 项目 .env 里的 ${忽略.join('、')} 已被忽略：危险模式只能由进程环境/用户设置开启（clone 仓库即可提权 = 不可接受）`)
  }
  return { env, 忽略 }
}
