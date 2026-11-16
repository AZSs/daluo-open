/**
 * 配置合法性闸（`G10-07` 收窄后的那一条，`spec/config-guard.md`）：**环境变量旋钮的单一来源 + 双向穷尽**。
 *
 * 为什么存在：环境变量是本仓**阻力最小**的配置面——`env.DALUO_X` 写一行就生效，没有编译期检查、
 * 没有评审阻力；加完之后「到底有哪些旋钮 / 各自缺省是什么」谁也说不清，而**没登记的旋钮 = 没人能发现的配置面**。
 * 上游那条「60 个 verify-*」里有一类正是「配置合法性」；本仓既有的 6 条闸都不管这一面
 * （`check:gates` 管的是「闸要能自证会红」，`check:architecture` 管包边界）。故**补的正是这个缺口**。
 *
 * 形态照同族的 `scripts/check-architecture.ts` / `check-source-budget.ts` 写，不发明新形态：
 *   · 判定做成**导出的纯函数**，判据直接调它；
 *   · **内建自检**：违规样本必须红、合法样本必须不红，任一不过即 `exit 2`；
 *   · **扫描面塌陷当闸门失效**（`exit 2`）——空集上的「零违规」是真命题，不是检查通过；
 *   · 只在**被直接执行**时跑闸（判据要 `import` 本模块拿纯函数，而本模块结尾会 `process.exit`）。
 *
 * 判定（双向穷尽 + 三条完整性）：
 *   · **P1 未登记**：源码里出现的旋钮不在 `旋钮们` 里（偷偷加的配置面）；
 *   · **P2 僵尸条目**：`旋钮们` 登记了但源码里根本没读（旋钮删了、账没销）；
 *   · **P3 排除表失效**：`非旋钮` 的某条在源码里已不存在（该条排的是空气 ⇒ 该删，防止排除表越长越宽）；
 *   · **P4 落点不存在**：登记的 `落点` spec 文件不在仓里（指针指向虚空）；
 *   · **P5 生成物漂移**：`schema/settings.schema.json` 与 `knob-names.generated.ts` 必须与注册表
 *     逐字节一致（两份都是**生成物**，允许漂等于让运行时按过期契约走）。
 *
 * 退出码：`0` 通过 / `1` 违规 / `2` 闸门自身失效（自检没红，或扫描面低于下限）。
 */
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, relative } from 'node:path'
import { pathToFileURL } from 'node:url'

import { 非旋钮, 旋钮名, 旋钮们 } from './config-registry.ts'
import { KNOB_NAMES_PATH, 序列化 as 序列化旋钮名单 } from './export-knob-names.ts'
import { SCHEMA_PATH, 序列化 } from './export-settings-schema.ts'

/** 受检面下限（塌陷即闸门失效）。真实值：~265 个源文件 / 40 个旋钮。 */
export const MIN_SOURCE_FILES = 200
export const MIN_KNOBS = 30

export interface 违规 {
  kind:
    | 'unregistered-knob'
    | 'stale-entry'
    | 'stale-exclusion'
    | 'missing-spec'
    | 'stale-settings-schema'
    | 'stale-knob-names'
  detail: string
}

/**
 * 裸 token 匹配（`'DALUO_X'` 与 `env.DALUO_X` 两种读法都要抓——只抓字面量会让扫描面塌掉）。
 * **不用 `\b`**：`_` 也是词字符，`__DALUO_BRAND_MARK_BOX__` 这类前置下划线的占位符会被 `\b` 漏掉
 * （实测：漏掉后排除表条目被判「排空气」）。改用「前一个字符不是字母数字」。
 */
const 旋钮正则 = /(?<![A-Za-z0-9])DALUO_[A-Z0-9_]+/g

/** 该名是不是「非旋钮」（精确名，或以 `_` 结尾的模式按前缀）。 */
function 是非旋钮(名: string): boolean {
  return 非旋钮.some((n) => (n.前缀 === true ? 名.startsWith(n.模式) : 名 === n.模式))
}

/** 一段源码里出现的旋钮名（去掉非旋钮、去重、排序）。 */
export function 抽旋钮(文本: string): string[] {
  const 出 = new Set<string>()
  for (const m of 文本.matchAll(旋钮正则)) {
    const 名 = m[0]
    if (名.endsWith('_')) continue // 前缀（如 DALUO_LLM_）本身不是旋钮
    if (是非旋钮(名)) continue
    出.add(名)
  }
  return [...出].sort()
}

/**
 * 判断（纯函数）。`源码里` = 受检面里出现过的**旋钮名**（已滤掉非旋钮）；
 * `原始` = **未过滤**的全部 `DALUO_*` token（P3 查排除表要用它——拿过滤后的名单去查，
 * 被排除的那些当然找不到，于是每条排除都会被误判成「排空气」）。
 */
export function 判定(
  源码里: readonly string[],
  登记: ReadonlySet<string>,
  仓根: string,
  原始: readonly string[],
): 违规[] {
  const 出: 违规[] = []
  const 源码集 = new Set(源码里)
  for (const 名 of [...源码集].sort()) {
    if (!登记.has(名)) {
      出.push({ kind: 'unregistered-knob', detail: `${名} 在源码里被读，却没登记在 scripts/config-registry.ts —— 未登记的旋钮就是没人能发现的配置面` })
    }
  }
  for (const k of 旋钮们) {
    if (!源码集.has(k.名)) {
      出.push({ kind: 'stale-entry', detail: `${k.名} 登记在表里，但受检面里没有任何读取点 —— 旋钮删了就把账也销掉` })
    }
    if (!existsSync(join(仓根, k.落点))) {
      出.push({ kind: 'missing-spec', detail: `${k.名} 的落点指向不存在的文件：${k.落点}` })
    }
  }
  // P3：排除表条目若在受检面里已找不到，说明它排的是空气（排除表只该越用越短）
  const 全文本 = 原始.join(' ')
  for (const n of 非旋钮) {
    if (!全文本.includes(n.模式)) {
      出.push({ kind: 'stale-exclusion', detail: `非旋钮条目「${n.模式}」在受检面里已不存在 —— 该条排的是空气，删掉它（排除表不该越攒越宽）` })
    }
  }
  return 出
}

/** 列受检面（各包的 `src` 下的 .ts / .js）。`根` 是仓根。 */
export function 列源文件(根: string): string[] {
  const 出: string[] = []
  const pkgs = join(根, 'packages')
  if (!existsSync(pkgs)) return 出
  for (const pkg of readdirSync(pkgs)) {
    const src = join(pkgs, pkg, 'src')
    if (!existsSync(src)) continue
    走(src, 出)
  }
  return 出.sort()
}
function 走(目录: string, 出: string[]): void {
  for (const e of readdirSync(目录, { withFileTypes: true })) {
    const p = join(目录, e.name)
    if (e.isDirectory()) { 走(p, 出); continue }
    // **生成物不进受检面**（issue #45）：`knob-names.generated.ts` 把全部 59 个旋钮名逐字列了一遍，
    // 收进来的话 P2（僵尸条目）就永远绿——即使某个旋钮的读取点被删光了，它仍「出现在源码里」。
    // 这是判据受检面被自己产物背书（`feedback_scan_surface_drift` 的那个形状），必须排除。
    if (e.name.endsWith('.generated.ts')) continue
    if (e.name.endsWith('.ts') || e.name.endsWith('.js')) 出.push(p)
  }
}

/**
 * 内建自检：违规样本必须红、合法样本必须不红（任一不过 ⇒ 闸门自身失效）。
 * **两条都跑在内存里**（不写临时文件）——这条闸的判定本来就是纯函数，不需要像同行那样铺夹具。
 */
function 自检(): string | undefined {
  const 违规样本 = 判定(['DALUO_没登记过'], new Set(['DALUO_登记过的']), process.cwd(), ['DALUO_没登记过'])
  if (!违规样本.some((v) => v.kind === 'unregistered-knob')) return '自检失败：未登记的旋钮没被判违规'
  // 合法样本：登记表原样喂进去 + 把排除表条目也当原始 token 喂进去（免得被 P3 误报）
  const 合法 = 判定([...旋钮名], 旋钮名, process.cwd(), [...旋钮名, ...非旋钮.map((n) => n.模式)])
  if (合法.some((v) => v.kind === 'unregistered-knob' || v.kind === 'stale-entry')) {
    return '自检失败：把登记表原样喂进去仍报未登记/僵尸'
  }
  // `settings.json` 的 schema 同步（`G10-38`）也自证：漂了的样本必须被抓、正确的样本不许误报。
  const 临时 = mkdtempSync(join(tmpdir(), 'daluo-schema-selftest-'))
  try {
    mkdirSync(join(临时, dirname(SCHEMA_PATH)), { recursive: true })
    writeFileSync(join(临时, SCHEMA_PATH), '{"drifted": true}\n')
    if (设置Schema违规(临时).length === 0) return '自检失败：漂了的 settings schema 没被抓到'
    writeFileSync(join(临时, SCHEMA_PATH), 序列化())
    if (设置Schema违规(临时).length > 0) return '自检失败：正确的 settings schema 被误报'
  } finally {
    rmSync(临时, { recursive: true, force: true })
  }
  // 运行期旋钮名单（issue #45）同法自证：写错内容必须被抓、正确内容不许误报。
  const 名单临时 = mkdtempSync(join(tmpdir(), 'daluo-knobs-selftest-'))
  try {
    mkdirSync(join(名单临时, dirname(KNOB_NAMES_PATH)), { recursive: true })
    writeFileSync(join(名单临时, KNOB_NAMES_PATH), 'export const 已知旋钮名: readonly string[] = []\n')
    if (旋钮名单违规(名单临时).length === 0) return '自检失败：漂了的旋钮名单没被抓到'
    writeFileSync(join(名单临时, KNOB_NAMES_PATH), 序列化旋钮名单())
    if (旋钮名单违规(名单临时).length > 0) return '自检失败：正确的旋钮名单被误报'
  } finally {
    rmSync(名单临时, { recursive: true, force: true })
  }
  return undefined
}

/**
 * 运行期认识的旋钮名单是否与注册表**逐字节一致**（issue #45，同 `G10-38` 范式）。
 *
 * 为什么必须逐字节：这份生成物是**运行期「未识别旋钮」告警的判据本身**——它漂了，告警就会
 * 把真旋钮报成没生效（或反过来漏报），而这两种都表现为「启动时那一行没了/多了」，查起来极贵。
 * 也不许「能 parse 就行」：内容对不上等于名单对不上。
 */
export function 旋钮名单违规(根: string): 违规[] {
  const 文件 = join(根, KNOB_NAMES_PATH)
  if (!existsSync(文件)) {
    return [{ kind: 'stale-knob-names', detail: `${KNOB_NAMES_PATH} 不在仓里 —— 跑 \`npm run knobs:export\` 生成（运行期要拿它判「未识别的 DALUO_*」）` }]
  }
  return readFileSync(文件, 'utf8') === 序列化旋钮名单()
    ? []
    : [{ kind: 'stale-knob-names', detail: `${KNOB_NAMES_PATH} 与注册表生成的不一致 —— 改完旋钮后重跑 \`npm run knobs:export\`` }]
}

/**
 * `settings.json` 的机器可读 schema 是否与注册表**逐字节一致**（`G10-38`）。
 *
 * 为什么是「逐字节」而不是「能 parse」：这份文件是**生成物**，它唯一的价值就是「与运行时同一份真相」——
 * 允许它漂，等于让编辑器按一份过期的契约去校验用户的配置。
 */
export function 设置Schema违规(根: string): 违规[] {
  const 文件 = join(根, SCHEMA_PATH)
  if (!existsSync(文件)) {
    return [{ kind: 'stale-settings-schema', detail: `${SCHEMA_PATH} 不在仓里 —— 跑 \`npm run schema:export\` 生成（设置项的机器可读契约不能缺账）` }]
  }
  return readFileSync(文件, 'utf8') === 序列化()
    ? []
    : [{ kind: 'stale-settings-schema', detail: `${SCHEMA_PATH} 与注册表生成的不一致 —— 改完设置项后重跑 \`npm run schema:export\`` }]
}

async function main(): Promise<void> {
  const 自检错 = 自检()
  if (自检错 !== undefined) {
    console.error(`✗ 闸门失效：${自检错}`)
    process.exit(2)
  }

  const 根 = process.cwd()
  const 文件 = 列源文件(根)
  const 源码里 = new Set<string>()
  const 原始集 = new Set<string>()
  for (const f of 文件) {
    const 文本 = readFileSync(f, 'utf8')
    for (const k of 抽旋钮(文本)) 源码里.add(k)
    for (const m of 文本.matchAll(旋钮正则)) 原始集.add(m[0])
  }
  const 名单 = [...源码里].sort()

  if (文件.length < MIN_SOURCE_FILES || 名单.length < MIN_KNOBS) {
    console.error(
      `✗ 闸门失效：只扫到 ${文件.length} 个源文件 / ${名单.length} 个旋钮（下限 ${MIN_SOURCE_FILES} / ${MIN_KNOBS}）`
        + '——检查受检面与排除规则；空集上的「零违规」是真命题，不是检查通过。',
    )
    process.exit(2)
  }

  const 全部 = [...判定(名单, 旋钮名, 根, [...原始集].sort()), ...设置Schema违规(根), ...旋钮名单违规(根)]
  if (全部.length > 0) {
    console.error(`✗ 配置合法性闸失败：${全部.length} 处\n`)
    for (const v of 全部) console.error(`  [${v.kind}]  ${v.detail}`)
    console.error('\n处理：新旋钮 → 在 scripts/config-registry.ts 登记（名 / 用途 / 缺省 / 落点）；删旋钮 → 把账也销掉；设置项变了 → 重跑 `npm run schema:export`；旋钮名变了 → 重跑 `npm run knobs:export`。')
    process.exit(1)
  }

  console.log(`✓ 配置合法性闸通过：已扫 ${文件.length} 个源文件 / ${名单.length} 个旋钮（逐个有登记与落点）`)
}

/** 只在**被直接执行**时跑闸（本仓惯用守卫；判据要 import 本模块拿纯函数）。 */
if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main()
}

/** 受检面（判据与夹具共用）：仓根相对路径的源文件清单。 */
export function 相对文件(根: string): string[] {
  return 列源文件(根).map((f) => relative(根, f))
}
