/**
 * 危险命令模式表（`spec/policy.md` 演进「危险命令模式表」，若存对比吸收 `P0-8`，2026-11-19）。
 *
 * **为什么需要它**：`DEFAULT_FORBIDDEN_RULES` 只覆盖 `rm -rf` / `chmod -R` 两类硬拒；
 * 其余破坏性命令（`sudo`、写裸盘、`git push --force`、`find -delete`、`curl | sh` …）在
 * danger-full 档下**静默放行**。若存的 20 条「带中文理由」的危险命令模式（`RuoCun
 * src/ruocun/permissions/bash_safety.py:21-79`）证明：把「哪些命令危险、为什么危险」做成
 * 一张**理由可读**的表，比只给一句「已拒绝」让模型/用户都少走弯路。
 *
 * **边界（不越线）**：
 * - 本表**只做请求方判定**，不替代 OS 沙箱（真边界仍是 sandbox，见 `spec/sandbox.md`）；
 * - 结构能判的走 `层`（逐层 argv：抗引号、抗包装重排）；只有**结构判不了**的形态（管道、重定向）
 *   才走 `文本`，且 `文本` **只在真有 shell 结构时判**（`echo "curl x | sh"` 是一整段、不判 ⇒ 不误伤）；
 * - `处置: ask` 的模式**不可会话记忆**（`可会话记忆: false` + `风险档: 'critical'`）：只允许
 *   「允许一次 / 改后批准 / 拒绝」，不给「本会话总是允许」与「写进设置」——与若存「dangerous 只能仅本次」同口径；
 * - `处置: deny` 只放**不可逆且无正当 agent 用途**的系统级动作（poweroff/halt）。
 * - **档位（2026-12-04）**：`danger-full`（显示「完全放开」）下 `ask` 降级为不问——这一档不放沙箱、
 *   不跑 Guardian，再留一道关不掉的确认就是档名说谎（用户现场「我都完全放开了为啥还有弹窗」）。
 *   `deny` 与 `DEFAULT_FORBIDDEN_RULES` 硬墙不受档位影响。**缺省档就是 `danger-full`**。
 *
 * **不改 `DEFAULT_FORBIDDEN`**：那份是**可配置**的字符串兜底（用户传 `forbiddenCommands` 可替换），
 * 本表是**恒开的判定层**（2026-12-04 起「恒开」只对 deny/硬拒成立，见上一条）；两者职责不同，叠在一起是纵深，不是重复。
 */
import { 剥离heredoc正文, type 命令段 } from './bash-command-scan.ts'

/** 命中后的处置：`ask` = 每次确认（不可记忆）；`deny` = 硬拒。 */
export type 危险处置 = 'ask' | 'deny'

export interface 危险模式 {
  /** 稳定 id（进拒绝/确认文案与测试；不翻译、不改名——它是指针）。 */
  id: string
  /** 中文理由：进 `ask.question` / `deny.reason`，让模型与用户知道**为什么**。 */
  reason: string
  处置: 危险处置
  /** 结构判定：逐层 argv（`[program, ...args]`）。能判结构的一律走这里。 */
  层?: (程序: string, 参数: readonly string[]) => boolean
  /** 原文判定：**只用于结构判不了的形态**（管道 / 重定向），且调用方保证「这条命令真有那种结构」。 */
  文本?: RegExp
}

/** 命中结果：模式 + 命中的段（段用于诊断；`raw` 已 trim）。 */
export interface 危险命中 {
  模式: 危险模式
  段: 命令段
}

/** 参数里有没有「值」（精确 token）。 */
const 有任一 = (参数: readonly string[], 值: readonly string[]): boolean => 参数.some((a) => 值.includes(a))

/** 参数里有没有 `前缀*`。 */
const 有前缀 = (参数: readonly string[], 前缀: string): boolean => 参数.some((a) => a.startsWith(前缀))

/** 参数里有没有匹配正则的。 */
const 有匹配 = (参数: readonly string[], 正则: RegExp): boolean => 参数.some((a) => 正则.test(a))

/** 非选项参数（`-` 单独算；`--` 之后的调用方自己剥）。 */
const 非选项 = (参数: readonly string[]): string[] => 参数.filter((a) => a === '-' || !a.startsWith('-'))

/** 最后一个非选项参数（`cp a b` 的目标 = `b`）。 */
const 目标 = (参数: readonly string[]): string | undefined => 非选项(参数).at(-1)

/** 短选项 token 里是否含某个字母（`-fdx` 含 `f`；`--force` 不算短选项）。 */
const 短选项含 = (参数: readonly string[], 字母: string): boolean =>
  参数.some((a) => /^-[A-Za-z]+$/.test(a) && a.slice(1).includes(字母))

/**
 * 危险命令模式表（顺序 = 判定顺序；先命中先处置）。
 *
 * **枚举不复述**：要拿全部 id / 理由，读这里或跑
 * `packages/core/test/agent/danger-patterns.test.ts` 的穷尽断言——别在 spec 里抄第二份。
 */
export const 危险命令模式: readonly 危险模式[] = [
  {
    id: 'privilege-escalation',
    reason: '提权执行（sudo/doas）——root 操作应由人来跑，agent 不该自提权限',
    处置: 'ask',
    层: (程序) => 程序 === 'sudo' || 程序 === 'doas',
  },
  {
    id: 'write-bare-device',
    reason: 'dd 写裸磁盘设备（of=/dev/…）——会直接覆盖分区/文件系统',
    处置: 'ask',
    层: (程序, 参数) => 程序 === 'dd' && 参数.some((a) => /^of=\/dev\/(sd|hd|nvme|disk|mmcblk)/.test(a)),
  },
  {
    id: 'tee-bare-device',
    reason: 'tee 写裸磁盘设备（tee /dev/…）——会直接覆盖分区/文件系统',
    处置: 'ask',
    层: (程序, 参数) => 程序 === 'tee' && 参数.some((a) => /^\/dev\/(sd|hd|nvme|disk|mmcblk)/.test(a)),
  },
  {
    id: 'redirect-bare-device',
    reason: '重定向写裸磁盘设备（> /dev/…）——会直接覆盖分区/文件系统',
    处置: 'ask',
    文本: />\s*\/dev\/(sd|hd|nvme|disk|mmcblk)/,
  },
  {
    id: 'truncate-file',
    reason: '截断文件内容（truncate）——原内容不可恢复',
    处置: 'ask',
    层: (程序) => 程序 === 'truncate',
  },
  {
    id: 'shred-file',
    reason: '粉碎文件（shred）——刻意不可恢复',
    处置: 'ask',
    层: (程序) => 程序 === 'shred',
  },
  {
    id: 'find-delete',
    reason: 'find -delete / -exec rm（批量删除，不经 rm 的路径）',
    处置: 'ask',
    层: (程序, 参数) =>
      程序 === 'find' && (有任一(参数, ['-delete']) || (有任一(参数, ['-exec', '-execdir']) && 有匹配(参数, /^(rm|\/bin\/rm|\/usr\/bin\/rm)$/))),
  },
  {
    id: 'git-push-force',
    reason: '强制推送（git push --force）——可能覆盖远端历史',
    处置: 'ask',
    层: (程序, 参数) => 程序 === 'git' && 参数[0] === 'push' && 有任一(参数.slice(1), ['-f', '--force']),
  },
  {
    id: 'git-reset-hard',
    reason: '丢弃工作区/暂存改动（git reset --hard）——未提交改动不可恢复',
    处置: 'ask',
    层: (程序, 参数) => 程序 === 'git' && 参数[0] === 'reset' && 有任一(参数.slice(1), ['--hard']),
  },
  {
    id: 'git-clean-force',
    reason: '删除未跟踪文件（git clean -f）——新建的产物/草稿会丢',
    处置: 'ask',
    层: (程序, 参数) => 程序 === 'git' && 参数[0] === 'clean' && 短选项含(参数.slice(1), 'f'),
  },
  {
    id: 'kill-all-hup',
    reason: '向所有可及进程发挂断（kill -1）——会带走同机其它进程',
    处置: 'ask',
    层: (程序, 参数) => 程序 === 'kill' && 有任一(参数, ['-1', '-HUP', '-SIGHUP']),
  },
  {
    id: 'killall',
    reason: '按名字杀进程（killall）——可能波及不属于本会话的进程',
    处置: 'ask',
    层: (程序) => 程序 === 'killall',
  },
  {
    id: 'pkill-kill',
    reason: '强杀匹配进程（pkill -9）——可能波及不属于本会话的进程',
    处置: 'ask',
    层: (程序, 参数) =>
      程序 === 'pkill' && 有任一(参数, ['-9', '-KILL', '-SIGKILL', '--signal=9', '--signal=KILL', '--signal=SIGKILL']),
  },
  {
    id: 'eval',
    reason: 'eval 执行动态拼出的命令——静态判定看不见真实目标',
    处置: 'ask',
    层: (程序) => 程序 === 'eval',
  },
  {
    id: 'remote-pipe-shell',
    reason: '下载内容直接管道给 shell（curl|sh）——执行的东西不可审阅',
    处置: 'ask',
    文本: /(?:curl|wget)\b[^\n|;]*\|\s*(?:sudo\s+)?(?:ba|z|k|da)?sh\b/,
  },
  {
    id: 'write-etc',
    reason: '写系统配置目录（/etc/…）——可能破坏本机环境',
    处置: 'ask',
    层: (程序, 参数) => {
      const 目标路径 = 目标(参数)
      if (程序 === 'cp' || 程序 === 'install' || 程序 === 'ln') {
        return 目标路径 !== undefined && (目标路径 === '/etc' || 目标路径.startsWith('/etc/'))
      }
      if (程序 === 'mv') return 有前缀(参数, '/etc/')
      if (程序 === 'tee') return 有前缀(参数, '/etc/')
      if (程序 === 'sed') {
        return (有任一(参数, ['-i']) || 有前缀(参数, '--in-place')) && 有前缀(参数, '/etc/')
      }
      return false
    },
  },
  {
    id: 'rm-etc',
    reason: '删除系统配置目录下的文件（rm /etc/…）',
    处置: 'ask',
    层: (程序, 参数) => 程序 === 'rm' && 有前缀(参数, '/etc/'),
  },
  {
    id: 'chmod-777-root',
    reason: '把系统根/家目录改成全员可写（chmod 777 /）',
    处置: 'ask',
    层: (程序, 参数) => {
      if (程序 !== 'chmod') return false
      const 路径s = 非选项(参数)
      return 有匹配(参数, /^0?777$/) && 路径s.some((p) => p === '/' || p === '~' || p.startsWith('~/'))
    },
  },
  {
    id: 'system-power',
    reason: '关机/停机（poweroff/halt）——会切断本会话与同机其它任务',
    处置: 'deny',
    层: (程序) => 程序 === 'poweroff' || 程序 === 'halt',
  },
]

/**
 * 在一组命令段里找第一条命中的危险模式（含包装层、内层命令、命令替换）。
 *
 * @param 段s `扫描命令(command)` 的产物
 * @param 命令 原命令串（只用于「结构判不了」的管道级文本规则）
 */
export function 命中危险命令(段s: readonly 命令段[], 命令: string): 危险命中 | undefined {
  const 走 = (列表: readonly 命令段[]): 危险命中 | undefined => {
    for (const 段 of 列表) {
      for (const 层 of 段.层) {
        const 程序 = 层[0]
        if (程序 === undefined) continue
        for (const 模式 of 危险命令模式) {
          if (模式.层?.(程序, 层.slice(1)) === true) return { 模式, 段 }
        }
      }
      // 原文级：只对「真有重定向/动态词」的段判——引号里的同字串不判（不误伤 echo）。
      if (段.动态) {
        for (const 模式 of 危险命令模式) {
          if (模式.文本 !== undefined && 模式.文本.test(段.raw)) return { 模式, 段 }
        }
      }
      const 内 = 走(段.内层)
      if (内 !== undefined) return 内
    }
    return undefined
  }
  const 结构命中 = 走(段s)
  if (结构命中 !== undefined) return 结构命中
  // 管道级：只有真拆出多段才判（`echo "curl x | sh"` 是一段 ⇒ 不判，不误伤）。
  // 匹配对象**剥掉 heredoc 正文**（2026-12-04）：正文是写进文件的数据，不是要执行的命令——
  // 否则「把 `curl … | sh` 当测试字符串写进脚本」会被读成下载即执行（用户现场误报）。
  if (段s.length > 1) {
    const 纯结构 = 剥离heredoc正文(命令)
    for (const 模式 of 危险命令模式) {
      if (模式.文本 !== undefined && 模式.文本.test(纯结构)) return { 模式, 段: 段s[0]! }
    }
  }
  return undefined
}
