/** bash 工具（spec/tools.md + sandbox.md）：execFile(shell, ['-c', cmd])，非 shell 字符串拼接。
 *  sandbox 可选：给定 workspace 且平台支持 → seatbelt/bwrap 黑名单（禁写破坏面+禁网）。失败 → error result。
 *  输出不做工具层截断——结果预算收敛到 dispatch 统一管线（spec/result-budget.md）：超限落盘+stub。 */
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { unlink } from 'node:fs/promises'
import { 前台执行 } from '../process-group.ts'
import { 记录子进程 } from '../orphan-reaper.ts'
import type { Tool } from '../tool.ts'
import { 沙箱内npm环境 } from '../env-scrub.ts'
import { 沙箱出网开 } from './sandbox-network.ts'
import { sandboxLaunch, sandboxRefusal, 看着像沙箱拒绝 } from './sandbox.ts'
import { defaultShell } from './shell.ts'
import { backgroundRegistry } from '../background.ts'
import { interpretNonZeroExit } from '../command-semantics.ts'
import { scrubbedParentEnv } from '../env-scrub.ts'
import { detectFalseGreen } from '../false-green.ts'
import { backupBeforeBash } from '../../workspace/bash-backup.ts'
import { BASH, ESCALATE, TASK_LIST, TASK_STOP } from './names.ts'
import { ensureShellSnapshot, shellSnapshotDisabled, snapshotDirOf, snapshotPrelude, snapshotShellArgs, SNAPSHOT_TIMEOUT_MS } from './shell-snapshot.ts'
import type { 命令通道 } from '../command-stream.ts'


/** 默认超时 120s（对齐上游 Bash 默认 2min；更长的长任务显式给 timeoutMs，上限 600s）。 */
export const BASH_DEFAULT_TIMEOUT_MS = 120_000
/** bash 超时上限（对齐上游 max 10min）。 */
export const BASH_MAX_TIMEOUT_MS = 600_000

/** execFile 收包上限（防 execFile 先于预算层把超长 stdout 截成 error——失真点移交 dispatch 预算）。
 *  真超长（>64MB）属极端；预算层在其内落盘+stub。 */
const MAX_BUFFER_BYTES = 64 * 1024 * 1024

/**
 * 准备会话级 shell 快照（`S-01`）。返回 `path` 或 `skipped`；**失败不抛**（命令照跑，只是没有别名）。
 *
 * 「一次出声」的记账放在模块级集合里：`rc` 坏掉时不该每条命令都在 stderr 重复一句。
 */
/**
 * 每个 workspace **只出声一次**「本会话没有 shell 快照」。
 *
 * **非会话真相，进程内可丢弃**（`CLAUDE.md` 原则 1 的豁免）：它只防「rc 坏了时每条命令都重复一句」，
 * 进程死即灭、不进日志、不参与 fold。已登记在 `IN_PROCESS_STATE`（`tools/bash.ts` 的 `已告知快照问题`）。
 */
const 已告知快照问题 = new Set<string>()
async function 准备快照(cwd: string | undefined): Promise<{ path?: string; skipped?: string }> {
  if (cwd === undefined) return {}
  // Windows 不是「静默跳过」：别名不可用这件事也要说一次（与其它 skipped 同口径）
  if (process.platform === 'win32') return 出声一次(cwd, 'Windows 上是 PowerShell/无 bash 快照，别名与 rc 函数不可用')
  const 关 = shellSnapshotDisabled(process.env)
  const 结果 = await ensureShellSnapshot({
    cwd,
    enabled: !关,
    run: async (script) => {
      // 与普通命令**同一条执行纪律**（`process-group.ts`）：超时连整组收掉，而不是留一个 rc 子进程成孤儿
      /**
       * **`-i`（交互）**：Ubuntu 等默认 `.bashrc` 顶部有「非交互就 return」的守卫
       * （`case $- in *i*) ;; *) return;; esac`）——用 `-c` 生成会得到一份**空快照**，别名全不生效
       * （第二轮审查 P1）。`-i` 让守卫放行；stderr 里的 job-control 噪音我们不收。
       */
      const { stdout, stderr } = await 前台执行(defaultShell(), snapshotShellArgs(script), {
        timeoutMs: SNAPSHOT_TIMEOUT_MS,
        maxBuffer: 4 * 1024 * 1024,
        env: scrubbedParentEnv(),
      })
      // rc 往 stderr 说的话不进快照（也不该污染模型上下文）
      void stderr
      return { stdout }
    },
  })
  if (结果.skipped !== undefined) return 出声一次(cwd, 结果.skipped)
  return { path: 结果.path }
}

/** 每个 workspace **只说一次**「没有快照」（rc 坏了时不该每条命令都重复一句）。 */
function 出声一次(cwd: string, 原因: string): { skipped: string } {
  if (!已告知快照问题.has(cwd)) {
    已告知快照问题.add(cwd)
    process.stderr.write(`[shell-snapshot] 本会话没有 shell 快照：${原因}（别名/函数不会生效；命令照常执行）\n`)
  }
  return { skipped: 原因 }
}

/** 沙箱选项（装配方注入，非 LLM 填——不在 parameters schema 里暴露给 LLM）。 */
interface BashSandboxInput {
  sandbox?: {
    workspace?: string
    /** 只读档（spec/sandbox.md 演进节）：plan 模式用——写全拒、读不限。 */
    readOnly?: boolean
    /** 额外**只读**可及根（R16，spec/skills-portability.md）：技能目录——只读绑进沙箱，脚本跑得到、写不了。 */
    readOnlyRoots?: readonly string[]
  }
}

/** 命令输出的行数（空串 = 0）；`data.lines` 用它，不用拼了注记的展示正文。 */
export function 输出行数(输出: string): number {
  if (输出 === '') return 0
  // 结尾换行不算多一行（`printf 'a\n'` 是 1 行）
  return 输出.endsWith('\n') ? 输出.split('\n').length - 1 : 输出.split('\n').length
}

export const bashTool: Tool = {
  /** 需要会话归属（后台任务的完成通知要只发给本会话——`N-01`）。 */
  provenanceScoped: true,
  name: BASH,
  readOnly: false,
  shell: true,
  // 人话标题：命令首行（脱敏交给呈现层，这里只说「要跑什么」）
  present: (input) => ({ title: `运行命令：${String(input.command ?? '').split('\n')[0]!.slice(0, 80)}`, kind: 'shell' }),
  description:
    '在本地 shell 执行命令，返回 stdout/stderr/exit code。命令真实执行。cwd 指定执行目录（默认进程 cwd）。'
    // **点名的程序必须在语义表内**（判据：`bash-exit-semantics.test.ts` 的「描述一致性」那条）——
    // 描述是模型可见面，说假话与漏判同样有害（曾经这里写着 find，而 find 的 1 是歧义码、已被移出表）。
    + '非零退出码不都是失败：grep/egrep/fgrep/rg/`git grep` 的 1 = 无匹配、diff（含 `git diff`）的 1 = 有差异、'
    + 'test/`[`/`[[` 的 1 = 条件为假——这类结果里会带一行 `[exit N：…]` 标签，照它判断，别当故障重试。'
    + '（`&&` 链上末段被短路时不算否定：那时非零码可能来自前一条命令。）',
  parameters: {
    type: 'object',
    properties: {
      command: { type: 'string', description: '要执行的 shell 命令' },
      timeoutMs: { type: 'number', description: `超时毫秒（默认 ${BASH_DEFAULT_TIMEOUT_MS / 1000}s，上限 ${BASH_MAX_TIMEOUT_MS / 1000}s）`, minimum: 100, maximum: BASH_MAX_TIMEOUT_MS },
      cwd: { type: 'string', description: '执行目录（默认进程 cwd；policy 可注入工作目录）' },
      run_in_background: { type: 'boolean', description: `后台运行（不阻塞，立即返回 taskId；用 ${TASK_LIST} task=bash:<taskId> 查输出、${TASK_STOP} 停止）` },
      verify: {
        type: 'boolean',
        description: '把这次运行标记为**对本次改动的验证**（命令必须真跑并通过）。'
          + '项目有测试框架时无需标记（`npm test` / `pytest` / `node --test` 之类会被自动识别）；'
          + '没有测试框架（数据转换、一次性产物、脚本类任务）时用它能被完成门认可——'
          + '标了却失败、跑在后台、或自称「零用例」，都不算验证。',
      },
    },
    required: ['command'],
  },
  async run(input, signal) {
    // command 由 dispatch 层 schema 校验保证（tools.md 校验收敛，run 不重复 typeof）
    const command = input.command as string
    const timeoutMs =
      typeof input.timeoutMs === 'number' && input.timeoutMs > 0 ? Math.min(input.timeoutMs, BASH_MAX_TIMEOUT_MS) : BASH_DEFAULT_TIMEOUT_MS
    const cwd = typeof input.cwd === 'string' && input.cwd ? input.cwd : undefined
    const sandboxWs = (input as unknown as BashSandboxInput).sandbox?.workspace
    const sandboxReadOnly = (input as unknown as BashSandboxInput).sandbox?.readOnly === true
    // R16：技能目录在沙箱里必须**挂得进来**（bwrap 只绑工作区 ⇒ 外面的一切在命名空间里不存在），
    // 且只能是只读挂载——见 sandbox.ts 的 ro-bind / deny 那两处
    const sandboxRoots = (input as unknown as BashSandboxInput).sandbox?.readOnlyRoots
    const useSandbox = typeof sandboxWs === 'string' && sandboxWs.length > 0
    /**
     * **出网默认放行**（2026-11-27 用户拍板翻默认）：未设置/`1`/`true` ⇒ 连得出去；
     * `DALUO_SANDBOX_NETWORK=0`/`false`/`off` ⇒ 显式关闭。文件边界不因此放松。
     */
    const 允许出网 = useSandbox && 沙箱出网开(process.env)
    /**
     * **`readOnly` 单独给出必须 fail loud**（`U-10` 第三轮审查 P2）：第一版 `useSandbox` 只要求
     * `workspace` 非空 ⇒ 只给 `{readOnly:true}`（没给 workspace）时沙箱**根本不装**，
     * 命令照写不误（实测 `echo X > f` → `CREATED`）—— 这是 **fail-open**：
     * 调用方以为自己在只读档里，实际是全权。`readOnly` 是**约束**，约束没生效必须说，不能静默降级。
     */
    if (sandboxReadOnly && !useSandbox) {
      return {
        kind: 'error',
        message:
          'sandbox.readOnly=true 但没有给 sandbox.workspace ⇒ 沙箱无从安装（只读约束会**静默失效**）。'
          + '请同时给 workspace（它是写白名单/边界根），或去掉 readOnly 明确按全权跑。',
      }
    }
    const 通道 = (input as unknown as { 命令通道?: 命令通道 }).命令通道
    /**
     * 会话归属（`N-01`）：后台任务是**进程内共享**的，完成通知必须只发给它该去的会话——
     * 否则 A 会话的命令文本会漏进 B 会话的上下文。`provenanceScoped: true` 让 dispatch 把 `{sessionId, seq}` 注进来。
     */
    const 会话 = (input as unknown as { provenance?: { sessionId?: string } }).provenance?.sessionId

    /** 只读根：装配方给的（技能目录等）+ 稍后追加的快照目录（bwrap 不挂 `$HOME`，不绑就是 Linux 静默失效）。 */
    const 只读根s = [...(sandboxRoots ?? [])]

    // 后台运行（spec/bash-background.md）：spawn 非阻塞，立即返回 taskId——进程内运行态 registry 豁免进日志。
    if (input.run_in_background === true) {
      // **后台也要 source 快照**（第二轮审查 P1-4：前后台行为不该漂）；生成放在起进程之前
      const 后台快照 = await 准备快照(cwd)
      const 后台命令 = 后台快照.path === undefined ? command : snapshotPrelude(后台快照.path) + command
      /**
       * **后台的沙箱装配也要 try**（`U-10` 第三轮审查 P2）：`sandboxLaunch` 会因工作区路径含
       * 引号/控制字符之类**直接 throw**，而前台那条在 `try` 里 ⇒ 返回 error result。
       * 后台这条原来在 try 外 ⇒ 整个工具调用**抛异常**（上层看到的是崩溃而不是一条可读错误）。
       */
      let launch: Awaited<ReturnType<typeof sandboxLaunch>> | undefined
      try {
        launch = useSandbox ? await sandboxLaunch(sandboxWs!, { readOnly: sandboxReadOnly, ...(sandboxRoots ? { readOnlyRoots: sandboxRoots } : {}), allowNetwork: 允许出网 }) : undefined
      } catch (error) {
        return { kind: 'error', message: `沙箱装配失败（这条命令**没有执行**）：${error instanceof Error ? error.message : String(error)}` }
      }
      // fail-closed 门（spec/sandbox.md 演进节）：REQUIRE 开着而本次没有沙箱 ⇒ 拒（含「档位没要」那种）
      const refuse = sandboxRefusal(launch ?? { kind: 'none' })
      if (refuse !== undefined) return { kind: 'error', message: refuse }
      // 破坏性命令的执行前数据库快照（`P1-k`）：后台同样要有——回执里点名备份路径
      const 备份说明 = (await backupBeforeBash({ command, cwd: cwd ?? process.cwd() })).map((l) => `\n${l}`).join('')
      const { taskId } = backgroundRegistry().spawn(后台命令, {
        // 记账/通知里显示**用户那条命令**（`后台命令` 前面带着 shell 快照 prelude，不是用户写的）
        displayCommand: command,
        ...(cwd ? { cwd } : {}),
        ...(会话 !== undefined ? { sessionId: 会话 } : {}),
        ...(launch ? { launch: { command: launch.command, args: launch.args, profilePath: launch.profilePath } } : {}),
      })
      return { kind: 'success', output: `已启动后台任务 ${taskId}：${command}（${TASK_LIST} task=bash:${taskId} 查输出 / ${TASK_STOP} ${taskId} 停止）${备份说明}` }
    }

    let profilePath: string | undefined
    /**
     * 收场那一帧要说的**结局**（`G2-44`）：三条出口（正常退出 / 超时 / 被杀）各自把自己的
     * 事实写在这里，`finally` 只负责把帧发出去 —— 一处发帧，不散在四个 return 上。
     */
    let 结局: { 退出码?: number; 停止?: '用户' | '超时' | '中断' | 'maxBuffer'; 备注?: string } = {}
    // 沙箱档位（成功/否定/失败三支的收尾都要用——见 sandboxNotes；放在 try 外，catch 也读得到）
    let launch: Awaited<ReturnType<typeof sandboxLaunch>> | undefined
    /** 执行前快照的说明行（`P1-k`；catch 支也要拼进结果——命令失败时更需要知道有没有备份）。 */
    let 备份说明 = ''
    try {
      // 按平台选沙箱（sandbox.ts C4）：darwin→seatbelt / linux→bwrap；无可用 OS 沙箱 → 原样 bash
      // 破坏性操作执行前的数据库快照（`P1-k`）：只对命令里真出现的 db 文件；失败**出声**不阻断
      备份说明 = (await backupBeforeBash({ command, cwd: cwd ?? process.cwd() })).map((l) => `\n${l}`).join('')
      /**
       * **会话级 shell 快照**（`S-01`）：把 rc 里的 alias/函数/选项 dump 成一次脚本，之后每条命令 source 它。
       * 只在「有 cwd + 非 win32 + 没被关掉」时尝试；失败**不阻断命令**，但一次性出声（见下面的 `快照说明`）。
       */
      const 快照说明 = await 准备快照(cwd)
      // **先生成快照、再起沙箱**：快照目录要作为只读根绑进去，而它可能还不存在（首次运行）
      只读根s.push(snapshotDirOf())
      launch = useSandbox ? await sandboxLaunch(sandboxWs!, { readOnly: sandboxReadOnly, readOnlyRoots: 只读根s, allowNetwork: 允许出网 }) : { command: defaultShell(), args: [], kind: 'none' as const }
      profilePath = launch.profilePath
      // fail-closed 门（spec/sandbox.md 演进节）：REQUIRE 开着而本次没有沙箱 ⇒ 拒，并给出口
      const refuse = sandboxRefusal(launch)
      if (refuse !== undefined) return { kind: 'error', message: refuse }

      const 带快照 = 快照说明.path === undefined ? command : snapshotPrelude(快照说明.path) + command
      const execArgs = [...launch.args, '-c', 带快照]
      // **前台执行走进程组纪律**（`G2-46`，spec/bash-background.md 演进节）：超时/中断时把**整组**收掉，
      // 而不是只杀这层 shell —— 否则命令自己起的孙子（`npm test` 的 worker、`cmd &`）会留成 PPID=1 的孤儿，
      // 占着 CPU/端口/锁而没有任何一层知道（实测见 `process-group.ts` 文件头）。
      // **子进程环境脱敏**（spec/sandbox.md 演进「子进程环境」，S-07）：不传 env 就会继承完整父环境
      // （包括 `DALUO_LLM_API_KEY`），而这条命令可能是模型写的、也可能读的是不可信仓库里的脚本。
      // 显式放行用 `DALUO_BASH_ENV_PASSTHROUGH=A,B`（见 env-scrub.ts）。
      // **超时转后台**（`G2-18`，spec/bash-background.md 演进节）：到点了**先别杀** —— 把 child 交给
      // 后台 registry 接着收输出与状态。于是「跑得比 timeout 长」不再等于丢掉这次运行：模型拿到
      // taskId，之后用 `task_list task=bash:<id>` 查输出、`task_stop` 停。
      // 交不出去（没有 cwd ⇒ 后台任务没有归属）才按 `G2-46` 收树。
      const 交接超时 = cwd === undefined
        ? undefined
        : (child: import('node:child_process').ChildProcess, 累计输出: string): string | undefined => {
          const { taskId } = backgroundRegistry().adopt({
            command, // 前台命令本来就是用户的原文（prelude 只加在后台那条路上）
            child,
            ...(会话 !== undefined ? { sessionId: 会话 } : {}),
            累计: 累计输出,
            cwd,
            ...(launch !== undefined ? { launch: { command: launch.command, args: launch.args, ...(launch.profilePath !== undefined ? { profilePath: launch.profilePath } : {}) } } : {}),
          })
          // 交接之后 profile 的清理归后台那侧（它在 close 时做）——这里把本地引用清掉，免得 finally 抢先删
          profilePath = undefined
          return taskId
        }
      通道?.帧({ kind: '命令起', command, ...(cwd ? { cwd } : {}) })
      const { stdout, stderr, 已转后台 } = await 前台执行(launch.command, execArgs, {
        timeoutMs,
        maxBuffer: MAX_BUFFER_BYTES,
        // 出网放开了就不能再骗 npm「你离线」（那会让 `npm install` 直接失败，与放开的本意相反）
        env: useSandbox && !允许出网 ? 沙箱内npm环境(scrubbedParentEnv()) : scrubbedParentEnv(),
        ...(cwd ? { cwd } : {}),
        ...(signal ? { signal } : {}), // 外部 abort（子代理 stop）→ 打断长命令（非继续跑完）
        // **前台也记账**（`G2-47`，spec/orphan-reaper.md）：daluo 自己在这条命令跑到一半被 SIGKILL 时，
        // 它留下的那棵树只有靠这本账才认得出；正常收尾的记录会在下次收尸时按「已消失」清掉。
        ...(交接超时 !== undefined ? { 交接超时 } : {}),
        // **边跑边推**（`G2-44`）：一块一推 —— 页面上的卡片不必等到退出才知道进展。
        ...(通道 ? { on块: (块: { 流: 'stdout' | 'stderr'; 文本: string }) => 通道.帧({ kind: '命令输出', ...块 }) } : {}),
        // `on起` 两个消费方：**孤儿账本**（要 cwd 才有归属）与**单独停这一条**的句柄
        // （`收` 就是超时那条路用的同一个函数 —— 两套收树逻辑迟早有一套漏掉孙子进程）。
        on起: (info: { pid: number; 收: () => void }) => {
          通道?.登记停(info.收)
          if (cwd === undefined) return
          void 记录子进程(cwd, {
            pid: info.pid,
            command: [launch!.command, ...execArgs].join(' '),
            cwd,
            startedAt: new Date().toISOString(),
          }, (行) => process.stderr.write(`${行}\n`))
        },
      })
      if (已转后台 !== undefined) {
        结局 = { 备注: `转后台 ${已转后台.taskId}（进程仍在跑）` }
        const 已有 = renderOutput(stdout, stderr)
        return {
          kind: 'success',
          output: [
            /**
             * **超时要说「超时」，秒数要真**（`U-10` 第三轮审查）：第一版写「已超过 0s」——
             * `Math.round(300/1000)` 把 100–499ms 的超时说成 0 秒（假读数）；而且只说「转后台」，
             * 模型会以为**命令成功了**。这里两件都修：点名 timeout，秒数按毫秒/秒自适应。
             */
            `⏱ **超时**（${timeoutMs < 1000 ? `${String(timeoutMs)}ms` : `${String(Math.round(timeoutMs / 1000))}s`} 到点还没结束）⇒ **已转后台**：${已转后台.taskId}`,
            `（这条命令**没有跑完**；进程仍在跑。用 ${TASK_LIST} task=bash:${已转后台.taskId} 查最新输出 / ${TASK_STOP} ${已转后台.taskId} 停止）`,
            ...(已有 ? [`[超时前已收到的输出]\n${已有}`] : []),
          ].join('\n') + 备份说明,
          /**
           * **结构化事实**（`U-10` 第四轮审查 P1）：`kind: 'success'` + 这段文案 会让完成门误判成
           * 「验证通过」（`isGenuinePass` 只看「不是失败 + 无否定码 + 无假绿」）。而超时转后台的
           * 命令**没跑完**，测试完全可能最后失败 ⇒ 必须让判定层看得见这件事。
           */
          handedOff: true,
        }
      }
      // **假绿检测**（G5-48 / P0-04）：退出码 0 不等于验过——`npx vitest run --passWithNoTests` 一条
      // 测试都没匹配到也退 0。证据要**在源头**取（此刻全文还在手上），另走 event 级 `falseGreen`，
      // 因为正文随后会过 dispatch 的结果预算（超限换 stub 会把「No test files found」冲掉）。
      const 正文 = renderOutput(stdout, stderr) || '(无输出)'
      const 假绿 = detectFalseGreen(正文)
      结局 = { 退出码: 0 }
      return {
        kind: 'success',
        output: 正文 + cwdNote() + sandboxNotes(正文) + 备份说明,
        ...(假绿 === undefined ? {} : { falseGreen: 假绿 }),
        /**
         * 结构化载荷（`X-01`，spec/tool-result-data.md）：工具卡的摘要该显示「退出码 0 · 42 行输出」，
         * 而不是把 stdout 的第一行铺上去（那常常是空行或噪音）。
         */
        data: {
          code: 0,
          // `lines` 数的是**命令输出**的行数（`renderOutput` 的原文），不是拼了 `sandboxNotes`/备份说明的
          // 展示正文——那些是工具加的注记，不是输出（第二轮审查 P1-2）。
          lines: 输出行数(renderOutput(stdout, stderr)),
        },
      }
    } catch (error) {
      const e = error as { stdout?: string; stderr?: string; code?: number | string; killed?: boolean }
      // 退出码不是布尔（spec/tools.md 演进「退出码不是布尔」，G2-20）：grep/rg/diff/test/[ 的 1
      // 是「答案是否定」而非故障。**killed 优先**——超时/被杀的命令即便退出码落在语义表里也不是「否定答案」。
      // `typeof command === 'string'` 守卫：直调 run 的路径（测试/嵌入方）可能没给 command，
      // 而 catch 支里再抛一次就等于「失败路径崩了」——工具错误必须是**结果**。
      if (e.killed !== true && typeof e.code === 'number' && typeof command === 'string') {
        const verdict = interpretNonZeroExit(command, e.code, e.stderr ?? '')
        if (verdict.class === 'negative') {
          const 正文 = renderOutput(e.stdout ?? '', e.stderr ?? '') || '(无输出)'
          const 假绿 = detectFalseGreen(正文)
          结局 = { 退出码: e.code }
          return {
            kind: 'success',
            // 正文保持「人话文本」形态（模型直接读得到），语义另走 event 级 `exitSemantics`——
            // 那份**不过结果预算**，超限换成 stub 也不丢（spec/session-event.md）。
            output: `${正文}\n[exit ${e.code}：${verdict.label}]` + cwdNote() + sandboxNotes(正文) + 备份说明,
            exitSemantics: { code: e.code, label: verdict.label },
            ...(假绿 === undefined ? {} : { falseGreen: 假绿 }),
            /**
             * **否定退出码也是 success，也要有 data**（第二轮审查 P1-1）：`grep -q` / `diff` / `test`
             * 这些最常见的「答案是『没有』」反而最需要卡片摘要（`exit 1 · 0 行输出`）。
             */
            data: { code: e.code, lines: 输出行数(renderOutput(e.stdout ?? '', e.stderr ?? '')) },
          }
        }
      }
      /**
       * **退出事实要分类说清**（`U-10`，2026-11-27 真机探针）：第一版只看 `e.code !== undefined` 就打
       * `exit code: …`，于是三种**完全不同**的情况被写成同一句话，而且都像是「命令跑了但失败了」：
       *
       * | 真实情况 | 第一版的文案 | 后果 |
       * |---|---|---|
       * | 命令**根本没起来**（cwd 不存在 / 不是目录 / ARG_MAX 溢出） | `exit code: ENOENT` | 模型去怀疑命令本身，不会想到是 cwd |
       * | 被信号杀死（OOM / 段错误 / `kill`） | `exit code: null` | 看不到信号名 —— 重试同一条命令只会再死一次 |
       * | 正常退出但退出码是 0 之外的数 | `exit code: N` | 这个才是对的 |
       *
       * 判据：`typeof code === 'number'` 才是退出码；字符串 code 是 spawn 的 errno；
       * `code === null` 表示「被信号终止」，那时**必须**报信号名（`process-group.ts` 已经把 `signal` 放进来了）。
       */
      const 起不来 = typeof e.code === 'string'
      const 被信号杀 = e.code === null || e.code === undefined
      const 退出事实 = 起不来
        ? `命令**没能启动**（${e.code}）——这不是命令本身的错：检查 cwd 是否存在/是目录、参数是否超长（ARG_MAX）`
        : typeof e.code === 'number'
          ? `exit code: ${e.code}`
          : ''
      const 信号事实 = 被信号杀 && typeof (e as { signal?: unknown }).signal === 'string'
        ? `被信号 ${String((e as { signal?: unknown }).signal)} 终止`
        : ''
      const detail = [
        e.stderr ? e.stderr.trim() : '',
        退出事实,
        信号事实,
        // **谁让它停的**（`G2-44`）：这三件事以前被折成同一句 `killed (timeout)`，
        // 而模型据此的判断完全不同 —— 「超时」该改小任务、「用户叫停」该问一句、
        // 「中断」是上层（子代理 stop）在收工。分不开的话它只会一直重试。
        e.killed ? (通道?.已停() === true ? '被单独叫停（不是超时：有人从界面停了这一条）' : signal?.aborted === true ? 'killed (中断)' : 'killed (timeout)') : '',
      ].filter(Boolean).join(' | ')
      结局 = e.killed
        ? (通道?.已停() === true ? { 停止: '用户' } : signal?.aborted === true ? { 停止: '中断' } : { 停止: '超时' })
        : e.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER'
          ? { 停止: 'maxBuffer', 备注: `输出超过上限 ${MAX_BUFFER_BYTES} 字节` }
          : { ...(typeof e.code === 'number' ? { 退出码: e.code } : {}) }
      return {
        kind: 'error',
        message: (detail || (error instanceof Error ? error.message : String(error))) + cwdNote() + sandboxNotes(detail || (error instanceof Error ? error.message : String(error))) + 备份说明,
      }
    } finally {
      if (profilePath) await unlink(profilePath).catch(() => {}) // 清理临时 profile
      通道?.帧({ kind: '命令止', ...结局 }) // 收场帧：一处发，四条出口都走它
    }

    /**
     * 结果正文：stdout 与 stderr 的拼装（失败/否定/成功三支共用，防三处各写一份）。
     *
     * **只剥尾部换行，不剥首尾空白**（`U-29`，四核心工具回归对抗抓到的 P1）：
     * 原来用 `stdout.trim()`，会把**前导空白也吃掉** —— 实测 `cat` 一份 `"  lead\nmid\n\n"` 给出
     * `"lead\nmid"`。模型据此抄 `old_string` 会**失配**（`read_file` 给的是 `"  lead\nmid\n\n"`），
     * 同一个文件两个工具看到不同的字节。剥尾部换行是 shell 惯例（`$(cmd)` 同款），
     * 剥前导空白不是 —— 而缩进是内容的一部分。
     *
     * **边界（如实记）**：`cat` 仍然会丢掉**尾部的空行**与 BOM（那是「剥尾换行」的固有代价）。
     * 要看文件**原文**（含尾换行/编码/BOM）请用 `read_file`，它才是文件内容的权威面。
     */
    function renderOutput(stdout: string, stderr: string): string {
      const 剥尾 = (t: string): string => t.replace(/\n+$/u, '')
      return [剥尾(stdout), stderr ? `[stderr]\n${剥尾(stderr)}` : ''].filter(Boolean).join('\n')
    }

    /**
     * 沙箱档位说明（spec/sandbox.md 演进节）：①「policy 要了但本次没有」⇒ 缺口必须可见；
     * ② 用的是 partial 档（unshare）⇒ 写明用的哪档（降级不静默）；full 是常态预期，不加行
     * ——别把噪声灌给模型。档位本来就没要（危险档）也不加：那是设计，不是缺口。
     *
     * **三支共用**（2026-09-21 自审修正）：此前只有成功支拼这两行，否定退出码与失败支**静默丢掉**
     * 了「未在 OS 沙箱内执行」——正好是最需要知道「刚才那条命令没围栏」的场景。
     */
    /**
     * **cwd 被覆盖要如实说一句**（`U-10`）：policy 把执行基点钉在会话目录（`G3-43`），
     * 模型传的 `cwd` 一律被覆盖。第一版**一声不响**地覆盖 —— 它以为命令跑在 `/tmp/x`，
     * 实际落在会话目录（`bash({command:'> f', cwd:'/tmp/x'})` 会静默写到别处）。
     */
    function cwdNote(): string {
      const 想跑的 = (input as unknown as { cwd被覆盖?: unknown }).cwd被覆盖
      if (typeof 想跑的 !== 'string' || 想跑的 === '') return ''
      return `\n[执行目录：你在参数里写的 cwd=${想跑的} 已被**会话工作目录**覆盖（执行基点归会话，不归单条命令）；要换目录请用 working_directory 工具]`
    }

    function sandboxNotes(输出?: string): string {
      if (launch === undefined || !useSandbox) return ''
      // ①「policy 要了但本次没有」⇒ 缺口必须可见；②partial 档（unshare）⇒ 写明哪档（降级不静默）
      const unfenced = launch.kind === 'none' ? `\n[未在 OS 沙箱内执行——${launch.detail ?? '无可用后端'}]` : ''
      const partialTier = launch.kind === 'unshare' ? `\n[沙箱：${launch.detail ?? 'unshare·partial'}]` : ''
      // ③ **拒绝归因 + 自愈指路**（`G2-48`，spec/sandbox.md 演进节）：在沙箱里跑、而输出看着像被围栏挡下时，
      // 明说「是谁挡的、白名单是什么、怎么走出去」——裸 `Operation not permitted` 的后果是模型反复重试同一条命令。
      const 归因 =
        launch.kind !== 'none' && 输出 !== undefined && 看着像沙箱拒绝(输出)
          ? `\n[沙箱拒绝归因：这条命令在 ${launch.kind} 沙箱里执行（写白名单=${sandboxWs ?? '(未给)'}，网络禁用）——报错看着是被围栏挡下的，不是命令本身写错。` +
            `要写白名单外的路径就把它放进工作区；确实需要更大权限，用 ${ESCALATE} 提档（装配了该工具时；无通道则被拒）。]`
          : ''
      return unfenced + partialTier + 归因
    }
  },
}
