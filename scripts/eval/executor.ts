/**
 * 评测执行器：**在哪儿跑这一轮 agent**。
 *
 * 为什么要有这层（而上一版没有）：上一版真模式在进程内 `new AgentRunner().run(...)`，只装了
 * `createPolicy` + 用例点名的几个工具 —— 而用户摸到的 `daluo run` 装的是**全套产品工具面 16 个**
 * + 预算 + 验证者 + 子代理 + 计划模式。实测同一任务：进程内 56 秒 / 15.9 万 prompt token，
 * CLI 100.5 秒 / 21.5 万 —— **评测评的不是用户摸到的东西**，这个差距比任何窗口统计都大。
 *
 * 所以真模式改成 spawn `daluo run`：不 import cli 包（scripts 不依赖壳），本地与远端只差命令前缀。
 *
 * 接口只有**一个方法**，这是故意的：执行器的职责就是「让这个目录变成『跑完之后的状态』」，
 * 准备/传输/清理都是这一个动作的内部细节。两个实现（本地 / SSH）摆在下面。
 */
import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { copyFile, mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

import { userConfigDir } from '../../packages/core/src/session/user-config.ts'

/** 跑一轮的结果。非 0 退出码是**结果**不是异常（模型没做完、撞预算、配错凭证都是要报的事实）。 */
export interface 执行结果 {
  退出码: number
  /** stdout + stderr 原文（失败时的诊断全靠它）。 */
  输出: string
  /**
   * 执行器**自己**起不来（二进制不存在、ssh 连不上）—— 与「子进程跑完退非 0」是两回事。
   * 后者是产品的判定结果（可能只是它自评没完成），前者是这条评测根本没跑成。
   */
  启动失败?: string
}

export interface 执行选项 {
  /**
   * 主会话轮数上限，映射到产品自己的 `DALUO_SESSION_MAX_TURNS`。
   *
   * 为什么用产品的闸而不是在外面包 fetch（上一版的做法）：真模式跑起来之后 harness 碰不到
   * 子进程的 fetch，而**产品本来就有轮数预算**（spec/budget.md）—— 用它的闸，量到的才是用户
   * 真会遇到的那条上界；从外面包一层反而造出「评测里有个、产品里没有」的第二套。
   */
  最多轮数?: number
  /**
   * 本轮**额外**的环境变量，叠在 `process.env` 之上（同名覆盖）。
   *
   * 为什么需要（`G4-56` 消融实验）：要比「自动召回开 / 关」的差，就得让**同一个任务**跑两遍、
   * 只差一个开关。而 `DALUO_AUTO_RECALL` 这类旋钮只有**环境面**（MCP 与 serve 根本没有 argv），
   * 所以实验条件只能从 env 进。放在执行器这一层而不是让用例写 shell 前缀：用例是数据，
   * 不该带宿主 shell 语法；而且 SSH 执行器要把同样的差别搬到远端，那种前缀写在数据里就搬不过去。
   *
   * 只对 `DALUO_*` 这类产品旋钮有意义 —— 凭证不该走这里（SSH 有专门的 `环境文件` 通道，
   * 且那条是 chmod 600 且跑完删掉；从这里过会进命令行，`ps` 可见）。
   */
  额外env?: Readonly<Record<string, string>>
  /**
   * 续跑**同一个会话**（`daluo run … --resume <会话文件>`）；不传就是开新会话。
   *
   * 只给 `用例.后续提示` 用（多轮真任务）。传**会话文件名**而不是绝对路径：SSH 那侧 cwd 在远端，
   * 绝对路径在那边指不到（`--resume` 会 fail loud，但那已经是「评测没跑成」而不是产品事实）。
   */
  续会话?: string
}

/**
 * 用户配置隔离：执行器交出「这一轮该用的配置目录」以及跑完怎么收。
 *
 * 为什么由执行器出，而不是 harness 统一设 `XDG_CONFIG_HOME`（第一版就是那么写的，然后被自己的
 * 代码打回来）：`额外env` 在 SSH 执行器里是**拼进远端命令行**的，harness 在本机 `mkdtemp` 出来的
 * `/var/folders/…` 到远端指向一个不存在的目录 ⇒ 远端读不到凭证、整批真跑全崩。只有执行器知道
 * 「我这一侧的文件系统长什么样」，所以隔离也得由它出。
 */
export interface 配置隔离 {
  /** 叠在每轮 env 最上面的变量（本地执行器给的是 `XDG_CONFIG_HOME`）。 */
  readonly env: Readonly<Record<string, string>>
  /** 跑完（无论成败）调用：里面是凭证副本，不许留。 */
  清: () => Promise<void>
}

export interface 执行器 {
  /** 报告里显示的来源（让人知道这次跑在哪台机器上）。 */
  readonly 名称: string
  /**
   * 让这一轮**别碰用户真实配置**；不实现 = 这个执行器不需要（或已另有清理）。
   *
   * 两笔账（2026-11-11 实测）：①全局记忆在 `<配置目录>/memory.jsonl`，一进评测就混进注入面，而
   * `不带记忆库` 只删项目那份 ⇒ 关组仍能用 `recall` 取回来（又一处「关组作弊」）；②`daluo run
   * --trust` 往 `config.json` 追加 `trustedDirs`，只增不减 —— 本机实测攒到 227 条，全是跑完就删的
   * 临时目录（SSH 那侧早有清理逻辑，本地一直是漏的）。
   */
  隔离用户配置?(): Promise<配置隔离>
  /**
   * 在工作目录里跑一轮。**返回时工作目录必须已经是「跑完之后的状态」**——
   * 远端实现要把产物拉回来（断言一律在本地评，判据不上远端）。
   */
  跑(工作目录: string, 提示: string, opts?: 执行选项): Promise<执行结果>
}

/** `daluo run` 的固定参数：非交互、跳过确认、机器可读档。 */
function 运行参数(提示: string, 续会话?: string): string[] {
  // `--output-format json` 让 stdout 是结构化结果（tools 统计 / usage 都在里面），
  // stderr 仍是人读进度 —— 失败时两边都要收，所以下面合并。
  return [
    'run', 提示, '--trust', '--output-format', 'json',
    // 多轮用例（`用例.后续提示`）：续**同一个会话文件**。传 basename 而不是绝对路径 ——
    // SSH 执行器的 cwd 在远端（`远端目录`），绝对路径在那边指不到，正好落进「--resume 文件不存在」。
    ...(续会话 !== undefined ? ['--resume', 续会话] : []),
  ]
}

/**
 * 额外 env 的键名守卫：只认 `KEY` 那种标识符形态。
 *
 * 为什么**本地模式也判**：只有 SSH 会把 env 拼进命令行（坏键名直接把命令拼坏），本地是给
 * `spawn` 传对象、坏键最多是无效变量。但同一份实验条件在两种模式下必须给出**同一个答案**——
 * 本地放过、远端报错，等于「同一个实验在不同机器上不是同一件事」。
 */
function 校验额外env(额外: Readonly<Record<string, string>> | undefined): string | undefined {
  for (const k of Object.keys(额外 ?? {})) {
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(k)) {
      return `额外env 的键名不合法：${JSON.stringify(k)}（要形如 DALUO_XXX）`
    }
  }
  return undefined
}

function 带预算的env(基: NodeJS.ProcessEnv, opts?: 执行选项): NodeJS.ProcessEnv {
  // 额外 env 先叠、预算后叠：两者撞名时**轮数闸赢** —— 那是防跑飞的硬上界，不该被实验条件盖掉。
  const 叠: NodeJS.ProcessEnv = { ...基, ...opts?.额外env }
  if (opts?.最多轮数 === undefined) return 叠
  return { ...叠, DALUO_SESSION_MAX_TURNS: String(opts.最多轮数) }
}

/** 跑一个子进程，合并 stdout/stderr，返回退出码（**不抛**：退出码是结果）。 */
function 跑进程(文件: string, 参数s: readonly string[], opts: { cwd?: string; env?: NodeJS.ProcessEnv } = {}): Promise<执行结果> {
  return new Promise((完成) => {
    const 子 = spawn(文件, [...参数s], {
      ...(opts.cwd !== undefined ? { cwd: opts.cwd } : {}),
      env: opts.env ?? process.env,
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let 输出 = ''
    子.stdout.on('data', (d: Buffer) => { 输出 += d.toString() })
    子.stderr.on('data', (d: Buffer) => { 输出 += d.toString() })
    子.on('error', (e) => 完成({ 退出码: 127, 输出: `${输出}\n[执行器] 起不来：${e.message}`, 启动失败: `${文件}：${e.message}` }))
    子.on('close', (码) => 完成({ 退出码: 码 ?? 128, 输出 }))
  })
}

/**
 * 本地命令行执行器：直接 spawn `daluo run`。
 *
 * `命令` 缺省用**已构建的** `packages/cli/dist/run.js`（= 用户真会跑到的那个产物），
 * 不是 `src/run.ts` —— 评测不该评一份开发态的东西。
 */
export function 本地执行器(opts: { 命令?: readonly string[] } = {}): 执行器 {
  const 仓根 = resolve(import.meta.dirname, '..', '..')
  const 命令 = opts.命令 ?? [process.execPath, join(仓根, 'packages', 'cli', 'dist', 'run.js')]
  const 头 = 命令[0]
  // 空命令会让 spawn 抛在**每条用例**里（错误信息还是底层的），所以装载期就判掉。
  if (头 === undefined || 头 === '') throw new Error('eval: 本地执行器的命令不能为空')
  return {
    名称: `本地命令行（${命令.join(' ')}）`,
    /**
     * 把产品的配置目录指到临时副本：**只拷 `config.json`**（凭证与供应商），**不拷 `memory.jsonl`**。
     *
     * `XDG_CONFIG_HOME` 是产品文档化的那个旋钮（`userConfigDir()` = `join(XDG_CONFIG_HOME ?? ~/.config, 'daluo')`），
     * 所以这里指的是它的**父目录**，产品自己往后拼一层 `daluo`。
     */
    async 隔离用户配置() {
      const 根 = await mkdtemp(join(tmpdir(), 'daluo-eval-cfg-'))
      const 配置目录 = join(根, 'daluo')
      await mkdir(配置目录, { recursive: true })
      /**
       * **完整合成 HOME**（`P1-m`，spec/engineering-skeleton.md 演进）：不只 `XDG_CONFIG_HOME`——
       * `daluo run` 还会写 HOME 下的其它面（TMP、local/state 等），把 `HOME` 一起挪走才叫「用户配置
       * 隔离」。凭证：真实 `config.json` **只读复制**进来（评测要能复用用户已配的 provider），
       * 写回永远发生在合成目录里、跑完删掉。
       */
      const 家 = join(根, 'home')
      const 配置 = join(家, '.config')
      await mkdir(join(配置, 'daluo'), { recursive: true })
      const 真配置 = join(userConfigDir(), 'config.json')
      // 本机没有配置也照跑：那种情况本来就起不来（真跑会报凭证错误），不该在这里假装成功。
      if (existsSync(真配置)) await copyFile(真配置, join(配置, 'daluo', 'config.json'))
      return {
        env: {
          HOME: 家,
          USERPROFILE: 家,
          XDG_CONFIG_HOME: 配置,
          XDG_DATA_HOME: join(家, '.local', 'share'),
          XDG_CACHE_HOME: join(家, '.cache'),
          XDG_STATE_HOME: join(家, '.local', 'state'),
          TMPDIR: join(根, 'tmp'),
        },
        清: async () => { await rm(根, { recursive: true, force: true }) },
      }
    },
    async 跑(工作目录, 提示, o) {
      const 坏键 = 校验额外env(o?.额外env)
      if (坏键 !== undefined) return { 退出码: 2, 输出: 坏键, 启动失败: 坏键 }
      return 跑进程(头, [...命令.slice(1), ...运行参数(提示, o?.续会话)], {
        cwd: 工作目录,
        env: 带预算的env(process.env, o),
      })
    },
  }
}

/**
 * SSH 执行器：本地铺盘 → rsync 上去 → 远端跑 → 拉回来。
 *
 * **判据不上远端**：`eval/suites/*.json`（含断言）永远留在本地，远端只有工作目录的副本。
 * 所以模型在远端 `find /` 翻不到判据 —— 这是同机方案做不到的（同机它能改 harness 自己）。
 *
 * `环境文件`：远端要 LLM 凭证，而 `~/.config/daluo/config.json` 在本地。调用方给一个
 * `KEY=VALUE` 文件的**本地路径**，本执行器 scp 上去、跑完删掉（不写进远端 shell 历史）。
 */
export function SSH执行器(opts: {
  主机: string
  二进制: string
  环境文件: string
  /** 远端工作根（每条用例在其下建独立子目录）。 */
  远端根?: string
}): 执行器 {
  const 远端根 = opts.远端根 ?? '~/daluo-eval'
  return {
    名称: `SSH（${opts.主机}）`,
    async 跑(工作目录, 提示, o) {
      const 坏键 = 校验额外env(o?.额外env)
      if (坏键 !== undefined) return { 退出码: 2, 输出: 坏键, 启动失败: 坏键 }
      // 远端目录名用本地目录的 basename（含时间戳，天然不重名）。
      const 远端目录 = `${远端根}/${工作目录.replace(/[\\/]+$/, '').split(/[\\/]/).pop() as string}`
      const 远端env = `${远端目录}/.eval-env`
      const 前置 = await 跑进程('ssh', [opts.主机, `mkdir -p ${远端目录}`])
      if (前置.退出码 !== 0) {
        return { 退出码: 前置.退出码, 输出: `ssh 建目录失败：${前置.输出}`, 启动失败: `ssh ${opts.主机} 连不上：${前置.输出.trim()}` }
      }
      /**
       * `daluo run --trust` 会往远端 `~/.config/daluo/config.json` 写 `trustedDirs`（指向本轮的
       * 临时目录）。跑完那份配置就指向一个已删的路径 —— 每跑一条用例攒一条，脏。
       *
       * 但**不能无脑删**：远端可能本来就有一份用户的配置。所以跑前记一次「本来有没有」，
       * 跑完只在**本来没有**时把它还原成没有（删掉我们造的那一个文件 + 空目录）。
       */
      const 本有配置 = (await 跑进程('ssh', [opts.主机, 'test -f ~/.config/daluo/config.json && echo yes || echo no']))
        .输出.includes('yes')
      // 清理远端：凭证 + 工作副本 + 本轮造的配置 + 空的工作根。
      // **每条失败路径都要调它**，否则凭证会留在远端。
      const 清远端 = async (): Promise<void> => {
        const 步 = [
          ...(本有配置 ? [] : ['rm -f ~/.config/daluo/config.json', 'rmdir ~/.config/daluo 2>/dev/null || true']),
          `rm -rf ${远端目录}`,
          `rmdir ${远端根} 2>/dev/null || true`,
          'true',
        ]
        await 跑进程('ssh', [opts.主机, 步.join('; ')])
      }

      // 工作目录内容上去（--delete：本地是权威，免得上一轮的残留污染本轮）。
      const 上去 = await 跑进程('rsync', ['-az', '--delete', `${工作目录}/`, `${opts.主机}:${远端目录}/`])
      if (上去.退出码 !== 0) {
        await 清远端()
        return { 退出码: 上去.退出码, 输出: `工作目录上去失败：${上去.输出}`, 启动失败: `rsync 上去失败：${上去.输出.trim()}` }
      }
      // 凭证：单独传，chmod 600，不进命令行。
      const 传凭证 = await 跑进程('scp', ['-q', opts.环境文件, `${opts.主机}:${远端env}`])
      if (传凭证.退出码 !== 0) {
        await 清远端()
        return { 退出码: 传凭证.退出码, 输出: `凭证传上去失败：${传凭证.输出}`, 启动失败: `scp 凭证失败：${传凭证.输出.trim()}` }
      }
      await 跑进程('ssh', [opts.主机, `chmod 600 ${远端env}`])

      /**
       * **把产品的 TMPDIR 挪进远端目录**（`远端目录/.eval-tmp`）。
       *
       * 为什么必须这么做：`daluo run` 有多个东西写 `os.tmpdir()`，其中**验证者子会话是独立会话**——
       * `runner.ts` 的 `runVerifier` 给每个 verifier 建独立 sessionId + 独立日志
       * （`SUBAGENTS_DIR/<verify-uuid>.jsonl`，`SUBAGENTS_DIR = join(tmpdir(), 'daluo-subagents')`），
       * 子代理/后台代理/`daluo-diff-*.index` 同理。这些都在**工作目录之外**：
       * `清远端` 删不到（从没进过 `远端目录`），rsync 也拉不回来。
       * 实测代价：一次 `--real` 在远端 `/tmp/daluo-subagents/` 留下 4 份含模型输出的日志，
       * 而且**上一版压根没发现**——清理复查只查了 `~/daluo-eval/*` 与 `~/.config/daluo`。
       *
       * 改法不是「跑完再去 /tmp 找增量删」（那要靠差集猜、还可能误删别人的文件），
       * 而是让产品**一开始就写在我们自己的目录里** —— 清理回到「删一个目录」这个单一动作。
       */
      const 远端tmp = `${远端目录}/.eval-tmp`
      // 目录得先存在：`TMPDIR` 指向不存在的目录时 node 会静默回退到 /tmp，隔离就白设了。
      const 建tmp = await 跑进程('ssh', [opts.主机, `mkdir -p ${远端tmp}`])
      if (建tmp.退出码 !== 0) {
        await 清远端()
        return { 退出码: 建tmp.退出码, 输出: `建远端临时区失败：${建tmp.输出}`, 启动失败: `ssh ${opts.主机} 建临时区失败：${建tmp.输出.trim()}` }
      }

      const 预算env = o?.最多轮数 !== undefined ? `DALUO_SESSION_MAX_TURNS=${o.最多轮数} ` : ''
      const 引 = (s: string): string => `"${s.replace(/(["\\$`])/g, '\\$1')}"`
      /**
       * 额外 env 拼在**产品命令之前、凭证之后**（与本地执行器叠 `process.env` 的位置一致）——
       * 这样「本地怎么叠，远端就怎么叠」，两边只差一个 ssh 前缀。
       * 值走 `引`（与提示同一个转义）：实验条件里可能有必须引起来的东西，命令拼坏会变成
       * 一个**静默不生效**的开关，那比报错贵得多。
       */
      const 额外 = Object.entries(o?.额外env ?? {}).map(([k, v]) => `${k}=${引(v)} `).join('')
      const 远端命令 = `set -a; . ${远端env}; set +a; cd ${远端目录} && ${预算env}${额外}TMPDIR=${远端tmp} ${opts.二进制} ${运行参数(提示, o?.续会话).map(引).join(' ')}`
      const 跑 = await 跑进程('ssh', [opts.主机, 远端命令])
      // **无论成败**都要把产物拉回来：失败现场（模型改了一半的树、日志）正是要评的东西。
      // 两个 exclude 都是**不该出现在产物面**的东西：
      //   `.eval-env` 是明文凭证（拉回来就落进本地磁盘，`DALUO_EVAL_KEEP=1` 时更会留下来）；
      //   `.eval-tmp` 是本轮临时区（子会话日志等），留着只会污染工作目录，且它随 `清远端` 一起消亡。
      const 拉回 = await 跑进程('rsync', [
        '-az', '--exclude=.eval-env', '--exclude=.eval-tmp',
        `${opts.主机}:${远端目录}/`, `${工作目录}/`,
      ])
      await 清远端()
      if (拉回.退出码 !== 0) {
        // 拉不回来 ⇒ 本地目录是**中途状态**，此时评断言等于拿半截数据当证据（假绿/假红都可能）。
        // 必须判「这条评测没跑成」，不能只把退出码往下传。
        return {
          退出码: 跑.退出码,
          输出: `${跑.输出}\n[执行器] 产物拉回失败：${拉回.输出}`,
          启动失败: `rsync 拉回失败（本地目录是中途状态，断言不可信）：${拉回.输出.trim()}`,
        }
      }
      return { 退出码: 跑.退出码, 输出: 跑.输出 }
    },
  }
}
