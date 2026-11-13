/**
 * 探测外部 agent 产品：在不在、版本够不够。
 *
 * **判据照抄 dsh-tui 的 claude 后端**（`dsh-TUI/README.md:270` 附近）：
 * 「every candidate has to launch and report a version」——**只找到文件不算**，必须能启动并吐出
 * 版本号才算可用。理由：PATH 上挂着但装坏了（Node 脚本缺 shebang、`.cmd` 指向已删目录）是最常见的
 * 假阳性，把它当成"可用"会让第一次委派以一条看不懂的产品错误收场。
 *
 * **探测结果只服务两件事**：①注册不注册这个工具；②不注册时报什么原因。它**不进 doctor**——
 * 外部 agent 是纯工具形态（`packages/lsp/src/index.ts:9-12` 的判据三条全不命中），
 * 探测不该搭宿主面的车。
 */
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)

/** 本包认识的产品。 */
export type ExternalProduct = 'claude-code' | 'codex'

/** 已验证过的版本下界。低于它不注册（宁可没有，也不要一个会以未知方式坏的能手）。 */
export const MINIMUM_VERSIONS: Record<ExternalProduct, string> = {
  // `--output-format stream-json` + `--permission-mode dontAsk` 是 2.x 的面；
  // 实际验过的版本见 README「验证边界」。
  'claude-code': '2.0.0',
  // 本包用到的 `--ephemeral` 只在较新版本有（`--json` / `--skip-git-repo-check` 老就有）。
  // 最初照抄 DSH 的 0.144.0（那是它 app-server 协议稳定的版本，与本包走的 `exec` 无关），
  // 但 0.144 有没有 `--ephemeral` 我们**没实测过**——不假装支持没验过的版本，宁可明确报 too-old。
  // 0.168.0 是本机实测版本（见 README「验证边界」）。
  codex: '0.168.0',
}

/**
 * 每个产品在 PATH 上的候选名。
 *
 * `.exe` 排在裸名之后、`.cmd` 之前：原生安装的二进制能直接 spawn，`.cmd` 是 npm 全局装的
 * shim——那东西跑不起来（见 `usableCandidates`）。
 */
const CANDIDATES: Record<ExternalProduct, readonly string[]> = {
  'claude-code': ['claude', 'claude.exe', 'claude.cmd'],
  codex: ['codex', 'codex.exe', 'codex.cmd'],
}

/**
 * 实际去试的候选名。Windows 上滤掉 `.cmd`/`.bat`。
 *
 * **为什么不"尽力支持"**：`execFile` 加上 `shell: true` 确实能让 `--version` 探测通过，
 * 但真跑任务是拿用户的**任务文本**当命令行的一部分——`.cmd` 起不来（Node 拒绝批处理），
 * 改用 shell 启动就等于把任务文本交给 cmd.exe 解析，一个 `&` 就是命令注入。
 * 探测能过、真跑每次失败是最坏的形态：**不列它们，明确报 not-found 更好**。
 *
 * `platform` 可传：`process.platform` 在测试里改不了，不给参数就没法验这条分支。
 */
export function usableCandidates(
  product: ExternalProduct,
  platform: NodeJS.Platform = process.platform,
): readonly string[] {
  const all = CANDIDATES[product]
  return platform === 'win32' ? all.filter((bin) => !/\.(cmd|bat)$/i.test(bin)) : all
}

export interface DetectedAgent {
  /** 可执行的候选名（原样，交给 spawn）。 */
  readonly bin: string
  /** 从 `--version` 里读出的版本。 */
  readonly version: string
}

export type DetectResult =
  | { readonly ok: true; readonly agent: DetectedAgent }
  | { readonly ok: false; readonly reason: 'not-found' | 'too-old'; readonly detail: string }

/** 从版本输出里取第一个 `x.y.z`（`claude --version` → `2.1.220 (Claude Code)`）。 */
export function parseVersion(output: string): string | undefined {
  return /\d+\.\d+\.\d+/.exec(output)?.[0]
}

/** 语义化比较：`a >= b`。只认 `x.y.z`，认不出的按 0 兜底（保守：当成太旧）。 */
export function versionAtLeast(actual: string, minimum: string): boolean {
  const split = (v: string): [number, number, number] => {
    const m = /^(\d+)\.(\d+)\.(\d+)/.exec(v)
    return m === null ? [0, 0, 0] : [Number(m[1]), Number(m[2]), Number(m[3])]
  }
  const [a1, a2, a3] = split(actual)
  const [b1, b2, b3] = split(minimum)
  if (a1 !== b1) return a1 > b1
  if (a2 !== b2) return a2 > b2
  return a3 >= b3
}

/**
 * 逐个候选跑 `--version`，第一个能启动并报出版本的赢。
 *
 * **不 spawn 任何东西之外的动作**：不登录、不读产品配置、不改任何文件（「原生认证是权威」）。
 *
 * @param product 要探测的产品
 * @param timeoutMs 单个候选的启动预算（产品在慢机器上首次启动会慢，但探测不该等太久）
 */
export async function detectAgent(product: ExternalProduct, timeoutMs = 10_000): Promise<DetectResult> {
  const minimum = MINIMUM_VERSIONS[product]
  const candidates = usableCandidates(product)
  const skipped =
    candidates.length === CANDIDATES[product].length
      ? ''
      : '；Windows 上 .cmd/.bat 形态不支持（跑起来会把任务文本当命令行解析）——请用原生安装的 .exe，或改用 WSL'
  let lastError = ''
  for (const bin of candidates) {
    let output: string
    try {
      const result = await execFileAsync(bin, ['--version'], { timeout: timeoutMs })
      output = `${result.stdout}${result.stderr}`
    } catch (error) {
      lastError = error instanceof Error ? error.message : String(error)
      continue
    }
    const version = parseVersion(output)
    if (version === undefined) {
      lastError = `${bin} --version 没有报出版本号（输出：${output.trim().slice(0, 120)}）`
      continue
    }
    if (!versionAtLeast(version, minimum)) {
      return { ok: false, reason: 'too-old', detail: `${bin} 是 ${version}，需要 ≥ ${minimum}（升级后重启大罗）` }
    }
    return { ok: true, agent: { bin, version } }
  }
  return {
    ok: false,
    reason: 'not-found',
    detail: `PATH 上找不到可用的 ${product}（试过 ${candidates.join('、')}）${skipped}${lastError === '' ? '' : `：${lastError}`}`,
  }
}
