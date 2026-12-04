import { existsSync } from 'node:fs'
import { chmod, mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'

import { JSONL_LOGS, type SandboxAvailability } from '@daluo/core/internal'

import { MIN_NODE_VERSION, collectLogLocations, resolveDoctorContext, runDoctorCommand, 检查可选依赖 } from '../src/doctor.ts'

/**
 * `daluo doctor`（`spec/doctor.md`，`G8-07` + `G8-08` 的「落点」半）：环境健康检查 + 日志落点。
 *
 * 判据钉在**真命令 `runDoctorCommand` + 假 `io` + 临时目录**上（同 `log.test.ts` 范式）——
 * 真消费面是**渲染输出 + 退出码**，不是内部数据结构。路径一律落在临时根内（`cwd` / `configHome`
 * 都由测试给），绝不碰用户真实配置。
 *
 * 三条 ★ 是本片的核心纪律（各自对应一处真实风险）：
 * ①**只读**（医生不该因为「看一眼」就在用户仓里建目录；`mkdirSync` 的 getter 会静默自我实现存在性判定）；
 * ②**存在性如实**（自我实现的反面：`sessions-dir` 缺失必须报得出来）；
 * ③**warn 不是 fail**（doctor 是报告不是门 —— 没配凭证/没沙箱的机器上 doctor 不该红）。
 */

const here = dirname(fileURLToPath(import.meta.url))
const 仓根 = resolve(here, '..', '..', '..')

/** 渲染用的三态标记 —— 与 `doctor.ts` 的 `MARKERS` 是同一条**呈现契约**（这里写死字面量，改一处会当场红）。 */
const OK = '✓'
const WARN = '⚠'
const FAIL = '✗'

const 无沙箱: SandboxAvailability = { backend: 'none', enforcement: 'none', detail: '无可用后端（测试注入）' }
const 有沙箱: SandboxAvailability = { backend: 'seatbelt', enforcement: 'partial', detail: 'seatbelt 探针通过（测试注入）' }

const dirs: string[] = []
async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-doctor-'))
  dirs.push(dir)
  return dir
}
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true, maxRetries: 8, retryDelay: 25 })))
  dirs.length = 0
})

/** 一次「干净」的临时世界：`cwd` 存在但空、`configHome` **不存在**（首次运行前的真态）。 */
async function world(): Promise<{ root: string; cwd: string; configHome: string }> {
  const root = await tempDir()
  const cwd = join(root, 'repo')
  await mkdir(cwd)
  const configHome = join(root, 'config', 'daluo') // 有意不创建
  return { root, cwd, configHome }
}

interface RunOpts {
  cwd: string
  configHome: string
  nodeVersion?: string
  sandbox?: SandboxAvailability
  /** 缺省空环境（**不**继承宿主 `process.env`，否则本机凭证会让判据飘）。 */
  processEnv?: Record<string, string | undefined>
}

interface Captured {
  out: string[]
  err: string[]
  code: number
}

async function run(argv: string[], opts: RunOpts): Promise<Captured> {
  const out: string[] = []
  const err: string[] = []
  const code = await runDoctorCommand(['doctor', ...argv], {
    out: (l) => out.push(l),
    err: (l) => err.push(l),
    cwd: opts.cwd,
    configHome: opts.configHome,
    processEnv: opts.processEnv ?? {},
    nodeVersion: opts.nodeVersion ?? process.version,
    sandbox: opts.sandbox ?? 无沙箱,
  })
  return { out, err, code }
}

/** 把「环境检查」段落解析成 `id → 标记`（落点行没有标记，不会误收）。 */
function 检查项(out: readonly string[]): Map<string, string> {
  const m = new Map<string, string>()
  for (const line of out) {
    const mt = /^\s*([✓⚠✗])\s+(\S+)\s+(.*)$/.exec(line)
    if (mt && mt[1] !== undefined && mt[2] !== undefined) m.set(mt[2], mt[1])
  }
  return m
}

describe('runDoctorCommand', () => {
  it('默认环境（空仓 + 未配凭证 + 无沙箱）⇒ 退出码 0，两节都打出来', async () => {
    const { cwd, configHome } = await world()
    const r = await run([], { cwd, configHome })
    expect(r.code).toBe(0)
    const 全文 = r.out.join('\n')
    expect(全文).toContain('环境检查')
    expect(全文).toContain('日志落点')
    // 项目规范（spec/project-docs.md 决策 13）：四级份数 + 排除/省略/不可读/截断
    expect(全文).toContain('项目规范（四级）')
  })

  it('[AC-23] ★ 项目规范一节：逐层份数 + 被排除条目点名', async () => {
    const { cwd, configHome } = await world()
    await writeFile(join(cwd, 'CLAUDE.md'), '仓规范\n', 'utf8')
    await mkdir(configHome, { recursive: true })
    await writeFile(
      join(configHome, 'settings.json'),
      JSON.stringify({ version: 1, values: { 'projectDocs.excludes': [join(cwd, 'CLAUDE.md')] } }),
      'utf8',
    )
    const r = await run([], { cwd, configHome })
    const 全文 = r.out.join('\n')
    expect(全文).toContain('项目规范（四级）')
    expect(全文).toContain('排除 1')
    expect(全文).toContain(join(cwd, 'CLAUDE.md'))
  })

  it('★ 只读：跑一遍，`cwd` 与配置根下**一个新条目都没建出来**（`.daluo/` 尤其不许冒）', async () => {
    const { root, cwd, configHome } = await world()
    // 前提自证：跑之前确实什么都没有
    expect(await readdir(cwd)).toEqual([])
    expect(existsSync(configHome)).toBe(false)

    await run([], { cwd, configHome })

    // ① 项目侧：`.daluo/` 是 `daluoDirOf` 那族 getter 的副产物 —— 检查命令不该把它建出来
    expect(existsSync(join(cwd, '.daluo'))).toBe(false)
    expect(await readdir(cwd)).toEqual([])
    // ② 用户侧：配置根（`join(root,'config')` 与 `configHome`）都不该被建
    expect(existsSync(configHome)).toBe(false)
    expect(existsSync(join(root, 'config'))).toBe(false)
    // ③ 测试给的临时根下也不该多出任何东西（除既有的 repo/ 与 config/ 之外）
    expect((await readdir(root)).sort()).toEqual(['repo'])
  })

  it('★ 存在性如实：`.daluo/sessions` 不存在 ⇒ `sessions-dir` **不是 ok**，且落点报「缺失」', async () => {
    const { cwd, configHome } = await world()
    const r = await run([], { cwd, configHome })
    // 这一格正是「自我实现」的反面：若 doctor 直调会 mkdir 的 getter，`existsSync` 恒真 ⇒ 永远报 ok
    expect(检查项(r.out).get('sessions-dir')).not.toBe(OK)
    const 全文 = r.out.join('\n')
    expect(全文).toContain(join(cwd, '.daluo', 'sessions')) // 落点点名路径
    expect(全文).toContain('缺失')
  })

  it('会话目录存在时明细带**会话数**（读 `.jsonl` 计数）', async () => {
    const { cwd, configHome } = await world()
    const sessions = join(cwd, '.daluo', 'sessions')
    await mkdir(sessions, { recursive: true })
    await writeFile(join(sessions, 's-1.jsonl'), '', 'utf8')
    await writeFile(join(sessions, 's-2.jsonl'), '', 'utf8')
    await writeFile(join(sessions, 'README.txt'), 'not a session', 'utf8')
    const r = await run([], { cwd, configHome })
    expect(检查项(r.out).get('sessions-dir')).toBe(OK)
    const 行 = r.out.find((l) => /sessions-dir/.test(l))
    expect(行, '应当有一行 sessions-dir').toBeDefined()
    expect(行).toContain('2 个会话') // 只数 .jsonl（README.txt 不算）
    expect(行).not.toContain('3 个会话')
  })

  it('★ 造一个 fail（配置根被同名**文件**顶掉）⇒ 退出码 1，且输出点名是哪一项', async () => {
    const { root, cwd } = await world()
    const configHome = join(root, 'config', 'daluo')
    await mkdir(join(root, 'config'), { recursive: true })
    await writeFile(configHome, 'not a directory', 'utf8') // 存在但不是目录
    const r = await run([], { cwd, configHome })
    expect(r.code).toBe(1)
    expect(检查项(r.out).get('config-dir')).toBe(FAIL)
    expect(r.out.join('\n')).toContain('config-dir')
    expect(r.out.join('\n')).toMatch(/不是目录|移开/)
  })

  it('`node` 检查：真版本满足下限 ⇒ ok；注入低版本 ⇒ fail + 退出码 1', async () => {
    const { cwd, configHome } = await world()
    const 真 = await run([], { cwd, configHome })
    expect(检查项(真.out).get('node')).toBe(OK)

    const 旧 = await run([], { cwd, configHome, nodeVersion: 'v16.20.2' })
    expect(检查项(旧.out).get('node')).toBe(FAIL)
    expect(旧.code).toBe(1)
  })

  it('`settings`：不存在 ⇒ ok（明细写明用缺省）；写入坏 JSON ⇒ fail', async () => {
    const { cwd, configHome } = await world()
    await mkdir(configHome, { recursive: true })

    const 缺 = await run([], { cwd, configHome })
    expect(检查项(缺.out).get('settings')).toBe(OK)
    expect(缺.out.find((l) => /settings/.test(l))).toMatch(/缺省/)

    await writeFile(join(configHome, 'settings.json'), '{ 坏 JSON', 'utf8')
    const 坏 = await run([], { cwd, configHome })
    expect(检查项(坏.out).get('settings')).toBe(FAIL)
    expect(坏.code).toBe(1)
  })

  it('★ `sandbox` / `llm-credentials` 缺是 `warn` 而非 `fail` —— 退出码仍 0', async () => {
    const { cwd, configHome } = await world()
    const r = await run([], { cwd, configHome, processEnv: {}, sandbox: 无沙箱 })
    const m = 检查项(r.out)
    expect(m.get('llm-credentials')).toBe(WARN) // 没凭证：run/chat 需要，doctor 不需要
    expect(m.get('sandbox')).toBe(WARN) // 裸跑：告知，不是故障
    expect(r.code).toBe(0) // doctor 是报告，不是门
  })

  it('有凭证 + 有沙箱 ⇒ 两项都 ok', async () => {
    const { cwd, configHome } = await world()
    const r = await run([], {
      cwd,
      configHome,
      sandbox: 有沙箱,
      processEnv: {
        DALUO_LLM_BASE_URL: 'https://example.invalid/v1',
        DALUO_LLM_API_KEY: 'sk-test',
        DALUO_LLM_MODEL: 'test-model',
      },
    })
    const m = 检查项(r.out)
    expect(m.get('llm-credentials')).toBe(OK)
    expect(m.get('sandbox')).toBe(OK)
    expect(r.code).toBe(0)
  })

  it('[AC-10] 本机 loopback 无 key ⇒ llm-credentials ok；非 loopback 无 key 仍 warn', async () => {
    const { cwd, configHome } = await world()
    // 本机端点（Ollama）：有 baseUrl+model、没 key ⇒ ok（与 loadLlmConfig 同一判定）
    const 本机 = await run([], {
      cwd,
      configHome,
      sandbox: 有沙箱,
      processEnv: {
        DALUO_LLM_BASE_URL: 'http://127.0.0.1:11434/v1',
        DALUO_LLM_MODEL: 'llama3.1',
      },
    })
    expect(检查项(本机.out).get('llm-credentials')).toBe(OK)
    expect(本机.out.join('\n')).toContain('本机端点无 key')

    // 非 loopback：同样的「无 key」⇒ warn（run/chat 会 fail loud）
    const 远端 = await run([], {
      cwd,
      configHome,
      sandbox: 有沙箱,
      processEnv: {
        DALUO_LLM_BASE_URL: 'https://api.example.com/v1',
        DALUO_LLM_MODEL: 'm',
      },
    })
    expect(检查项(远端.out).get('llm-credentials')).toBe(WARN)
  })

  it('[P2] doctor 边界：有 baseUrl+key 但无 model ⇒ warn；loopback 有 key ⇒ detail 不出现「本机端点无 key」', async () => {
    const { cwd, configHome } = await world()
    const 无模型 = await run([], {
      cwd, configHome, sandbox: 有沙箱,
      processEnv: { DALUO_LLM_BASE_URL: 'https://api.example.com/v1', DALUO_LLM_API_KEY: 'sk-test' },
    })
    expect(检查项(无模型.out).get('llm-credentials'), '缺 model 不算已配置').toBe(WARN)

    const 本机有key = await run([], {
      cwd, configHome, sandbox: 有沙箱,
      processEnv: { DALUO_LLM_BASE_URL: 'http://127.0.0.1:11434/v1', DALUO_LLM_API_KEY: 'sk-local', DALUO_LLM_MODEL: 'llama3.1' },
    })
    expect(检查项(本机有key.out).get('llm-credentials')).toBe(OK)
    expect(本机有key.out.join('\n'), '有 key 时不该说「本机端点无 key」').not.toContain('本机端点无 key')
  })

  it('给位置参数 / 未知选项 ⇒ 退出码 42（EXIT.input）+ usage，不静默忽略', async () => {
    const { cwd, configHome } = await world()
    for (const argv of [['extra'], ['--fix']]) {
      const r = await run(argv, { cwd, configHome })
      expect(r.code, `argv=${JSON.stringify(argv)} 应当拒`).toBe(42)
      expect(r.err.join('\n')).toContain('doctor')
    }
  })
})

/**
 * LSP 那一项（`G2-59`，spec/c3-lsp.md 演进）：doctor 回答的是「**这台机器上 LSP 会怎么走**」——
 * 显式配了什么、自动探测到了什么、每个 server 的命令在不在 PATH 上。**不 spawn**：
 * 医生不该为了看一眼就替用户起别人的语言服务器。
 */
describe('doctor 的 lsp 一项', () => {
  /** 造一个「装了语言服务器」的假 PATH：两个可执行的同名脚本。 */
  async function 假bin(root: string, 名字们: string[]): Promise<string> {
    const bin = join(root, 'bin')
    await mkdir(bin, { recursive: true })
    for (const n of 名字们) {
      const p = join(bin, n)
      await writeFile(p, '#!/bin/sh\nexit 0\n', 'utf8')
      await chmod(p, 0o755)
    }
    return bin
  }

  it('★ 自动探测：仓库里有 tsconfig.json + PATH 上有那个 server ⇒ 这一项里点得出它', async () => {
    const { root, cwd, configHome } = await world()
    const bin = await 假bin(root, ['typescript-language-server'])
    await writeFile(join(cwd, 'tsconfig.json'), '{}', 'utf8')
    const r = await run([], { cwd, configHome, processEnv: { PATH: bin } })
    expect(r.code).toBe(0)
    const 行 = r.out.find((l) => l.includes('lsp'))
    expect(行, `要有一行 lsp：${r.out.join('\n')}`).toBeDefined()
    expect(行!).toContain('typescript-language-server')
    expect(行!, '装好了就不该有「不在 PATH 上」这句').not.toContain('不在 PATH 上')
  })

  it('★ 显式配了但**命令不在** PATH 上 ⇒ warn 且点名说清（那就是「LSP 永远报错」的真凶）', async () => {
    const { cwd, configHome } = await world()
    const r = await run([], {
      cwd,
      configHome,
      processEnv: { PATH: '', DALUO_LSP_SERVERS: JSON.stringify([{ command: '不存在的-lsp', extensions: ['.x'] }]) },
    })
    expect(r.code, 'warn 不是 fail：不影响退出码').toBe(0)
    const 行 = r.out.find((l) => l.includes('lsp'))
    expect(行!).toContain('不存在的-lsp')
    expect(行!).toContain('不在 PATH 上')
    expect(行!).toContain(WARN)
  })

  it('★ `DALUO_LSP_DETECT=0` ⇒ 探测关（只剩显式那条），且这一项**不 warn**（可选能力，没装不是故障）', async () => {
    const { root, cwd, configHome } = await world()
    const bin = await 假bin(root, ['typescript-language-server'])
    await writeFile(join(cwd, 'tsconfig.json'), '{}', 'utf8')
    const r = await run([], { cwd, configHome, processEnv: { PATH: bin, DALUO_LSP_DETECT: '0' } })
    const 行 = r.out.find((l) => l.includes('lsp'))
    expect(行!, '探测关了就不该出现它').not.toContain('typescript-language-server')
    expect(行!).toContain(OK)
  })
})

/**
 * 日志落点清单 = **真相日志注册表**（`JSONL_LOGS`，`session/storage/log-io.ts:181`）「在哪」的投影。
 * 两支：① 注册表里**每一种**真相日志都要有落点（新增一种真相日志而漏列 ⇒ 当场红）；
 * ② 渲染段落把每个落点都打出来（带「存在 / 缺失」）。
 */
describe('日志落点', () => {
  it('★ 覆盖 `JSONL_LOGS` 注册表的**每一种** kind（漏一种就红）', async () => {
    const { cwd, configHome } = await world()
    const locs = collectLogLocations(resolveDoctorContext({ out: () => {}, err: () => {}, cwd, configHome, processEnv: {} }))
    const kinds = new Set(locs.map((l) => l.kind))
    for (const log of JSONL_LOGS) {
      expect(kinds.has(log.kind), `落点清单漏了真相日志 kind=${log.kind}（注册表见 log-io.ts 的 JSONL_LOGS）`).toBe(true)
    }
    for (const l of locs) expect(l.path, `${l.label} 缺路径`).toBeTruthy()
  })

  it('注册表覆盖是**双向穷尽**的：落点里的每个 kind 都必须是注册表认得的（或状态文件 settings）', async () => {
    const { cwd, configHome } = await world()
    const locs = collectLogLocations(resolveDoctorContext({ out: () => {}, err: () => {}, cwd, configHome, processEnv: {} }))
    const 注册 = new Set<string>([...JSONL_LOGS.map((l) => l.kind), 'settings'])
    for (const l of locs) expect(注册.has(l.kind), `${l.label} 的 kind=${l.kind} 不在注册表`).toBe(true)
  })

  it('渲染段落列出每个落点（路径 + 存在/缺失）', async () => {
    const { cwd, configHome } = await world()
    const r = await run([], { cwd, configHome })
    const 段落 = r.out.slice(r.out.findIndex((l) => l.includes('日志落点'))).join('\n')
    expect(段落).toContain('session')
    expect(段落).toContain('memory')
    expect(段落).toContain('workspace')
    expect(段落).toContain('settings')
    expect(段落).toMatch(/存在|缺失/)
  })
})

/**
 * 下限口径的**防漂移**：`doctor` 的 `MIN_NODE_VERSION` 必须等于仓根 `package.json` 的 `engines.node`
 * 下限（本仓源码靠 type stripping —— 见 `spec/tech-stack.md:9`）。两处硬编码任何人改一处都会红。
 */
describe('Node 下限口径', () => {
  it('★ `MIN_NODE_VERSION` 与 `package.json` 的 `engines.node` 下限一致', () => {
    const pkg = JSON.parse(readFileSync(join(仓根, 'package.json'), 'utf8')) as { engines?: { node?: string } }
    const 声明 = pkg.engines?.node
    expect(声明, 'package.json 应当声明 engines.node').toBeTruthy()
    const 下限 = /(\d+\.\d+\.\d+)/.exec(声明 ?? '')?.[1]
    expect(下限, `engines.node="${声明}" 里取不到 x.y.z 下限`).toBeTruthy()
    expect(MIN_NODE_VERSION).toBe(下限)
  })
})

/**
 * 第 ⑧ 项 `optional-deps`（GitHub issue #10）：`node-pty` / `@trycua/cua-driver` 是
 * **optionalDependencies** —— headless 容器用 `--omit=optional` 装就是**有意让它们缺席**。
 *
 * 这条检查的价值全在「认得出两种形态」：缺 ⇒ warn 且说清「这是瘦安装的正常结果 + 怎么拿回来」；
 * 在 ⇒ ok。判据注入 `探`，不依赖本机真装了什么（否则 CI 与本机会给出两种答案）。
 */
describe('doctor 的 optional-deps 一项', () => {
  const 名 = ['node-pty', '@trycua/cua-driver'] as const

  it('★ 两个都缺 ⇒ warn、逐个点名、并给出 --omit=optional 这条来路（不是故障，是知情）', () => {
    const c = 检查可选依赖({ 名, 探: () => false })
    expect(c.id).toBe('optional-deps')
    expect(c.status).toBe('warn')
    expect(c.detail).toContain('node-pty')
    expect(c.detail).toContain('@trycua/cua-driver')
    // 「知情」= 名字 + 后果 + 来路，三样都要到：只报名字等于没说它是不是故障
    expect(c.detail).toContain('--omit=optional')
    expect(c.detail).toContain('PTY')
    expect(c.detail).toContain('computer-use')
  })

  it('★ 阴性对照：都在 ⇒ ok，且**不出现**「未安装」（别在正常环境上吓人）', () => {
    const c = 检查可选依赖({ 名, 探: () => true })
    expect(c.status).toBe('ok')
    expect(c.detail).not.toContain('未安装')
  })

  it('★ 只缺一个 ⇒ 只点名缺的那个（好的不许被带上）', () => {
    const c = 检查可选依赖({ 名, 探: (n) => n === 'node-pty' })
    expect(c.status).toBe('warn')
    expect(c.detail).toContain('@trycua/cua-driver')
    expect(c.detail).not.toContain('未安装：node-pty')
  })

  it('★ 读不到包清单 ⇒ 不许说「都在」（空集上的零缺失不是检查通过）', () => {
    const c = 检查可选依赖({ 名: null })
    expect(c.status).toBe('warn')
    expect(c.detail).toContain('读不到包清单')
    expect(c.detail).not.toContain('都在')
  })

  it('★ 清单为空 ⇒ 如实说「没有可选依赖」，也不冒充「都在」', () => {
    const c = 检查可选依赖({ 名: [], 探: () => false })
    expect(c.status).toBe('ok')
    expect(c.detail).toContain('没有可选依赖')
    expect(c.detail).not.toContain('都在')
  })

  it('★ 缺省（读真清单 + 真探测）：本仓包里那两项的名字都被认出来', () => {
    const c = 检查可选依赖({ 探: () => true }) // 真清单 + 假探测：只验清单来源接对了
    expect(c.detail).toContain('node-pty')
    expect(c.detail).toContain('@trycua/cua-driver')
  })
})

/**
 * 权限档单列（2026-11-25）：档位此前只在 `--help` 一行与**模型可见**的 `[context:policy]` 块里，
 * 用户自己问不出来「我现在是哪一档」。它直接决定「哪些动作会问」与「bash 有无沙箱」。
 *
 * 报的是**启动档**（env）：会话级档位是每份日志的事实，doctor 没有会话上下文——不假装知道。
 */
describe('doctor：权限档（policy）', () => {
  it('★ 缺省 = danger-full，并说明「规则放行即自动」', async () => {
    const dir = await tempDir()
    const r = await run([], { cwd: dir, configHome: await tempDir(), processEnv: {} })
    expect(检查项(r.out).get('policy'), '这一项存在且为 ok').toBe('✓')
    const 全文 = r.out.join('\n')
    expect(全文).toContain('danger-full（缺省）')
    expect(全文).toContain('规则放行即自动')
  })

  it('★ DALUO_PROFILE=workspace ⇒ 报档位与来由（不是只说一个词）', async () => {
    const dir = await tempDir()
    const r = await run([], { cwd: dir, configHome: await tempDir(), processEnv: { DALUO_PROFILE: 'workspace' } })
    const 全文 = r.out.join('\n')
    expect(全文).toContain('workspace（DALUO_PROFILE）')
    expect(全文).toContain('会问你')
  })

  it('★ DALUO_DANGER=1 ⇒ 档位拉到 danger-full，并明说「不挂 Guardian」', async () => {
    const dir = await tempDir()
    const r = await run([], { cwd: dir, configHome: await tempDir(), processEnv: { DALUO_DANGER: '1', DALUO_PROFILE: 'read-only' } })
    const 全文 = r.out.join('\n')
    expect(全文).toContain('danger-full（DALUO_DANGER=1 危险模式）')
    expect(全文).toContain('不挂 Guardian')
  })
})
