/**
 * 闸注册表（`G10-13`，spec/gate-red-proof.md）。
 *
 * 每个静态闸在这里登记一条「**塞违规样本 → 变红**」记录：脚本 + `check` 链里的命令名 +
 * 违规/失效两个退出码 + **一个能真造出违规的夹具构造器**。
 *
 * 为什么注册表是**代码**而不是 JSON：`造夹具` 必须真的写文件（含受检面下限所要求的填充），
 * 而守卫**会真跑它**（`check-gates.ts` 的 G2）。JSON 表达不了「怎么造」，硬塞成字符串就是自欺。
 *
 * 为什么每条自带构造器：六个闸的受检面、下限、违规形状互不相同（见 `spec/gate-red-proof.md`
 * 的参考语义与勘察记录），没有一个通用夹具能同时喂饱它们。
 */
import { execFileSync } from 'node:child_process'
import { cpSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { 非旋钮, 旋钮们 } from './config-registry.ts'
import { MIN_测试文件 } from './check-blind-spots.ts'
import { KNOB_NAMES_PATH, 序列化 as 序列化旋钮名单 } from './export-knob-names.ts'
import { SCHEMA_PATH, 序列化 as 序列化设置Schema } from './export-settings-schema.ts'
import { 认领形态, 盲区们 } from './blind-spot-registry.ts'
import { 域们 } from './real-path-registry.ts'
import { MIN_命令片段, typecheck脚本 } from './check-entry-commands.ts'
import { MIN_受检行, 受检目录 } from './check-spec-symbols.ts'
import { MIN_源文件 } from './check-principles.ts'
import { MIN_描述节点, 扫描目录 as 工具目录 } from './check-tool-definitions.ts'
import { MIN_调用点 } from './check-structured-contracts.ts'
import { 必需场景的spec } from './check-spec-scenarios.ts'
import { MIN_CLOSURE_FILES, MIN_PACKAGES } from './check-sdk-surface.ts'
import { 结构化角色登记 } from '../packages/core/src/llm/structured.ts'

/** 本仓根（注册表自身位置反推：`scripts/gate-registry.ts` ⇒ 上一级）。 */
export const 仓根 = dirname(dirname(fileURLToPath(import.meta.url)))

/** 跑点：在哪跑、带什么参数。大多数闸 `cwd` 就是夹具根；个别闸要留在真仓里跑。 */
export interface 跑点 {
  cwd: string
  参数: string[]
}

/** 一个闸的「违规样本 → 变红」记录。 */
export interface 闸记载 {
  /** 仓根相对路径（本仓）. */
  脚本: string
  /** `package.json` 里那条 `check:<x>` 的名字 —— **与脚本名不一定同名**（如 `check:templates`）。 */
  npm脚本: string
  /** 塞进违规样本后**应当**看到的退出码（`1` = 抓住人）。 */
  违规退出码: number
  /** 闸门自身失效时的退出码（`2` = 闸自己坏了）—— 必须与 `违规退出码` 分得开。 */
  失效退出码: number
  /**
   * 在一个**空**临时目录 `根` 里铺出夹具，返回跑点。
   * `注入违规 = false` ⇒ 只铺合法填充（正控：闸必须绿）。
   */
  造夹具: (根: string, 注入违规: boolean) => 跑点
}

/** 写一个文件（自动建父目录）。 */
export function 写文件(根: string, 相对: string, 内容: string): void {
  const p = join(根, 相对)
  mkdirSync(dirname(p), { recursive: true })
  writeFileSync(p, 内容)
}

/** 铺 `个数` 个空 `.ts`（空文件对所有闸都不是违规 —— 用它把受检面撑过下限）。 */
export function 填充(根: string, 目录: string, 个数: number): void {
  for (let i = 0; i < 个数; i += 1) 写文件(根, join(目录, `f${i}.ts`), '')
}

/** 写一份最小账本/策略（JSON，单换行收尾）。 */
function 写JSON(根: string, 相对: string, 值: unknown): void {
  写文件(根, 相对, `${JSON.stringify(值, null, 2)}\n`)
}

/** 每条一个闸（顺序大致与 `check` 链一致，便于对读；穷尽由 `check-gates.ts` 的 G1 保证）。 */
export const 闸们: readonly 闸记载[] = [
  {
    脚本: 'scripts/check-erasable.ts',
    npm脚本: 'check:erasable',
    违规退出码: 1,
    失效退出码: 2,
    造夹具(根, 注入违规) {
      填充(根, 'packages/filler/src', 100)
      写文件(根, 'scripts/filler.ts', '')
      if (注入违规) 写文件(根, 'packages/bad/src/x.ts', 'enum 坏样本 { A }\n')
      return { cwd: 根, 参数: [] }
    },
  },
  {
    脚本: 'scripts/check-completeness.ts',
    npm脚本: 'check:completeness',
    违规退出码: 1,
    失效退出码: 2,
    造夹具(根, 注入违规) {
      填充(根, 'packages/core/src', 39)
      填充(根, 'packages/cli/src', 39)
      填充(根, 'packages/server/src', 39)
      填充(根, 'scripts', 39)
      if (注入违规) 写文件(根, 'packages/core/src/坏.ts', '// TODO: 还没做完\nconst x = 1\n')
      return { cwd: 根, 参数: [] }
    },
  },
  {
    脚本: 'scripts/check-docs-site.ts',
    npm脚本: 'check:site',
    违规退出码: 1,
    失效退出码: 2,
    造夹具(根, 注入违规) {
      // 本闸要求与源码同 checkout（引用真实性要读 `packages/*/src`）⇒ 留在真仓里跑，
      // 用既有的 `--root=` 把站点指到夹具。站点文件从真站复制，保证合法侧真的干净。
      cpSync(join(仓根, 'docs'), join(根, 'docs'), { recursive: true })
      // 页面里的 `spec/*.md` 已包成相对链接（第 7 类）⇒ 夹具也要有 `spec/`，否则合法侧会被
      // 「链接不存在」误红（`../spec/…` 从夹具的 docs/ 解析正好落到这里）。
      cpSync(join(仓根, 'spec'), join(根, 'spec'), { recursive: true })
      if (注入违规) {
        写文件(
          根,
          'docs/坏页.html',
          '<html lang="zh"><head><meta charset="utf-8"><title>坏页</title></head>'
            + '<body><pre><code>a < b</code></pre></body></html>\n',
        )
      }
      return { cwd: 仓根, 参数: [`--root=${join(根, 'docs')}`] }
    },
  },
  {
    脚本: 'scripts/check-source-budget.ts',
    npm脚本: 'check:budget',
    违规退出码: 1,
    失效退出码: 2,
    造夹具(根, 注入违规) {
      填充(根, 'packages/filler/src', 100)
      写JSON(根, 'scripts/source-budget.json', { redline: 800, files: {}, notes: [] })
      if (注入违规) 写文件(根, 'packages/big/src/big.ts', 'const x = 1\n'.repeat(900))
      return { cwd: 根, 参数: [] }
    },
  },
  {
    脚本: 'scripts/check-architecture.ts',
    npm脚本: 'check:architecture',
    违规退出码: 1,
    失效退出码: 2,
    造夹具(根, 注入违规) {
      const 层 = ['cosmokit', 'protocol', 'cordis', 'core', 'server', 'cli']
      for (const 名 of 层) {
        写JSON(根, `packages/${名}/package.json`, { name: `@daluo/${名}`, exports: { '.': './src/index.ts' } })
        填充(根, `packages/${名}/src`, 34)
      }
      // 边：只向下（层号小 = 更基础）。合法侧必须零违规。
      写文件(根, 'packages/cordis/src/边.ts', "import '@daluo/cosmokit'\n")
      写文件(根, 'packages/core/src/边.ts', "import '@daluo/cordis'\nimport '@daluo/cosmokit'\n")
      写文件(根, 'packages/server/src/边.ts', "import '@daluo/core'\nimport '@daluo/cordis'\n")
      写文件(根, 'packages/cli/src/边.ts', "import '@daluo/core'\nimport '@daluo/server'\n")
      写JSON(根, 'scripts/architecture-policy.json', { layerOrder: 层, forbiddenDeps: [], notes: [] })
      if (注入违规) {
        // 一个**没在 layerOrder 里声明层**的包，却依赖 core ⇒ P0 未声明层。
        写JSON(根, 'packages/野包/package.json', { name: '@daluo/野包', exports: { '.': './src/index.ts' } })
        写文件(根, 'packages/野包/src/index.ts', "import '@daluo/core'\n")
      }
      return { cwd: 根, 参数: [] }
    },
  },
  {
    脚本: 'scripts/check-principles.ts',
    npm脚本: 'check:principles',
    违规退出码: 1,
    失效退出码: 2,
    造夹具(根, 注入违规) {
      // 受检面 = `packages/core/src` 的 `.ts`（撑过 `MIN_源文件`）+ 原则文档（五条原则 / 未建清单双向穷尽）。
      // 合法侧：协议字面量只在 `llm/` 下；正文 3 处【未建】与表 3 行一一对应。
      // 注入违规：把协议字面量写进 `agent/` —— 正是「模型差异漏出 llm 层」的形状。
      填充(根, 'packages/core/src/agent', MIN_源文件 - 1)
      写文件(根, 'packages/core/src/agent/real.ts', 'export const x = 1\n')
      写文件(根, 'packages/core/src/llm/client.ts', "const 协议 = 'anthropic'\n")
      if (注入违规) 写文件(根, 'packages/core/src/agent/policy.ts', "const 协议 = 'anthropic'\n")
      写文件(根, 'spec/agent-architecture-principles.md', [
        '# 原则（夹具）',
        '',
        '| 标记 | 含义 |',
        '|---|---|',
        '| 【未建】 | 如实记账（表格里的标记是解释，不是一条声明） |',
        '',
        '## 原则一：甲',
        '',
        '1.【闸】协议字面量收口在 llm 层。',
        '',
        '## 原则二：乙',
        '',
        '1.【闸】层序闸禁止编排依赖宿主。',
        '',
        '## 原则三：丙',
        '',
        '1.【落地】事件日志重放。',
        '2.【未建】分布式工作区。',
        '',
        '## 原则四：丁',
        '',
        '1.【落地】sandbox 探针。',
        '2.【未建】短期凭证。',
        '',
        '## 原则五：戊',
        '',
        '1.【闸】评测基线。',
        '2.【未建】prompt 版本指纹。',
        '',
        '## 未建清单与触发条件',
        '',
        '| 能力 | 现状 | 触发条件 |',
        '|---|---|---|',
        '| 分布式工作区 | 单机 | 多 Runtime 并发写 |',
        '| 短期凭证 | 无 | 接入外部凭证 |',
        '| prompt 版本指纹 | 无 | 需要归因到提示改动 |',
        '',
      ].join('\n'))
      return { cwd: 根, 参数: [] }
    },
  },
  {
    脚本: 'scripts/check-config.ts',
    npm脚本: 'check:config',
    违规退出码: 1,
    失效退出码: 2,
    造夹具(根, 注入违规) {
      // 受检面 = 各包的 `src`：撑够下限（闸的下限是 200 文件 / 30 旋钮）。
      填充(根, 'packages/core/src', 200)
      // 合法侧：把注册表原样铺成源码里的读取点（含非旋钮模式，免得 P3 判「排空气」），
      // 并把每个旋钮的落点文件建出来（P4 会校落点存在）。
      写文件(根, 'packages/core/src/knobs.ts', [...旋钮们.map((k) => `'${k.名}'`), ...非旋钮.map((n) => `'${n.模式}'`)].join('\n'))
      for (const k of 旋钮们) 写文件(根, k.落点, '')
      // `settings.json` 的机器可读 schema（G10-38）：合法侧必须与注册表生成的一致
      // （漂了 ⇒ P5 `stale-settings-schema`；那条规则由闸的自检用「故意漂了的样本」证）。
      写文件(根, SCHEMA_PATH, 序列化设置Schema())
      // 运行期旋钮名单（issue #45）：合法侧同样必须与注册表一致（漂了 ⇒ P5 `stale-knob-names`）。
      写文件(根, KNOB_NAMES_PATH, 序列化旋钮名单())
      if (注入违规) {
        // 一个**没登记**的旋钮：偷偷加的配置面 ⇒ P1 未登记。
        写文件(根, 'packages/core/src/偷偷加的.ts', 'const x = env.DALUO_UNREGISTERED_KNOB\n')
      }
      return { cwd: 根, 参数: [] }
    },
  },
  {
    脚本: 'scripts/check-blind-spots.ts',
    npm脚本: 'check:blind-spots',
    违规退出码: 1,
    失效退出码: 2,
    造夹具(根, 注入违规) {
      // 受检面 = 各包的 `test`：撑够下限（闸的下限是 200 测试文件 / 20 个条件跳过点）。
      填充(根, 'packages/core/test/filler', MIN_测试文件)
      // 合法侧：把**登记表认领的每种形态**都铺成真源码里的跳过点（`ctx.skip()` 走函数体，
      // 其余走 `describe.skipIf(...)`）——认领与出现必须双向穷尽，缺一条就红。
      // 每种铺**两遍**，把条件跳过点数撑过闸的下限（真实值 37 ≫ 认领的形态数）。
      const 一处 = (f: string): string =>
        f === 'ctx.skip()' ? 'export function 跳(ctx: { skip(): void }): void { ctx.skip() }' : `describe.skipIf(${f})('x', () => {})`
      const 行 = [...认领形态(), ...认领形态()].map(一处)
      写文件(根, 'packages/core/test/forms.test.ts', `${行.join('\n')}\n`)
      // 每条登记的落点文件也要在（P4 会校落点存在）。
      for (const e of 盲区们) 写文件(根, e.落点, '')
      if (注入违规) {
        // 一个**没登记**的跳过形态：偷偷加的条件跳过门 ⇒ P1 未登记。
        写文件(根, 'packages/core/test/坏.test.ts', "describe.skipIf(!hasDocker())('x', () => {})\n")
      }
      return { cwd: 根, 参数: [] }
    },
  },
  {
    脚本: 'scripts/check-real-paths.ts',
    npm脚本: 'check:real-paths',
    违规退出码: 1,
    失效退出码: 2,
    造夹具(根, 注入违规) {
      // 受检面 = 各证据文件（10 个域各一份）。合法侧：每份都写上它登记的真跑信号，
      // 于是「文件在 + 信号在 + 每个域都表过态」全部成立 ⇒ 绿。
      // 注入违规：把第一条证据写成**不含信号**的空文件 —— 正是「拿纯 mock 文件冒充真跑」的形状。
      for (const [i, e] of 域们.entries()) {
        写文件(根, e.证据, 注入违规 && i === 0 ? '// 纯 mock，没有任何真跑信号\n' : `${e.信号.join('\n')}\n`)
      }
      return { cwd: 根, 参数: [] }
    },
  },
  {
    脚本: 'scripts/check-module-hygiene.ts',
    npm脚本: 'check:hygiene',
    违规退出码: 1,
    失效退出码: 2,
    造夹具(根, 注入违规) {
      // 受检面 = `packages/*`：撑够下限（闸的下限是 6 个包 / 200 个 ts 文件）。
      // 合法侧：每个包一个 exports 指过去的 `src/index.ts`（入口 ⇒ 不是孤儿）+ 34 个 test 填充件。
      for (const 名 of ['a', 'b', 'c', 'd', 'e', 'f']) {
        写JSON(根, `packages/${名}/package.json`, { name: `@x/${名}`, exports: { '.': './src/index.ts' } })
        写文件(根, `packages/${名}/src/index.ts`, '')
        填充(根, `packages/${名}/test`, 34)
      }
      if (注入违规) {
        // 一个**没声明**的 import：幽灵依赖 ⇒ P1 未声明依赖。
        写文件(根, 'packages/a/src/index.ts', "import '幽灵包'\n")
      }
      return { cwd: 根, 参数: [] }
    },
  },
  {
    /**
     * **工具真机验收**（`U-25`）：受检对象就是**本仓的真实代码与真实数据**
     * （真源文件、真会话日志、真 git 仓、真网络栈），没法用一个空夹具喂饱。
     * `cwd` 留在真仓；违规样本靠脚本自己的 `--fault=<id>`。
     */
    脚本: 'scripts/check-verify-tools.ts',
    npm脚本: 'check:verify-tools',
    违规退出码: 1,
    失效退出码: 2,
    造夹具(_根, 注入违规) {
      return { cwd: 仓根, 参数: 注入违规 ? ['--fault=edit-dollar-literal'] : [] }
    },
  },
  {
    /**
     * **对抗审查台账**（`U-28`）：受检对象是**本仓的 git 历史**（自上个发布标签以来改过哪些必做面文件），
     * `cwd` 留在真仓。违规样本走 `--fault`（把覆盖集当空），不真改台账。
     */
    脚本: 'scripts/check-adversarial-log.ts',
    npm脚本: 'check:adversarial-log',
    违规退出码: 1,
    失效退出码: 2,
    造夹具(_根, 注入违规) {
      return { cwd: 仓根, 参数: 注入违规 ? ['--fault'] : [] }
    },
  },
  {
    /**
     * **桌面壳接线门**（`U-32`）：审查者实测「把 `will-navigate` + `setWindowOpenHandler` 整段删掉，
     * 70 条判据仍然全绿」—— 纯函数判据管不到接线。这条闸只查**接线点在不在**。
     */
    脚本: 'scripts/check-desktop-wiring.ts',
    npm脚本: 'check:desktop-wiring',
    违规退出码: 1,
    失效退出码: 2,
    造夹具(_根, 注入违规) {
      return { cwd: 仓根, 参数: 注入违规 ? ['--fault'] : [] }
    },
  },
  {
    /**
     * **桌面端对齐清单防漂闸**（`D-13`）：受检对象是 `spec/web-desktop.md` 的 50 行「现状」，
     * 所以 `cwd` 留在真仓；违规样本靠 `--fault`。
     */
    脚本: 'scripts/check-desktop-parity.ts',
    npm脚本: 'check:desktop-parity',
    违规退出码: 1,
    失效退出码: 2,
    造夹具(_根, 注入违规) {
      return { cwd: 仓根, 参数: 注入违规 ? ['--fault'] : [] }
    },
  },
  {
    /**
     * **测试清理闸**（`D-07b`）：受检对象是各包 `test` 目录里的递归删调用，`cwd` 留真仓；
     * 违规样本走 `--fault`。
     * （这里原本写成通配的包路径，其中的 `*` 加斜杠**提前闭合了这个块注释** —— 同一个坑本仓记过一次。）
     */
    脚本: 'scripts/check-test-cleanup.ts',
    npm脚本: 'check:test-cleanup',
    违规退出码: 1,
    失效退出码: 2,
    造夹具(_根, 注入违规) {
      return { cwd: 仓根, 参数: 注入违规 ? ['--fault'] : [] }
    },
  },
  {
    脚本: 'scripts/check-ledger.ts',
    npm脚本: 'check:ledger',
    违规退出码: 1,
    失效退出码: 2,
    造夹具(根, 注入违规) {
      // 合法侧：一份**自洽**的账本，且喂饱闸的扫描面下限（400 条 / 100 勾选）。
      // 注入违规：把 roadmap 的「总条目」改错 1 —— 正是「只有照法重算才会现形」的那种漂。
      //
      // **三个文件都要铺**：受检面 = 活跃账本 + 两个归档条目文件
      // （`TODO-archive/items-until-2026-10.md` 与 `TODO-archive/2026-11-legacy-ledger.md`）。
      // 只写 `TODO.md` 时闸读不到归档会 ENOENT ⇒ 被闸的闸判成「合法样本却红」（2026-11 归档落地时
      // 就是这么红了一次；2026-11-25 旧账本备份进来时**又红了一次**，同一个坑）。**这同时是受检面的判据**：
      // 400 条故意拆成「200 活跃 + 100 + 100 归档」，若闸哪天退化成只扫 `TODO.md`，200 < 下限 400
      // ⇒ exit 2，闸的闸当场抓出来。
      const 造 = (起: number, 数: number, 勾到: number): string[] => Array.from({ length: 数 }, (_, i) =>
        `- [${起 + i < 勾到 ? 'x' : ' '}] **G1-${String(起 + i + 1).padStart(3, '0')} 条目${起 + i + 1}**`)
      写文件(根, 'TODO.md', `${造(0, 200, 150).join('\n')}\n`)
      写文件(根, 'TODO-archive/items-until-2026-10.md', `${造(200, 100, 150).join('\n')}\n`)
      写文件(根, 'TODO-archive/2026-11-legacy-ledger.md', `${造(300, 100, 150).join('\n')}\n`)
      const 表 = (号: string, 数: number, 组成: string): string => `| ${号} x | ${数} | ${组成} |`
      写文件(根, 'spec/agent-parity-roadmap.md',
        `- 总条目：**${注入违规 ? 401 : 400}**\n- 已完成：**150**\n`
          + [表('①', 0, 'G3 0 + G8 0 + G10 0'), 表('②', 400, 'G1 400 + G2 0'), 表('③', 0, 'G4 0'),
            表('④', 0, 'G5 0'), 表('⑤', 0, 'G6 0 + S 批 0'), 表('⑥', 0, 'G7 0'), 表('⑦', 0, 'G9 0')].join('\n')
          + '\n| **合计** | **400** | |\n'
          + ['G1 400', 'G2 0', 'G3 0', 'G4 0', 'G5 0', 'G6 0', 'G7 0', 'G8 0', 'G9 0', 'G10 0']
              .map((c, i) => `| t${i} | ${c.split(' ')[0]} | ${c.split(' ')[1]} |`).join('\n')
          + '\n')
      return { cwd: 根, 参数: [] }
    },
  },
  {
    脚本: 'scripts/check-entry-commands.ts',
    npm脚本: 'check:entries',
    违规退出码: 1,
    失效退出码: 2,
    造夹具(根, 注入违规) {
      // 受检面 = 规范文档（命令片段撑过下限）+ 接线两侧。
      // 合法侧：文档只写 npm run typecheck，接线指向带锁带缓存的入口脚本；
      // 注入违规：文档里写回 `npx tsc --noEmit` —— 正是「规范教人走旁路」的形状。
      const 合法命令 = Array.from({ length: MIN_命令片段 }, () => '`npm run typecheck`')
      写文件(根, 'CLAUDE.md',
        `# 规范\n\n- typecheck：${合法命令.join(' / ')}\n`
          + (注入违规 ? '- 或者直接 `npx tsc --noEmit`\n' : ''))
      写文件(根, 'package.json', `${JSON.stringify({ scripts: { typecheck: `node ${typecheck脚本}` } }, null, 2)}\n`)
      写文件(根, typecheck脚本, "await 带锁运行('/x.lock', () => run(['tsc', '--tsBuildInfoFile', 构建信息]))\n")
      return { cwd: 根, 参数: [] }
    },
  },
  {
    脚本: 'scripts/check-spec-symbols.ts',
    npm脚本: 'check:spec-symbols',
    违规退出码: 1,
    失效退出码: 2,
    造夹具(根, 注入违规) {
      // 受检面 = `spec/` 里「同一行既点了真源码文件、又点了符号」的行（撑过下限）。
      // 合法侧：`MIN_受检行` 行点名的 `inspectVerification` 真在 `packages/core/src/index.ts`（词表也就有它）；
      // 注入违规：一行写了个改了名的符号 —— 正是「代码改了名、spec 没跟上」的形状。
      写文件(根, 'packages/core/src/index.ts', 'export function inspectVerification(): void {}\n')
      const 行们 = Array.from({ length: MIN_受检行 }, (_, i) =>
        `- 第 ${i + 1} 条：\`packages/core/src/index.ts\` 的 \`inspectVerification\``)
      const 漂 = 注入违规 ? '- 漂了：`packages/core/src/index.ts` 的 `needsVerificationFake`\n' : ''
      写文件(根, `${受检目录}/a.md`, `${行们.join('\n')}\n${漂}`)
      return { cwd: 根, 参数: [] }
    },
  },
  {
    脚本: 'scripts/check-spec-scenarios.ts',
    npm脚本: 'check:spec-scenarios',
    违规退出码: 1,
    失效退出码: 2,
    造夹具(根, 注入违规) {
      // 受检面由脚本里的清单决定 ⇒ **从清单 import**，不在这里硬编码文件名（改名会漂）
      for (const 项 of 必需场景的spec) {
        写文件(根, 项.spec, [
        '## 用户故事', '', '- 作为 A，我要 B，以便 C', '',
        '## 验收场景', '',
          // **GWT 形态**（`D-02`）：合法夹具必须是「假设/当 … 则 …」，否则闸会挡合法提交（G2 正控会红）
          '- AC-1：假设 X，当 Y，则 Z',
          `- ${注入违规 ? 'AC-3' : 'AC-2'}：假设 P，当 Q，则 R`, '',
        ].join('\n'))
        for (const f of 项.测试) 写文件(根, f, 'it("[AC-1] a")\nit("[AC-2] b")\nit("[AC-3] c")\n')
      }
      return { cwd: 根, 参数: [] }
    },
  },
  {
    脚本: 'scripts/check-sdk-surface.ts',
    npm脚本: 'check:sdk-surface',
    违规退出码: 1,
    失效退出码: 2,
    造夹具(根, 注入违规) {
      // 受检面：core 的策展闭包（要有足够多文件撑过下限）+ 若干包声明。
      // 违规样本 = 闭包里引入白名单外的第三方（`lodash`）。
      const 文件s: string[] = []
      for (let i = 0; i < MIN_CLOSURE_FILES + 5; i += 1) {
        const 名 = `f${i}.ts`
        文件s.push(`export * from './${名}'`)
        // 合法侧要有 ≥3 个白名单裸导入（否则闭包撞「裸导入数下限」⇒ 闸失效 2，而不是通过）
        const 头 = i === 1 ? "import { a } from 'node:fs'\n" : i === 2 ? "import { z } from 'zod'\n" : i === 3 ? "import { Context } from '@daluo/cordis'\n" : ''
        写文件(根, `packages/core/src/${名}`, 注入违规 && i === 0 ? "import 'lodash'\nexport const x = 1\n" : `${头}export const x = 1\n`)
      }
      写文件(根, 'packages/core/src/index.ts', 'export const x = 1\n')
      写文件(根, 'packages/core/package.json', `${JSON.stringify({ name: '@daluo/core', sideEffects: false, exports: { '.': './src/index.ts' } }, null, 2)}\n`)
      for (let i = 0; i < MIN_PACKAGES + 2; i += 1) {
        写文件(根, `packages/p${i}/package.json`, `${JSON.stringify({ name: `@daluo/p${i}`, private: true }, null, 2)}\n`)
        写文件(根, `packages/p${i}/src/x.ts`, 'export const a = 1\n')
      }
      // 核心闭包里还要有 `export *` 边，否则闭包只有 index 一个文件（低于下限 ⇒ exit 2）
      写文件(根, 'packages/core/src/index.ts', 文件s.join('\n') + '\n')
      return { cwd: 根, 参数: [] }
    },
  },
  {
    脚本: 'scripts/check-tool-definitions.ts',
    npm脚本: 'check:tool-defs',
    违规退出码: 1,
    失效退出码: 2,
    造夹具(根, 注入违规) {
      // 受检面 = 工具目录里的 `description` 节点（撑过下限）。
      // 合法侧：描述只插模块常量；注入违规：把一个环境量拼进描述 —— 正是「前缀缓存跨进程全废」的形状。
      const 凑数 = Array.from({ length: MIN_描述节点 }, (_, i) => `  { description: '工具 ${i}（默认 ${'${BASH_DEFAULT_TIMEOUT_MS / 1000}'}s）' },`)
      写文件(根, `${工具目录}/fixture-tools.ts`,
        `const 工具s = [
${凑数.join('\n')}
${注入违规 ? "  { description: `当前目录 ${process.cwd()}` },\n" : ''}]
`)
      return { cwd: 根, 参数: [] }
    },
  },
  {
    脚本: 'scripts/check-evidence-secrets.ts',
    npm脚本: 'check:evidence-secrets',
    违规退出码: 1,
    失效退出码: 2,
    造夹具(根, 注入违规) {
      // 受检面 = 证据文件（`TODO.md` / `TODO-archive/` / `postmortem/` / `.scratch/`），夹具只喂 `postmortem/logs` 一份。
      // 合法侧：一行普通回执（不该报）；注入违规：一行带 `sk-` 的 Authorization
      // —— 正是「冒烟/评测把 key 打进了证据日志」的形状。
      写文件(根, 'postmortem/logs/run.log', 注入违规
        ? 'Authorization: Bearer sk-abcdefghijklmnopqrstuvwxyz012345\n'
        : '回复：干完了（无凭证）\n')
      return { cwd: 根, 参数: [] }
    },
  },
  {
    脚本: 'scripts/check-readme-anchors.ts',
    npm脚本: 'check:readme',
    违规退出码: 1,
    失效退出码: 2,
    造夹具(根, 注入违规) {
      // 受检面 = README 里的「带单位数字声明」+ 锚点有效性（≥3 条声明，下方三条正好喂饱）。
      // 合法：三条声明都带锚点（npm 脚本 / shell 命令 / 文件:行）；
      // 注入违规：把第一条的锚点删掉 —— 正是「README 写了个数字、读者无从复算」的形状。
      写文件(根, 'package.json', JSON.stringify({ scripts: { 'check:benchmark': 'node scripts/check-benchmark.ts' } }, null, 2) + '\n')
      写文件(根, 'docs/x.md', '# x\n')
      写文件(根, 'README.md', [
        '# t',
        '',
        '章节 5 章（复算：`ls docs/chapters/*.html | wc -l`）',
        '事件 48 种（口径：`docs/x.md:1`）',
        // 放最后：锚点窗口只取「本行 + 下一行」，违规声明若夹在中间会被下一条的锚点掩护
        `体积约 51M${注入违规 ? '' : '（复算：`npm run check:benchmark`）'}`,
        '',
      ].join('\n'))
      return { cwd: 根, 参数: [] }
    },
  },
  {
    脚本: 'scripts/check-tools-table.ts',
    npm脚本: 'check:tools-table',
    违规退出码: 1,
    失效退出码: 2,
    造夹具(根, 注入违规) {
      // 受检面 = `spec/tools.md` 的「## 工具清单」表 vs `assembleTools` 实际集合（读真代码）。
      // 合法：复制真表（与真实装配一致）；注入违规：追加一行幽灵工具（正是「spec 表漂了」的形状）。
      cpSync(join(仓根, 'spec', 'tools.md'), join(根, 'spec', 'tools.md'))
      if (注入违规) {
        const p = join(根, 'spec', 'tools.md')
        writeFileSync(p, readFileSync(p, 'utf8').replace('\n## 演进：编排类工具面', '\n| `ghost_tool` | false | 幽灵行 |\n\n## 演进：编排类工具面'))
      }
      return { cwd: 根, 参数: [] }
    },
  },
  {
    脚本: 'scripts/check-benchmark.ts',
    npm脚本: 'check:benchmark',
    违规退出码: 1,
    失效退出码: 2,
    造夹具(根, 注入违规) {
      // 受检面 = `docs/benchmark/results/*.json`（+ README 存在；≥1 份归档）。
      // 合法：口径字段齐全的归档；注入违规：**缺 model**（正是「只有分数、不知道跑在哪个模型上」的
      // 不可复算成绩单）——闸必须点出 `model`。
      写文件(根, 'docs/benchmark/README.md', '# 基准归档\n')
      写文件(根, 'docs/benchmark/results/a.json', JSON.stringify({
        format: 'daluo-benchmark-v2',
        suite: 'core',
        ...(注入违规 ? {} : { model: 'scripted' }),
        trials: 1,
        timeoutMs: 120000,
        generatedAt: '2026-11-19T00:00:00.000Z',
        cache: { promptTokens: 0, cachedTokens: null, hitRatePercent: null, steadyCases: 0, missingCases: 1, coldOnlyCases: 0, notes: ['命中率 = Σcached/Σprompt'] },
        results: [{ case: 'demo', ok: true, score: 1, cache: { promptTokens: 0, cachedTokens: null, hitRatePercent: null, steadyObservations: 0, missingCachedRounds: 1 } }],
      }, null, 2) + '\n')
      return { cwd: 根, 参数: [] }
    },
  },
  {
    脚本: 'scripts/check-publish-guard.ts',
    npm脚本: 'check:publish-guard',
    违规退出码: 1,
    失效退出码: 2,
    造夹具(根, 注入违规) {
      // 受检面 = `packages/*`（下限 10 个包）。合法：全部 private；注入违规：一个非 private 且无
      // publishConfig / LICENSE —— 正是「内部包忘了 private，一次 npm publish 就发到公共 registry」的形状。
      for (let i = 0; i < 10; i += 1) 写文件(根, `packages/p${i}/package.json`, JSON.stringify({ name: `@t/p${i}`, private: true }) + '\n')
      if (注入违规) 写文件(根, 'packages/bad/package.json', JSON.stringify({ name: '@t/bad', version: '0.0.1' }) + '\n')
      return { cwd: 根, 参数: [] }
    },
  },
  {
    脚本: 'scripts/check-tracked-budget.ts',
    npm脚本: 'check:tracked-budget',
    违规退出码: 1,
    失效退出码: 2,
    造夹具(根, 注入违规) {
      // 受检面 = `git ls-files` 的 tracked 文件（下限 100）。合法：120 个小文件、总量/分项/模式账都在上限内；
      // 注入违规：`.scratch/` 塞一个超上限的文件 —— 正是「过程产物把 tracked 体积吃掉」的形状；
      // 另塞一个超模式下限的 `spec/*-history.md` —— 两本账（`scopes` / `patterns`）都要能红。
      写文件(
        根,
        'scripts/tracked-budget.json',
        JSON.stringify({
          redline: { totalBytes: 100_000 },
          scopes: { '.scratch/': 1_000, 'spec/': 1_000 },
          patterns: { 'spec/*-history.md': 2_000 },
        }) + '\n',
      )
      for (let i = 0; i < 120; i += 1) 写文件(根, `src/f${i}.ts`, 'x')
      写文件(根, 'spec/a.md', 'x'.repeat(500))
      写文件(根, 'spec/a-history.md', 'x'.repeat(800))
      if (注入违规) {
        写文件(根, '.scratch/big.bin', 'x'.repeat(5_000))
        写文件(根, 'spec/b-history.md', 'x'.repeat(3_000))
      }
      // **净化 GIT_***：从 pre-commit 钩子跑时环境里有 GIT_DIR/GIT_INDEX_FILE，
      // 不净化的话 `git init/add` 会作用到真实仓而不是夹具（本闸实测踩到：夹具红了却拿到 0）。
      const 洁净env = Object.fromEntries(Object.entries(process.env).filter(([名]) => !名.startsWith('GIT_')))
      execFileSync('git', ['init', '-q'], { cwd: 根, env: 洁净env })
      execFileSync('git', ['add', '-A'], { cwd: 根, env: 洁净env })
      return { cwd: 根, 参数: [] }
    },
  },
  {
    脚本: 'scripts/check-lint.ts',
    npm脚本: 'check:lint',
    违规退出码: 1,
    失效退出码: 2,
    造夹具(根, 注入违规) {
      // 受检面 = 各包 `src/**` + `scripts/**`，且有「受检文件数下限」（MIN_文件=400）——夹具必须撑过它。
      // 合法侧：400 个 `export const`（导出声明不算未使用）；注入违规：`var x: any` + 未使用的局部变量
      // —— 正是「风格退化悄悄混进来」的形状（var / any / 死变量三类一起塞）。
      for (let i = 0; i < 400; i += 1) 写文件(根, `packages/core/src/f${i}.ts`, `export const v${i} = ${i}\n`)
      if (注入违规) 写文件(根, 'packages/core/src/bad.ts', 'var x: any\nconst unused = 1\n')
      return { cwd: 根, 参数: [] }
    },
  },
  {
    脚本: 'scripts/check-structured-contracts.ts',
    npm脚本: 'check:structured',
    违规退出码: 1,
    失效退出码: 2,
    造夹具(根, 注入违规) {
      // 受检面 = 扫描面（core + 能力包）下**调共用实现**的文件（撑过调用点下限）。
      // 夹具**按真仓登记表生成**（同源）：登记表改了夹具自动跟——不然夹具会先漂，
      // 然后这道闸的 G2 就变成「在一个不存在的仓上演示变红」。登记表的 `文件` 列是
      // 仓库根相对路径（多扫描根口径），所以直接落在 `${根}/${文件}`——这恰好把
      // core 与 memory 两个扫描根都喂到（搬家后夹具天然覆盖双根）。
      for (const 文件 of new Set(结构化角色登记.map((r) => r.文件))) {
        const 调用们 = 结构化角色登记
          .filter((r) => r.文件 === 文件)
          .map((r) => `const ${r.契约} = {} as never\nparseStructured(t, ${r.契约}${r.候选 === '含围栏' ? ", { 候选: '含围栏' }" : ''})`)
        写文件(根, 文件, `${调用们.join('\n')}\n`)
      }
      // 注入违规：一个**没登记**的调用点 —— 正是「加一盏新角色先写代码、不登记失败策略」的形状。
      if (注入违规) 写文件(根, 'packages/core/src/agent/未登记的新角色.ts', 'parseStructured(t, s)\n')
      return { cwd: 根, 参数: [] }
    },
  },
]
