/**
 * skill 工具（spec/skill.md）：两阶段渐进披露的**第二阶段**——模型选中技能后加载正文。
 *
 * 阶段一（listing：仅 name + description）由装配方产出、经动态 context 块注入
 * （**不进静态 system** —— 静态前缀须字节稳定，见 system-prompt.ts 的稳定化原则）。
 *
 * **本工具只依赖 SkillRegistry**，不知道技能来自文件系统还是远程/MCP——这是分层的意义：
 * 加新来源只需实现 Provider 并注册，工具层不必改（对齐 dsh `dsh-tool-skill` 只依赖 `ctx.skills`）。
 *
 * 正文渲染带 **base dir**（对齐 claudecode `Base directory for this skill: <dir>`）——
 * 但它给的是**位置**，不是「相对路径的基点」：工具的参数相对路径按工作目录解析，模型要拿它拼绝对路径
 * （原委见 `spec/skill.md` 演进节 2026-11-13）。
 */
import type { Tool } from '../tool.ts'
import type { SkillRegistry } from '../../skill/registry.ts'
import { 模型可见的 } from '../../skill/invocation-flags.ts'
import { 插值命令, 替换技能变量 } from '../../skill/interpolate.ts'
import { DEFAULT_SKILL_FACTS, 应用技能钩子, 替换参数占位 } from '../../skill/hooks.ts'
import type { SkillRuntime } from '../../skill/runtime.ts'
import { skillDeclarationsOf } from '../../skill/provider.ts'
import type { SkillCandidate } from '../../skill/provider.ts'
import { SKILL, 规范工具名 } from './names.ts'

export const SKILL_TOOL_NAME = SKILL

/** listing 单条描述上限（防单个技能撑爆 listing 预算；对齐 claudecode 250 字符量级）。 */
const MAX_LISTING_DESC_CHARS = 200

/**
 * listing 的**总**字符预算（比上下文块预算 `MAX_CONTEXT_BLOCK_CHARS = 4000` 小 400：块前缀、
 * 换行、以及末尾那句「另有 N 个未列出」都要在这个数里）。
 *
 * 为什么需要有自己的一层（2026-11-13，用户在他的实机上核出）：整块兜底那个截断是**按字符硬切**，
 * 切点落在某一行的中间 ⇒ 最后那个技能的 name 可能是半截（模型会去调一个不存在的名字），而丢掉
 * 几条**没人说**。30 个技能实测被切到 21 条、`pmf-*` / `popo-*` / `web-search-codemaker` 全部消失，
 * 看上去却像「按相关性筛过了」——典型的静默变短。所以这里改成**逐行装、装不下就停**，并在尾巴
 * 上说清还剩几条。11 个技能 ≈ 2312 字符时余量还有 1600 上下（约 5–6 个技能就会撞线）。
 */
export const MAX_SKILL_LISTING_CHARS = 3600

/**
 * 渲染技能目录（listing；阶段一）。返回 undefined = 无技能可列（不注入空块）。
 * **只含 name + description**——正文不进 listing（省上下文，用时才加载）。
 *
 * 超预算时**按行边界截断**并报出未列条数（见 `MAX_SKILL_LISTING_CHARS` 的注释：半截名字比
 * 少列几个更坏，而「少列了几个」必须说出来，否则模型以为这就是全部、人也不会去查）。
 */
export function renderSkillListing(candidates: readonly SkillCandidate[]): string | undefined {
  if (candidates.length === 0) return undefined
  const 头 = '可用技能（用 skill 工具按名调用，加载其完整指令）：'
  const 行 = candidates.map((s) => {
    const d = s.description.length > MAX_LISTING_DESC_CHARS
      ? `${s.description.slice(0, MAX_LISTING_DESC_CHARS)}…`
      : s.description
    /**
     * **别名要可发现**（第一轮审查 P1-3）：只用正名列出、却在参数说明里写「须是列出的名字之一」，
     * 模型根本不知道别名存在——那 `aliases` 就成了只给配置层看的死能力。
     */
    const 别名 = skillDeclarationsOf(s.metadata, s.name).aliases
    // 插件来源要可发现：同名技能在多插件/项目技能之间谁生效，listing 里得看得出来源。
    // 只标 `plugin:`，项目/用户技能保持逐字不变（不拿所有技能去付这段 token）。
    const 来源 = s.source.startsWith('plugin:') ? `〔来源：${s.source}〕` : ''
    return `- ${s.name}${来源}${别名.length > 0 ? `（别名：${别名.join('、')}）` : ''}: ${d}`
  })
  const 全部 = (): string => `${头}\n${行.join('\n')}`
  const 截到 = (取: number): string =>
    `${头}\n${行.slice(0, 取).join('\n')}\n…另有 ${行.length - 取} 个技能未列出（超出清单预算 ${MAX_SKILL_LISTING_CHARS} 字符）`

  const 全文 = 全部()
  if (全文.length <= MAX_SKILL_LISTING_CHARS) return 全文
  // 从「差一条」往回收：尾巴那行也要在预算内（极端长的单条名字可能一路收到 0 条）
  let 取 = 行.length - 1
  while (取 > 0 && 截到(取).length > MAX_SKILL_LISTING_CHARS) 取--
  return 截到(取)
}

/**
 * **本次 run 的技能面**（发现 + 档白名单过滤 + 造工具），三个出口同源于这一份。
 *
 * 为什么整段搬到这里而不是留在 `runner.ts`：那个文件贴着源码预算上限，而这段是「技能面」自己的
 * 装配逻辑，跟工具定义天然同处；`runner` 只留三行接线。
 *
 * **`[]` 与省略必须分开**：`[]` ⇒ 过滤成空 ⇒ 不造工具（这个档没有技能面，listing 也不注入）；
 * 省略 ⇒ 全量（逐字同改动前）。写 `allowlist?.length > 0 ? filter : 全量` 就把两者抹平了，
 * 而那正是「`mcp: []` 被当成没声明」那个坑的翻版。
 *
 * 「点名了发现不到的技能」**不在这里抛**：校验在装配方（chat-routes 换 400）。run 内抛的时候
 * SSE 头可能已经发出，用户只看得到一条 failed run 加断流。
 */
export async function 装配技能面(
  skills: SkillRegistry | undefined,
  cwd: string,
  allowlist: readonly string[] | undefined,
  runtime?: SkillRuntime,
): Promise<{ candidates: readonly SkillCandidate[]; tool?: Tool; listing?: string }> {
  if (skills === undefined) return { candidates: [] }
  // `[]` = 这个档没有技能面：连 list 都不该跑（插件 200 条 × 256KB 的扫描/解析是白付）
  if (allowlist !== undefined && allowlist.length === 0) return { candidates: [] }
  const 全部 = await skills.list({ cwd })
  /**
   * 白名单过滤**认别名**（第一轮审查 P1-1）：用户在 `skills:` 里写 `a1`（某技能的别名）也该生效。
   * 正名仍然优先（`allowlist` 里同时有正名与别名时结果一样，不需要特判）。
   */
  const candidates = allowlist === undefined
    ? 全部
    : 全部.filter((c) => allowlist.includes(c.name) || skills.aliasesOf(c.name).some((a) => allowlist.includes(a)))
  const listing = renderSkillListing(模型可见的(candidates))
  if (candidates.length === 0) return { candidates }
  return {
    candidates,
    ...(listing === undefined ? {} : { listing }),
    tool: createSkillTool({
      registry: skills,
      cwd,
      ...(allowlist === undefined ? {} : { allowed: candidates.map((c) => c.name) }),
      // 工具说明里的「可用技能」只列**模型侧可见**的；`allowed` 仍是全量（显式调用不受影响）。
      listed: 模型可见的(candidates).map((c) => c.name),
      ...(runtime === undefined ? {} : { runtime }),
    }),
  }
}

export interface SkillToolOptions {
  /** 技能注册表（唯一依赖——来源对工具透明）。 */
  registry: SkillRegistry
  /** 当前查询上下文（传给 registry.get）。 */
  cwd: string
  /**
   * 本次 run 的技能运行时：授权面（`allowed-tools`）与插值执行器。
   * 缺省 = 两者都不做（逐字同改动前：不声明规则、正文原样返回）。
   */
  runtime?: SkillRuntime
  /**
   * **这个 agent 可见的技能名**（`spec/agent-profiles.md` 的 `skills` 白名单）。
   *
   * 给了一切以它为准：description 只列它、run 只加载它。缺省 = 全量（逐字同改动前）。
   *
   * 为什么要在这里再挡一次（而不是只过滤 listing）：技能面有**三个**出口——listing、
   * 工具 description、`run` 里的 `registry.get`。只收 listing 会得到「显示面变了、行为没变」：
   * 模型从 description 或历史里知道名字，照样能加载那个「不该存在」的技能。
   */
  allowed?: readonly string[]
  /**
   * **说明里列出的技能名**（`spec/builtin-skills.md` §2 的模型侧清单）。
   *
   * 与 `allowed` 分开是刻意的：`disable-model-invocation` 只该让「模型自己挑不到」，
   * 不该让「显式按名加载」失效。缺省 = `allowed`（或全量），逐字同改动前。
   */
  listed?: readonly string[]
}

export function createSkillTool(opts: SkillToolOptions): Tool {
  const names = opts.allowed ?? opts.registry.names()
  const 说明名单 = opts.listed ?? names
  /** 说明用的名字清单（模型侧可见的那部分）。 */
  const 描述清单 = (): string => (说明名单.length > 0 ? 说明名单.join(', ') : '无')
  /** 报错用的名字清单（真正可加载的那部分——报错要指路，不能把禁用的也列出来当可选）。 */
  const 可用清单 = (): string => (names.length > 0 ? names.join(', ') : '无')
  return {
    name: SKILL,
    readOnly: true, // 只读：加载技能正文到上下文，无外部世界副作用
    capability: 'skill', // 装配行为指引（SKILL_PROMPT）
    description:
      '加载并执行一个技能（skill）——技能是预写的领域指令集，加载后按其中步骤行事。' +
      (说明名单.length > 0 ? `可用技能：${描述清单()}。` : '当前无可用技能。') +
      '仅当任务与某技能描述匹配时调用；不要猜测技能名。',
    parameters: {
      type: 'object',
      properties: {
        name: { type: 'string', description: '技能名（须是列出的可用技能之一）' },
        args: { type: 'string', description: '技能参数（原样传给技能；正文里的 $ARGUMENTS 会被替换成它）' },
      },
      required: ['name'],
    },
    maxResultSizeChars: 60_000, // 技能正文可能较长（步骤/规范），给足预算
    async run(input) {
      const name = typeof input.name === 'string' ? input.name.trim() : ''
      if (!name) return { kind: 'error', message: 'skill: 缺 name' }
      /**
       * **名单检查要认别名**（第一轮审查 P1-1）：白名单通常是**正名**（`spec/agent-profiles.md` 的
       * `skills:` 写的是技能名），而模型可能用别名调用。先 `resolveName` 再比名单——否则
       * 「别名调用」会被判成「不在名单里」，功能在带白名单的档里静默不可用。
       */
      const 正名 = opts.registry.resolveName(name)
      if (opts.allowed !== undefined && !opts.allowed.includes(正名) && !opts.allowed.includes(name)) {
        return {
          kind: 'error',
          message: `skill: 技能 '${name}' 不在这个 agent 的可用技能里（可用：${可用清单()}）`,
        }
      }
      const def = await opts.registry.get(正名, { cwd: opts.cwd })
      if (!def) {
        return {
          kind: 'error',
          message: `skill: 未知技能 '${name}'（可用：${可用清单()}）`,
        }
      }
      // base dir 头：告诉模型这个技能的脚本/模板**在哪**。
      //
      // **不能写「正文里的相对路径均相对该目录」**（2026-11-13 实测纠正）：本 harness 不把技能
      // 复制进工作目录，而工具参数里的相对路径按**执行基点**（工作目录）解析，见
      // `spec/session-working-directory.md`；技能目录本身也当不了执行基点——`执行基点()` 只认
      // 边界根内的候选（越界 fail-closed 落回 cwd）。所以照抄正文里的 `scripts/x.py`、
      // `../兄弟技能/y.mjs`（真实现场：`analyse-e2e-execution/SKILL.md` 引用
      // `../analyse-codegen-bug/download-sandbox-logs.mjs`）会落到工作目录下 → ENOENT。
      // 给的路径本身可达（策略面上技能根在只读可及根里），缺的只是「拼成绝对路径」这一步。
      const dirNote = def.resourceBase
        ? `技能目录：${def.resourceBase}\n（工具参数里的相对路径按工作目录解析，不是按上面这个目录——要读这里的脚本/模板，请把上面这个路径与文件拼成绝对路径）\n`
        : ''
      /**
       * **声明面**（`K-01`）：`disallowed-tools` 与 `hooks` 是**行为声明**，加载时如实带给模型。
       *
       * - `disallowed-tools` 渲染成一条**硬性约束**（不是建议）：本仓不按会话激活态去 policy 层拦
       *   （那要「当前激活技能」这种会话态，属事件化改造，见 `spec/skill.md` 演进节），所以这里是
       *   **模型自律 + 判据可钉**的那一层——说清「不许用」，并在 spec 里写明"policy 不拦"。
       * - `hooks` 本版**只解析与告知**：要让技能 hook 真生效，得改 `hooks/external.ts` 的装配面，
       *   那是另一笔账。**明说「本版不执行」**，不让模型以为挂了钩子。
       */
      const 声明 = skillDeclarationsOf(def.metadata, def.name)
      /**
       * 措辞取「约束」而不是「你可以照用」（第一轮审查点出的风险）：把这句写成「policy 不拦」等于
       * 教模型「那你可以用」。所以只给**禁令本身**，把「不强制」这条事实留给**配置者**（注册表的 warn），
       * 不进模型上下文。
       */
      // 旧名归一（T-04）：旧技能写 `write_file` 时，别让模型被告知一个不存在的名字。
      const 约束 = 声明.disallowedTools.length > 0
        ? `本技能要求：加载后不要使用这些工具——${声明.disallowedTools.map(规范工具名).join('、')}\n`
        : ''
      const 钩子 = 声明.hooks.length > 0
        ? `本技能声明了 hooks（${声明.hooks.join('、')}）——本版**不执行**它们（只做解析与告知）\n`
        : ''
      const 别名 = 声明.aliases.length > 0 ? `（别名：${声明.aliases.join('、')}）` : ''
      /**
       * **授权面落地**（`spec/builtin-skills.md` §3）：加载即声明，run 结束由宿主 `clear()`。
       * 声明失败（没有运行时）不改行为——技能照常加载，只是不追加放行规则。
       */
      // 无条件声明：同一技能的正文被改成「不再声明 allowed-tools」时，要能把上一次的规则撤掉
      //（`SkillGrants.declare` 对空声明是 delete，不是「什么都不做」）。
      opts.runtime?.grants?.declare(def.name, 声明.allowedTools)
      /**
       * **正文替换**（§4）：先换 `${DALUO_SKILL_DIR}`，再执行独立成行的 `` !`cmd` ``。
       * 没有注入执行器时插值原样保留（core 不自己 spawn，理由见 `skill/interpolate.ts` 头注）。
       */
      const rawArgs = typeof input.args === 'string' ? input.args : ''
      /**
       * 顺序是刻意的：**先**替换 `$ARGUMENTS`（逐行、跳过插值命令行），**再**跑命令插值。
       * 这样命令输出里的字面 `$ARGUMENTS` 不会被二次替换，用户参数也不会被拼进要执行的命令里。
       */
      let 正文 = 替换技能变量(def.content, def.resourceBase)
      正文 = 替换参数占位(正文, rawArgs)
      正文 = await 插值命令(正文, opts.runtime?.exec)
      /**
       * **代码钩子**（`spec/skill-hooks.md`）：**只对内置来源**生效——第三方技能正文可能来自任意仓库，
       * 让它挂可执行代码等于「克隆一个仓库 = 允许它执行代码」。
       */
      let 告警段 = ''
      // 信任判定看**注册表盖章**（provider 实例），不看 `source` 字符串——后者是自报的，任何 provider
      // 都能写 'bundled'。代码钩子是可执行面，不能被一个字符串打开。
      if (def.trustedBundled === true) {
        const 钩子结果 = 应用技能钩子(def.name, { rawArgs, facts: opts.runtime?.facts ?? DEFAULT_SKILL_FACTS })
        if (钩子结果.failure !== undefined) {
          告警段 = `[钩子失败：${钩子结果.failure}——内置钩子故障，按正文继续，无需重试]\n`
        }
        else if (钩子结果.warning !== undefined) 告警段 = `${钩子结果.warning}\n`
        if (钩子结果.sections !== '') 正文 = `${正文}\n\n${钩子结果.sections}`
      }
      return { kind: 'success', output: `${告警段}[技能：${def.name}${别名}]\n${dirNote}${约束}${钩子}\n${正文}` }
    },
  }
}
