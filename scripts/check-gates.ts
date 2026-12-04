/**
 * 闸的闸（`G10-13`，spec/gate-red-proof.md）—— 每个静态闸都得能证明「塞违规样本 ⇒ 变红」。
 *
 * 为什么需要它：本仓的每个闸**各自带自检**，但那条纪律只活在各自的实现里 ——
 * 外面没有任何东西能回答「**新闸带没带自检**」「**自检是真的吗**」「**它红在哪个退出码**」。
 * 本闸把这三件事变成可机械复核的事实：一份注册表（`scripts/gate-registry.ts`）+ 逐条**真跑**。
 *
 * 四条判定：
 *   · **G1 三向穷尽**：`scripts/check-*.ts` 文件集 ⇄ 注册表 ⇄ `check` 链里的命令集，三向一致；
 *   · **G2 ★ 逐闸真跑红**：按注册表给的夹具铺违规样本 ⇒ 真跑该闸 ⇒ **退出码必须 == 声明的违规码**；
 *     同一份填充**不注入违规**时 ⇒ 退出码必须 == `0`（正控，排掉「永远红的闸」也合格）；
 *   · **G3 退出码分档**：`违规码 !== 0`、`失效码 !== 0`、两者不相等 —— 「抓住人」与「闸门自己坏了」
 *     必须分得开，同码就等于没有红记录；
 *   · **G4 注册表下限**：条目数低于下限 ⇒ **闸门失效**（`exit 2`，不是「三向穷尽在空集上通过」）。
 *
 * **G2 并发跑、且有并发上限**：每个闸两条子进程（违规 + 正控）串行要十几秒，加进 `check` 链就是给每次提交上刑。
 * 并发上限是为了别在负载高的机器上把 12 个 node 同时压上去（那是自己制造假红）。
 *
 * **结构性违规时短路**（不进 G2）：三向穷尽不成立 / 退出码分档坏了 ⇒ 注册表本身不可信，
 * 拿它跑 G2 只会得到一堆无意义的红。这是**速度与信噪比**的选择，不是「跳过」口。
 *
 * 退出码：`0` 通过 / `1` 有闸没红过 / `2` 闸门自身失效（注册表塌陷、读不到 `package.json`、子进程超时）。
 */
import { execFile } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { promisify } from 'node:util'

import { 仓根 as 默认仓根, 闸们, type 闸记载 } from './gate-registry.ts'

/** 注册表下限：低于它就是闸门失效（空集上的「三向一致」是真命题）。 */
export const MIN_注册表 = 29 // 棘轮：每加一道闸就抬一档；**只在闸退役时下调**（2026-12-04 加 check:principles 28 → 29：
// 五条架构原则此前只有散文 —— 「协议字面量漏出 llm 层」与「未建项没写触发条件」都没有机械阻力，见 `scripts/check-principles.ts`；
// 2026-11-27 加 check:test-cleanup 27 → 28：
// `ENOTEMPTY` 是**一类**：74 个「起子进程 + 递归删」的测试都暴露在同一个竞态下，
// 已在 4 个文件上先后刷红，见 `scripts/check-test-cleanup.ts`；
// 2026-11-27 加 check:desktop-parity 26 → 27：
// `spec/web-desktop.md` 的 50 行「现状」几乎每条「缺」都过期（写「会话改名 缺」而 `/sessions/rename` 在），
// 见 `scripts/check-desktop-parity.ts`；
// 2026-11-27 加 check:desktop-wiring 25 → 26：
// 桌面壳 634 行主进程**没有一行被 vitest 覆盖**，把 `will-navigate` 整段删掉 70 条判据仍然全绿，
// 见 `scripts/check-desktop-wiring.ts`；
// 2026-11-27 加 check:adversarial-log 24 → 25：
// 「改了大模块要请敌对视角」此前只靠自觉 —— 一小时内真实失灵两次（U-26 漏跑、U-27 才补上），
// 见 `scripts/check-adversarial-log.ts`；
// 2026-11-27 加 check:verify-tools 23 → 24：
// 变异测试证明「判据与代码同步」，但证明不了「代码在真实输入下真的对」——`U-24` 手工真机验收时
// 抓出了单测没覆盖的「双前缀」，见 `scripts/check-verify-tools.ts`；
// 2026-11-26 加 check:spec-scenarios 21 → 22：
// spec 的「用户故事 + 编号验收场景 + 每条都能追到测试」此前无判据，见 `scripts/check-spec-scenarios.ts`；
// 2026-11-19 issue #72 加 check:publish-guard + check:tracked-budget 19 → 21；
// 2026-10-21 加 check:structured 14 → 15；
// 2026-11-19 加 check:tools-table 18 → 19：spec/tools.md 工具表与 assembleTools 实际集合此前无一致性判据，见 `scripts/check-tools-table.ts`；
// 2026-11-19 加 check:readme 17 → 18：README 的数字声明此前无复算入口，见 `scripts/check-readme-anchors.ts`；
// 2026-11-19 加 check:benchmark 16 → 17：外部 benchmark 成绩单此前只散在 .scratch，没有可复算口径，见 `scripts/check-benchmark.ts`；
// 2026-11-19 加 check:lint 15 → 16：风格退化（var/any/死变量/行尾空白/tab/缺尾换行）此前零判据，见 `scripts/check-lint.ts`；
// 2026-11-02 P6 退役 check:templates 15 → 14：靶文件 `ui/html.ts` 已删，闸没有受检面，退役理由见 `spec/web-ui.md` 末节；
// 2026-11-03 退役 check:web-endpoints 14 → 13：受检面 `packages/web/src` 已随前端源码删除，重构落地后
// 前后端一体重建该闸并抬回 14——理由见 `spec/web-ui.md` 决策「删除 Web 前端」；
// 2026-11-11 加 check:spec-symbols 13 → 14：治「符号改名/删除后 spec 仍按旧名字指路」，见 `scripts/check-spec-symbols.ts` 头注释；
// 2026-11-19 加 check:evidence-secrets 14 → 15：扫证据文件里的凭证（若存对比吸收 P0-9），见 `scripts/check-evidence-secrets.ts` 头注释）
/** 跑真闸的超时（毫秒）。超时既不是「通过」也不是「违规」——那是闸门自己坏了。 */
const 跑闸超时 = 120_000
/** 同时最多几个子进程（别在负载高的机器上自己制造假红；本机 12 核 ⇒ 取一半留余量）。 */
const 并发上限 = 6
/**
 * **本闸自己不在被核对象里**（spec/gate-red-proof.md 边界 2：不做「闸的闸自己也要被闸」的无限递归）。
 * 它自己遵守同一约定（内建自检 + 退出码分档 + 扫描面下限），并由判据钉住。
 * 这不是绕过口：`scripts/check-gates.ts` 是个**确定存在**的文件名，改不掉。
 */
const 元闸 = 'scripts/check-gates.ts'
/** `check` 链上的闸命令形状：`node scripts/check-<一段>.ts`（单段路径 ⇒ 不许带目录分隔）。 */
const 闸命令 = /^node\s+(scripts\/check-[^\s/]+\.ts)\s*$/

const 执行 = promisify(execFile)

export interface 闸违规 {
  kind: string
  detail: string
}

/** 受检现状（读一次、判多次 —— 判据也用它做注入）。 */
export interface 现状 {
  /** 被检查的仓根（`scripts/` 与 `package.json` 都从这里读）。 */
  仓根: string
  /** `<仓根>/scripts/check-*.ts`（仓根相对路径；**元闸除外**）。 */
  文件集: string[]
  /** `check` 链上每条命令的名字 → 它的命令文本（如 `check:erasable` → `node scripts/check-erasable.ts`）。 */
  命令集: Map<string, string>
  注册表: readonly 闸记载[]
}

export type 判定函数 = (现状: 现状) => 闸违规[]

/** 可注入的判定组（`selfTest` 的缝：普通函数参数，不是命令行开关 ⇒ 外部绕不过）。 */
export interface 判定组 {
  结构: 判定函数
  真跑: (记: 闸记载, 注入违规: boolean) => Promise<闸违规[]>
}

/** 读一次受检现状。 */
export function 读现状(根: string, 注册表: readonly 闸记载[] = 闸们): 现状 {
  const 文件集: string[] = []
  const 脚本目录 = join(根, 'scripts')
  if (existsSync(脚本目录)) {
    for (const 名 of readdirSync(脚本目录).sort()) {
      if (!名.startsWith('check-') || !名.endsWith('.ts')) continue
      const 相对 = `scripts/${名}`
      if (相对 !== 元闸) 文件集.push(相对)
    }
  }
  const 命令集 = new Map<string, string>()
  const 包json = join(根, 'package.json')
  if (existsSync(包json)) {
    const j = JSON.parse(readFileSync(包json, 'utf8')) as { scripts?: Record<string, string> }
    const 全部 = j.scripts ?? {}
    for (const m of (全部.check ?? '').matchAll(/npm run ([A-Za-z0-9:_-]+)/g)) {
      const 名 = m[1] as string
      const 命令 = 全部[名]
      if (命令 !== undefined) 命令集.set(名, 命令)
    }
  }
  return { 仓根: 根, 文件集, 命令集, 注册表 }
}

/** 去掉完全相同的条目（同一处问题可能从两个方向各报一次）。 */
function 去重(违规: readonly 闸违规[]): 闸违规[] {
  const 见 = new Set<string>()
  const 出: 闸违规[] = []
  for (const v of 违规) {
    const 键 = `${v.kind}\n${v.detail}`
    if (见.has(键)) continue
    见.add(键)
    出.push(v)
  }
  return 出
}

/** G1 / G3 / G4：纯判定（不跑任何闸）。 */
export function 判定结构(现状: 现状): 闸违规[] {
  const 违规: 闸违规[] = []
  const 注册表 = 现状.注册表

  if (注册表.length < MIN_注册表) {
    违规.push({
      kind: 'registry-collapsed',
      detail: `注册表只有 ${注册表.length} 条（下限 ${MIN_注册表}）—— 空集上的「三向一致」是真命题，不是检查通过`,
    })
  }

  for (const 记 of 注册表) {
    if (记.违规退出码 === 0) {
      违规.push({ kind: 'exit-code-undefined', detail: `${记.脚本} 的违规退出码是 0 —— 0 是「通过」，不是「抓住人」` })
    }
    if (记.失效退出码 === 0) {
      违规.push({ kind: 'exit-code-undefined', detail: `${记.脚本} 的失效退出码是 0 —— 闸门自己坏了不能与「通过」同码` })
    }
    if (记.违规退出码 === 记.失效退出码) {
      违规.push({
        kind: 'exit-code-collision',
        detail: `${记.脚本} 的违规码与失效码都是 ${记.违规退出码} —— 「抓住人」与「闸门自己坏了」分不开，等于没有红记录`,
      })
    }
  }

  const 文件集 = new Set(现状.文件集)
  const 登记集 = new Set(注册表.map((记) => 记.脚本))

  for (const 文件 of 现状.文件集) {
    if (!登记集.has(文件)) {
      违规.push({ kind: 'unregistered-gate', detail: `${文件} 是 scripts/check-*.ts，却没登记在注册表里 —— 新闸不许裸奔` })
    }
  }
  for (const 记 of 注册表) {
    if (!文件集.has(记.脚本)) {
      违规.push({ kind: 'missing-gate-file', detail: `${记.脚本} 登记在注册表里，但 scripts/ 下没有这个文件` })
    }
  }
  for (const 记 of 注册表) {
    const 命令 = 现状.命令集.get(记.npm脚本)
    if (命令 === undefined) {
      违规.push({
        kind: 'gate-not-in-chain',
        detail: `${记.脚本} 不在 check 链里（package.json 里没有 ${记.npm脚本}）—— 这个闸根本没在跑，它的 ✓ 是幻觉`,
      })
      continue
    }
    const m = 闸命令.exec(命令.trim())
    if (m === null || m[1] !== 记.脚本) {
      违规.push({ kind: 'gate-not-in-chain', detail: `${记.npm脚本} 指向「${命令}」，与注册表登记的 ${记.脚本} 不一致` })
    }
  }
  for (const [名, 命令] of 现状.命令集) {
    const m = 闸命令.exec(命令.trim())
    if (m === null) continue
    const 目标 = m[1] as string
    if (目标 !== 元闸 && !登记集.has(目标)) {
      违规.push({ kind: 'unregistered-gate', detail: `check 链里的 ${名} 指向 ${目标}，没登记在注册表里` })
    }
  }

  return 去重(违规)
}

/** 起一个真子进程跑闸，返回真实退出码。 */
async function 起子进程(脚本绝对路径: string, 参数: string[], cwd: string): Promise<{ 码: number; 输出: string }> {
  try {
    const { stdout, stderr } = await 执行(process.execPath, [脚本绝对路径, ...参数], {
      cwd,
      encoding: 'utf8',
      timeout: 跑闸超时,
    })
    return { 码: 0, 输出: `${stdout}${stderr}` }
  } catch (error) {
    const e = error as { code?: number | string; stdout?: string; stderr?: string }
    return { 码: typeof e.code === 'number' ? e.code : -1, 输出: `${e.stdout ?? ''}${e.stderr ?? ''}` }
  }
}

/**
 * G2：按 `注入违规` 铺夹具、真跑一条闸，返回**不成立**之处。
 * `注入违规 = true` ⇒ 期望退出码 = 记.违规退出码；`false` ⇒ 期望 `0`（正控）。
 */
export async function 跑一条(记: 闸记载, 注入违规: boolean): Promise<闸违规[]> {
  const 根 = mkdtempSync(join(tmpdir(), 'daluo-gate-'))
  try {
    const 点 = 记.造夹具(根, 注入违规)
    const 脚本绝对 = isAbsolute(记.脚本) ? 记.脚本 : join(默认仓根, 记.脚本)
    if (!existsSync(脚本绝对)) {
      return [{ kind: 'gate-missing', detail: `${记.脚本} 不存在 —— 注册表登记的闸找不到文件` }]
    }
    const 期望 = 注入违规 ? 记.违规退出码 : 0
    const 结果 = await 起子进程(脚本绝对, 点.参数, 点.cwd)
    if (结果.码 !== 期望) {
      return [
        注入违规
          ? {
              kind: 'red-missing',
              detail: `${记.脚本}：塞了违规样本却拿到退出码 ${结果.码}（应为 ${期望}）—— 这个闸抓不住它声称抓的东西`,
            }
          : {
              kind: 'false-positive',
              /**
               * **带上该闸自己的输出**（`D-04`）：`check:verify-tools` 在负载下偶发红过三次，
               * 而这条消息只说「拿到退出码 1」，**说不出是它内部哪一条检查**。
               * 闸的 stderr / stdout 尾部几十行通常就写着那一条。
               */
              detail: `${记.脚本}：合法样本却拿到退出码 ${结果.码}（应为 0）—— 这个闸会挡住合法提交，比漏报更糟`
                + `\n    它自己说：${(结果.输出 ?? '').trim().split('\n').slice(-6).join('\n    ')}`,
            },
      ]
    }
    return []
  } finally {
    rmSync(根, { recursive: true, force: true })
  }
}

/** 简易并发池：保序返回。 */
async function 并发跑<T>(任务: readonly (() => Promise<T>)[]): Promise<T[]> {
  const 出: T[] = []
  let 下一个 = 0
  const 工人 = async (): Promise<void> => {
    for (;;) {
      const i = 下一个
      下一个 += 1
      const 任务项 = 任务[i]
      if (任务项 === undefined) return
      出[i] = await 任务项()
    }
  }
  await Promise.all(Array.from({ length: Math.min(并发上限, 任务.length) }, 工人))
  return 出
}

/** G2（全部）：逐条真跑，**违规侧必红 + 合法侧必绿**。并发跑（有上限）。 */
export async function 真跑红(注册表: readonly 闸记载[]): Promise<闸违规[]> {
  const 任务 = 注册表.flatMap((记) => [() => 跑一条(记, true), () => 跑一条(记, false)])
  const 结果 = await 并发跑(任务)
  return 结果.flat()
}

export const 默认判定组: 判定组 = { 结构: 判定结构, 真跑: 跑一条 }

/** 自检用的合成记载（指向一个**内容写死**的小脚本，不碰真闸）。 */
function 合成记载(脚本: string): 闸记载 {
  return {
    脚本,
    npm脚本: '(自检)',
    违规退出码: 1,
    失效退出码: 2,
    造夹具: (根) => ({ cwd: 根, 参数: [] }),
  }
}

/** 三向一致的合成现状（≥ 下限，免得被 G4 误伤）。 */
function 合成现状(条数: number): 现状 {
  const 注册表 = Array.from({ length: 条数 }, (_, i) => ({
    ...合成记载(`scripts/check-合成${i}.ts`),
    npm脚本: `check:合成${i}`,
  }))
  return {
    仓根: '(自检)',
    文件集: 注册表.map((记) => 记.脚本),
    命令集: new Map(注册表.map((记) => [记.npm脚本, `node ${记.脚本}`])),
    注册表,
  }
}

/**
 * 内建自检：**注入一个「永远放行」的判定 ⇒ 必须当场报失败**。两条缝各证一次 ——
 * 任一缝被换成空话，这里就红。这让「自证不是摆设」成为**每次运行的启动条件**。
 */
export async function selfTest(判: 判定组 = 默认判定组): Promise<{ ok: boolean; reason?: string }> {
  const 干净 = 合成现状(MIN_注册表)
  if (判.结构({ ...干净, 文件集: [...干净.文件集, 'scripts/check-野闸.ts'] }).length === 0) {
    return { ok: false, reason: '三向不一致的样本没有被判违规 —— 结构判定已失效，先修闸再跑。' }
  }
  if (判.结构(合成现状(MIN_注册表)).length !== 0) {
    return { ok: false, reason: '三向一致的合法样本被误报 —— 闸会挡住合法提交，比漏报更糟。' }
  }

  const 根 = mkdtempSync(join(tmpdir(), 'daluo-gateselftest-'))
  try {
    const 零 = join(根, '零.ts')
    writeFileSync(零, 'process.exit(0)\n')
    if ((await 判.真跑(合成记载(零), true)).length === 0) {
      return { ok: false, reason: '「声明违规码 1、实际 exit 0」的闸没有被判出来 —— 真跑判定已失效。' }
    }
    if ((await 判.真跑(合成记载(零), false)).length !== 0) {
      return { ok: false, reason: '一个干净退出的闸在合法侧被误报 —— 真跑判定会挡住合法提交。' }
    }
  } finally {
    rmSync(根, { recursive: true, force: true })
  }
  return { ok: true }
}

/** 判「闸门失效」用：读不到 `package.json` ⇒ 受检面塌陷，不是「通过」。 */
function 有包json(根: string): boolean {
  return existsSync(join(根, 'package.json'))
}

async function main(): Promise<void> {
  const 自检 = await selfTest()
  if (!自检.ok) {
    console.error(`✗ 闸门自检失败：${自检.reason ?? '未知原因'}`)
    process.exit(2)
  }

  const 根 = process.cwd()
  if (!有包json(根)) {
    console.error(`✗ 闸门失效：${根} 下没有 package.json —— 三向穷尽无从谈起（这不是「通过」）。`)
    process.exit(2)
  }

  const 现状 = 读现状(根)
  const 结构违规 = 判定结构(现状)
  if (结构违规.length > 0) {
    console.error(`✗ 闸的闸失败：${结构违规.length} 处结构问题\n`)
    for (const v of 结构违规) console.error(`  [${v.kind}] ${v.detail}`)
    console.error('\n加新闸要走三步：scripts/ 加文件 · check 链加一条 check:<x> · 注册表登记一条（含能真红的夹具）。')
    process.exit(1)
  }

  const 真跑违规 = await 真跑红(现状.注册表)
  if (真跑违规.length > 0) {
    console.error(`✗ 闸的闸失败：${真跑违规.length} 处「红证明」不成立\n`)
    for (const v of 真跑违规) console.error(`  [${v.kind}] ${v.detail}`)
    console.error('\n处理：把该闸的夹具修到真能红（受检面下限要先喂饱），不要改闸去迁就夹具。')
    process.exit(1)
  }

  console.log(
    `✓ 闸的闸通过：已核 ${现状.注册表.length} 个闸 · 逐个真跑（违规样本 ⇒ 各自声明的非 0 退出码；合法样本 ⇒ 0），三向穷尽一致`,
  )
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main()
}
