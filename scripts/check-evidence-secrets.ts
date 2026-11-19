/**
 * 证据凭证探针（若存对比吸收 `P0-9`，2026-11-19）——扫「跑出来的证据」里有没有凭证。
 *
 * **为什么需要**：本仓的真实冒烟 / 评测 / 排障会把**模型输出、错误体、命令回显**写进
 * `TODO.md`、`TODO-archive/`、`postmortem/logs/`、`.scratch/`。若存的工程命令包装器
 * （`RuoCun tools/run.py:68-87`）把「父进程凭证出现在子进程输出里」变成退出码 90 的硬判据；
 * 本仓对应物**一条都没有**：`vitest.config.ts` 会 `loadEnvFile('.env')`，冒烟一旦把 key
 * 打进错误信息，它会静静躺在证据文件里，没人会再看第二眼。
 *
 * **判据（两条，任一命中即违规）**：
 * 1. 常见凭证形态（`sk-…` / 私钥块 / AWS / GitHub / Slack / Google）出现在**证据文件**里；
 * 2. 当前环境里真实配置的 key（`DALUO_LLM_API_KEY` / `DEEPSEEK_API_KEY` / `OPENAI_API_KEY` /
 *    `ANTHROPIC_API_KEY`）**逐字**出现在证据文件里——这条是「你手上这把真的漏了」的直接判据。
 *
 * **扫哪里（白名单，不扫源码）**：`TODO.md` / `TODO-archive/` / `postmortem/` / `.scratch/`（只 `.md`）。
 * 不扫 `src/`、`spec/`、`.env*`——那些地方讲用法会写样例 key，混进来只会逼人加白名单。
 *
 * **占位不算**：`REDACTED` / `sk-xxxx` / `sk-test-…` / `placeholder` / `示例` 等明显占位形态跳过
 * （与 `spec/postmortem.md` 的证据标记口径一致：证据可以写「[证据缺失: 理由]」，但不能写密钥）。
 *
 * **退出码**：`0` 通过 / `1` 发现凭证 / `2` 闸门自身失效（自检没红，或扫描面低于下限）。
 */
import { existsSync, lstatSync, readdirSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { pathToFileURL } from 'node:url'

/**
 * 扫描面（仓根相对）。`.scratch/` 只扫 `.md`（那里还会放仓外大目录的符号链接，直接跳过）。
 * issue #62：会话日志（`.daluo/sessions/*.jsonl`）原样落工具输出（`cat .env` / `env` / 密钥回显），
 * 只扫证据文档等于对「跑出来的真实凭证」视而不见——扩进扫描面，命中只**报告**、不改文件（重放语义不动）。
 */
export const 扫描根: readonly string[] = ['TODO.md', 'TODO-archive', 'postmortem', '.scratch', '.daluo/sessions']

/** `.scratch/` 下只认这些后缀（其余是 probe 夹具 / 临时产物，不是证据）。 */
const 草稿后缀 = ['.md'] as const

/** 单个文件大小上限：证据日志可能很大，超过它不是「证据」而是附件。 */
const 单文件上限 = 4 * 1024 * 1024

/** 扫描面下限：低于它就是受检面塌陷（空集上的「零违规」是真命题，不是检查通过）。 */
export const MIN_扫描文件 = 1

/** 一条凭证形态。`id` 进输出（可 grep）；`正则` 必须全局可复用（每次 `exec` 前重置 lastIndex）。 */
export interface 敏感模式 {
  id: string
  /** 人读说明（进违规输出，方便判断是真漏还是误报）。 */
  说明: string
  正则: RegExp
}

export const 敏感模式: readonly 敏感模式[] = [
  { id: 'openai-sk', 说明: 'OpenAI/DeepSeek 风格 sk-… 密钥', 正则: /\bsk-[A-Za-z0-9_-]{20,}/g },
  { id: 'anthropic-sk', 说明: 'Anthropic sk-ant-… 密钥', 正则: /\bsk-ant-[A-Za-z0-9_-]{20,}/g },
  { id: 'private-key', 说明: 'PEM 私钥块', 正则: /-----BEGIN (?:RSA |EC |OPENSSH |DSA )?PRIVATE KEY-----/g },
  { id: 'aws-akid', 说明: 'AWS Access Key ID', 正则: /\bAKIA[0-9A-Z]{16}\b/g },
  { id: 'github-token', 说明: 'GitHub token (ghp_/github_pat_)', 正则: /\b(?:ghp_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{30,})\b/g },
  { id: 'slack-token', 说明: 'Slack token (xox…)', 正则: /\bxox[baprs]-[A-Za-z0-9-]{10,}/g },
  { id: 'google-api-key', 说明: 'Google API key (AIza…)', 正则: /\bAIza[0-9A-Za-z_-]{30,}/g },
  // issue #62：工具输出里常见的「明文赋值」形态（`env` / `cat .env` 的回显）。
  { id: 'password-assignment', 说明: 'password=/passwd=/secret= 明文赋值', 正则: /\b(?:password|passwd|secret)\s*[:=]\s*["']?[^\s"',}]{6,}/gi },
]

/**
 * 明显占位的样例不算泄露（它们出现在文档里是在讲**怎么用**）。
 *
 * 命中行里含这些词就跳过：宁可漏掉一个「长得像样例的真 key」，也不要让闸天天误报——
 * 误报会逼人加白名单，白名单迟早把真漏也放过去（与 `check-completeness` 的教训同一条）。
 */
const 占位 = /redact|xxxx|placeholder|example|sample|demo|fake|dummy|your[-_ ]?key|sk-x{3,}|sk-test|示例|占位|打码/i

export interface 命中 {
  /** 仓根相对路径（`file:line` 可直接跳）。 */
  文件: string
  行: number
  /** 命中的模式 id（环境精确值命中记 `env:<变量名>`）。 */
  模式: string
  说明: string
  /** 打码后的摘录（绝不把完整凭证写进输出——那是第二条泄露）。 */
  摘录: string
}

/** 打码：保留前 4 位与总长，其余替换成 `***`（够定位，不够复用）。 */
export function 打码(值: string): string {
  if (值.length <= 6) return '***'
  return `${值.slice(0, 4)}***（${值.length} 字符）`
}

/** 在文本里逐行找凭证；`额外精确值` = 环境里真实 key 的逐字匹配表。 */
export function 扫文本(
  文件: string,
  文本: string,
  额外精确值: Readonly<Record<string, string>> = {},
): 命中[] {
  const 出: 命中[] = []
  const 行们 = 文本.split(/\r?\n/)
  for (let i = 0; i < 行们.length; i += 1) {
    const 行 = 行们[i]!
    if (行 === '' || 占位.test(行)) continue
    let 本行已命中 = false
    for (const 模式 of 敏感模式) {
      模式.正则.lastIndex = 0
      const m = 模式.正则.exec(行)
      if (m !== null) {
        出.push({ 文件, 行: i + 1, 模式: 模式.id, 说明: 模式.说明, 摘录: 打码(m[0]) })
        本行已命中 = true
        break
      }
    }
    if (本行已命中) continue
    for (const [变量, 值] of Object.entries(额外精确值)) {
      if (值 !== '' && 行.includes(值)) {
        出.push({ 文件, 行: i + 1, 模式: `env:${变量}`, 说明: '环境里真实配置的凭证出现在证据里', 摘录: 打码(值) })
        break
      }
    }
  }
  return 出
}

/** 递归收集扫描面文件（跳过符号链接 / node_modules / .git / 超大文件）。 */
export function 收集文件(根: string): string[] {
  const 出: string[] = []
  const 走 = (绝对: string, 允许: (名: string) => boolean): void => {
    if (!existsSync(绝对)) return
    const 状态 = lstatSync(绝对) // lstat：符号链接**不跟**（`.scratch/dsh-latest` 之类是仓外大目录的链接）
    if (状态.isSymbolicLink()) return
    if (状态.isFile()) {
      if (状态.size <= 单文件上限 && 允许(绝对)) 出.push(绝对)
      return
    }
    if (!状态.isDirectory()) return
    for (const 名 of readdirSync(绝对)) {
      if (名 === 'node_modules' || 名 === '.git' || 名 === '.wave') continue
      走(join(绝对, 名), 允许)
    }
  }
  for (const 项 of 扫描根) {
    const 绝对 = join(根, 项)
    if (!existsSync(绝对)) continue
    const 状态 = lstatSync(绝对)
    if (状态.isSymbolicLink()) continue
    if (状态.isFile()) {
      出.push(绝对)
      continue
    }
    走(绝对, (路径) => {
      if (项 === '.scratch') return 草稿后缀.some((后缀) => 路径.endsWith(后缀))
      if (项 === '.daluo/sessions') return 路径.endsWith('.jsonl')
      return true
    })
  }
  return 出.sort()
}

/** 从环境里取真实配置的凭证（只认够长的值，避免把 `1`/`true` 这类开关当密钥扫）。 */
export function 环境凭证(环境: Record<string, string | undefined>): Record<string, string> {
  const 出: Record<string, string> = {}
  for (const 变量 of ['DALUO_LLM_API_KEY', 'DEEPSEEK_API_KEY', 'OPENAI_API_KEY', 'ANTHROPIC_API_KEY']) {
    const 值 = 环境[变量]
    if (值 !== undefined && 值.length >= 12) 出[变量] = 值
  }
  return 出
}

/** 内建自检：正样本必须被抓到、占位样本必须放过。返回失败原因（`undefined` = 通过）。 */
export function 自检(): string | undefined {
  const 假 = 'Authorization: Bearer sk-abcdefghijklmnopqrstuvwxyz012345'
  const 正 = 扫文本('自检.md', 假)
  if (!正.some((h) => h.模式 === 'openai-sk')) return '注入的 sk- 样例没有被抓到 —— 模式表已失效'
  const 占位样本 = '文档里写 sk-xxxxxxxxxxxxxxxxxxxxxxxx 是样例'
  if (扫文本('自检.md', 占位样本).length !== 0) return '占位样例被误报 —— 闸会挡住合法提交，比漏报更糟'
  const 私钥 = 扫文本('自检.md', '-----BEGIN RSA PRIVATE KEY-----')
  if (!私钥.some((h) => h.模式 === 'private-key')) return '注入的私钥块没有被抓到 —— 模式表已失效'
  if (扫文本('自检.md', 'Authorization: Bearer abc123').length !== 0) return '普通文本被误报 —— 模式面过宽'
  return undefined
}

/** 全量扫描（纯函数，测试可直接调）。 */
export function 扫描(
  根: string,
  环境: Record<string, string | undefined>,
): { 文件们: string[]; 命中: 命中[] } {
  const 文件们 = 收集文件(根)
  const 精确 = 环境凭证(环境)
  const 出: 命中[] = []
  for (const 绝对 of 文件们) {
    const 文本 = readFileSync(绝对, 'utf8')
    for (const h of 扫文本(relative(根, 绝对), 文本, 精确)) 出.push(h)
  }
  return { 文件们, 命中: 出 }
}

async function main(): Promise<void> {
  const 失败 = 自检()
  if (失败 !== undefined) {
    console.error(`✗ 证据凭证探针失效：${失败}`)
    process.exit(2)
  }
  const { 文件们, 命中 } = 扫描(process.cwd(), process.env)
  if (文件们.length < MIN_扫描文件) {
    console.error(`✗ 证据凭证探针失效：扫描面只有 ${文件们.length} 个文件（下限 ${MIN_扫描文件}）—— 空集上的「零违规」不是检查通过`)
    process.exit(2)
  }
  if (命中.length > 0) {
    console.error(`✗ 证据里发现 ${命中.length} 处凭证（证据文件会进 git / 进发布说明）\n`)
    for (const h of 命中) console.error(`  ${h.文件}:${h.行} [${h.模式}] ${h.说明}：${h.摘录}`)
    console.error('\n处理：把凭证换成打码形态（并轮换那把 key——它已经进过盘/进过历史）。这条闸只报位置，不打印完整值。')
    process.exit(1)
  }
  console.log(`✓ 证据凭证探针通过：已扫 ${文件们.length} 个文件（常见形态 ${敏感模式.length} 条 + 环境真实值 ${Object.keys(环境凭证(process.env)).length} 条）`)
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main()
}
