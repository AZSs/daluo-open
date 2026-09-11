/**
 * 目录信任（spec/onboarding.md 批次3）：首次在陌生目录运行时确认，对齐上游的 trust dialog。
 *
 * **防的真实攻击面**（不是形式主义）：
 * - 项目级 `.daluo/skills/<name>/SKILL.md` 会**自动列进模型视野**（listing），模型可能加载并照做；
 * - 项目 `.daluo/memory.jsonl` 会被**自动 recall 注入**上下文；
 * - 项目 `.env` 可设 `DALUO_PROFILE` 等配置。
 *
 * 即：`git clone <陌生仓库> && daluo run ...` 等于让仓库内容进入 agent 决策链。
 * 对齐 claudecode 的定位——**trust 是安全边界**，与「工具执行权限」（daluo 的 policy profile）
 * 是两回事：profile 管「放行能不能自动」，trust 管「这个目录的东西能不能被读进来」。
 *
 * **信任状态存用户级配置**（`~/.config/daluo/config.json`），**绝不放项目内**——
 * 放项目里等于让陌生仓库自己签发信任状，防线归零（claudecode 也是存 `~/.claude.json`）。
 */
import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'

import { configFilePath, loadUserConfig, saveUserConfig, userConfigDir, type UserConfig } from './user-config.ts'

/** 从 dir 向上找 git 仓库根（含 `.git`）；找不到返回 dir 自身。 */
async function findGitRoot(dir: string): Promise<string> {
  let cur = dir
  for (;;) {
    if (existsSync(join(cur, '.git'))) return cur
    const parent = dirname(cur)
    if (parent === cur) return dir // 到根仍未找到 → 用原目录
    cur = parent
  }
}

/** 信任粒度：git 仓库用仓库根（子目录共享信任），否则用目录自身。 */
export async function trustRootOf(cwd: string): Promise<string> {
  return findGitRoot(cwd)
}

/** 该目录（或其祖先）是否已信任——父目录信任对子目录生效（对齐上游）。 */
function isTrusted(root: string, trustedDirs: readonly string[]): boolean {
  return trustedDirs.some((t) => root === t || root.startsWith(t.endsWith('/') ? t : `${t}/`))
}

export interface EnsureTrustInput {
  cwd: string
  processEnv: Record<string, string | undefined>
  /** stdin 是否 TTY——非 TTY 不弹（对齐上游：非交互不挂起；CI 用 `--trust` 显式声明）。 */
  isTTY: boolean
  /** `--trust` flag：显式声明信任本目录（CI 场景）。 */
  assumeTrust?: boolean
  configHome?: string
  write?: (s: string) => void
  /** 逐项提问（测试注入；缺省 readline）。 */
  ask?: (q: string) => Promise<string>
}

export interface EnsureTrustResult {
  /** false → 调用方应退出（用户拒绝）。 */
  ok: boolean
  /** 本次是否新记录了信任。 */
  newlyTrusted: boolean
  /** 信任粒度根（提示/调试用）。 */
  root: string
}

/**
 * 确保当前目录可信。
 * - 已信任（含父目录继承）→ 放行不弹
 * - `--trust` → 直接记入并放行
 * - 非 TTY → 放行不弹（无交互通道，不挂起）
 * - TTY + 未信任 → 确认；同意 → 记入；拒绝/EOF → 不放行
 */
export async function ensureTrust(input: EnsureTrustInput): Promise<EnsureTrustResult> {
  const configHome = input.configHome ?? userConfigDir(input.processEnv)
  const file = configFilePath(configHome)
  const root = await trustRootOf(input.cwd)
  const config = await loadUserConfig(file)
  const trustedDirs = config.trustedDirs ?? []

  if (isTrusted(root, trustedDirs)) return { ok: true, newlyTrusted: false, root }

  const record = async (): Promise<void> => {
    const next: UserConfig = { ...config, trustedDirs: [...trustedDirs, root] }
    await saveUserConfig(file, next)
  }

  if (input.assumeTrust) {
    await record()
    return { ok: true, newlyTrusted: true, root }
  }
  // 非交互（管道/CI）：不弹窗不挂起，放行——对齐 claudecode「非交互路径不走 trust 界面」
  if (!input.isTTY) return { ok: true, newlyTrusted: false, root }

  const write = input.write ?? ((s: string) => process.stderr.write(s))
  let close: (() => void) | undefined
  let ask = input.ask
  if (!ask) {
    const { createInterface } = await import('node:readline/promises')
    const rl = createInterface({ input: process.stdin, output: process.stderr })
    ask = (q: string) => rl.question(q)
    close = () => rl.close()
  }

  try {
    write(
      `\ndaluo 要在此目录工作：${root}\n\n` +
        `该目录下的项目技能、项目记忆会被读取并进入模型上下文。\n` +
        `请确认这是你自己创建或信任的项目（clone 来的陌生仓库请先检查内容）。\n\n`,
    )
    for (;;) {
      const line = (await ask('信任此目录？[y/N] ')).trim().toLowerCase()
      if (line === 'y' || line === 'yes') {
        await record()
        write(`\n✓ 已信任 ${root}（记住在 ${file}）\n\n`)
        return { ok: true, newlyTrusted: true, root }
      }
      if (line === '' || line === 'n' || line === 'no') {
        write('\n已取消。\n\n')
        return { ok: false, newlyTrusted: false, root }
      }
    }
  } catch {
    return { ok: false, newlyTrusted: false, root } // EOF/中断 → fail-safe 拒绝
  } finally {
    close?.()
  }
}
