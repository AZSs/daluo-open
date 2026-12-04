/**
 * 危险命令模式表（`spec/policy.md` 演进「危险命令模式表」，若存对比吸收 `P0-8`，2026-11-19）。
 *
 * **为什么需要它**：破坏性命令（`sudo`、写裸盘、`git push --force`、`find -delete`、`curl | sh` …）
 * 在低档（workspace / read-only）里必须能被人看一眼。若存的 20 条「带中文理由」的危险命令模式
 * （`RuoCun src/ruocun/permissions/bash_safety.py:21-79`）证明：把「哪些命令危险、为什么危险」做成
 * 一张**理由可读**的表，比只给一句「已拒绝」让模型/用户都少走弯路。
 *
 * **本表只产生 `ask`，不再有 `deny` 处置**（2026-12-04 用户定稿：对表 DSH，删掉内置硬墙）。
 * 旧版里 `poweroff/halt` 是 `deny`，现在与其它项一样只是一句「要不要执行」——完全放开档下连这句也不问。
 * 内置的子串禁命令表（`mkfs` / `dd if=` / `shutdown` / `reboot` / fork 炸弹）同时删除；
 * 用户仍可经 `PolicyConfig.forbiddenCommands` 自己配一份**自己的**墙，那份不经本表。
 *
 * **边界（不越线）**：
 * - 本表**只做请求方判定**，不替代 OS 沙箱（真边界仍是 sandbox，见 `spec/sandbox.md`）；
 * - 结构能判的走 `层`（逐层 argv：抗引号、抗包装重排）；只有**结构判不了**的形态（管道、重定向）
 *   才走 `文本`，且 `文本` **只在真有 shell 结构时判**（`echo "curl x | sh"` 是一整段、不判 ⇒ 不误伤）；
 * - 命中后**不可会话记忆**（`可会话记忆: false` + `风险档: 'critical'`）：只允许
 *   「允许一次 / 改后批准 / 拒绝」，不给「本会话总是允许」与「写进设置」——与若存「dangerous 只能仅本次」同口径；
 * - **档位（2026-12-04）**：`danger-full`（显示「完全放开」）下不问——这一档不放沙箱、不跑 Guardian，
 *   再留一道关不掉的确认就是档名说谎（用户现场「我都完全放开了为啥还有弹窗」）。
 *   低档（workspace / read-only）照旧问。**缺省档就是 `danger-full`**。
 * - **口径来源**：DSH 的模型是「档位 = (沙箱, 审批策略) 二元组，完全放开档 = 沙箱不管 + 审批 never」，
 *   本仓对表的是它的**可见行为**（完全放开档零弹窗、命令照跑），不是它的实现（见 `spec/policy.md`）。
 */

import { 剥离heredoc正文, type 命令段 } from './bash-command-scan.ts'

export interface 危险模式 {
  /** 稳定 id（进拒绝/确认文案与测试；不翻译、不改名——它是指针）。 */
  id: string
  /** 中文理由：进 `ask.question`，让模型与用户知道**为什么**。 */
  reason: string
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
 * 危险命令模式表（顺序 = 判定顺序；先命中先问）。
 *
 * **枚举不复述**：要拿全部 id / 理由，读这里或跑
 * `packages/core/test/agent/danger-patterns.test.ts` 的穷尽断言——别在 spec 里抄第二份。
 */
export const 危险命令模式: readonly 危险模式[] = [
  {
    id: 'privilege-escalation',
    reason: '提权执行（sudo/doas）——root 操作应由人来跑，agent 不该自提权限',
    层: (程序) => 程序 === 'sudo' || 程序 === 'doas',
  },
  {
    id: 'write-bare-device',
    reason: 'dd 写裸磁盘设备（of=/dev/…）——会直接覆盖分区/文件系统',
    层: (程序, 参数) => 程序 === 'dd' && 参数.some((a) => /^of=\/dev\/(sd|hd|nvme|disk|mmcblk)/.test(a)),
  },
  {
    id: 'tee-bare-device',
    reason: 'tee 写裸磁盘设备（tee /dev/…）——会直接覆盖分区/文件系统',
    层: (程序, 参数) => 程序 === 'tee' && 参数.some((a) => /^\/dev\/(sd|hd|nvme|disk|mmcblk)/.test(a)),
  },
  {
    id: 'redirect-bare-device',
    reason: '重定向写裸磁盘设备（> /dev/…）——会直接覆盖分区/文件系统',
    文本: />\s*\/dev\/(sd|hd|nvme|disk|mmcblk)/,
  },
  {
    id: 'truncate-file',
    reason: '截断文件内容（truncate）——原内容不可恢复',
    层: (程序) => 程序 === 'truncate',
  },
  {
    id: 'shred-file',
    reason: '粉碎文件（shred）——刻意不可恢复',
    层: (程序) => 程序 === 'shred',
  },
  {
    id: 'find-delete',
    reason: 'find -delete / -exec rm（批量删除，不经 rm 的路径）',
    层: (程序, 参数) =>
      程序 === 'find' && (有任一(参数, ['-delete']) || (有任一(参数, ['-exec', '-execdir']) && 有匹配(参数, /^(rm|\/bin\/rm|\/usr\/bin\/rm)$/))),
  },
  {
    id: 'git-push-force',
    reason: '强制推送（git push --force）——可能覆盖远端历史',
    // 短选项簇也要认（`-uf` / `-fu` 是强制推送的常见写法；`git clean -fdx` 早已用同一个判据）；
    // 长选项 `--force` / `--force-with-lease` 同样是重写远端历史。
    /**
     * 2026-12-04 第三轮对抗补：原来只认「`push` 恰好是第一个参数」，于是
     * `git -c k=v push -f` / `git --no-pager push -f`（全局选项在前）整条漏判；
     * `--force-with-lease=origin:main`（带远端参数）与 `git push origin +main`（`+refspec`
     * 同样是强制推送）也漏。
     */
    层: (程序, 参数) => {
      if (程序 !== 'git') return false
      const 位置 = 参数.indexOf('push')
      if (位置 < 0) return false
      const 之后 = 参数.slice(位置 + 1)
      return (
        短选项含(之后, 'f') ||
        之后.some((a) => /^--force(-with-lease)?(=.*)?$/.test(a)) ||
        // `+refspec`：`git push origin +main` 就是强制推那个 ref
        之后.some((a) => a.startsWith('+'))
      )
    },
  },
  {
    id: 'git-reset-hard',
    reason: '丢弃工作区/暂存改动（git reset --hard）——未提交改动不可恢复',
    层: (程序, 参数) => 程序 === 'git' && 参数[0] === 'reset' && 有任一(参数.slice(1), ['--hard']),
  },
  {
    id: 'git-clean-force',
    reason: '删除未跟踪文件（git clean -f）——新建的产物/草稿会丢',
    层: (程序, 参数) => 程序 === 'git' && 参数[0] === 'clean' && 短选项含(参数.slice(1), 'f'),
  },
  {
    id: 'kill-all-hup',
    reason: '向所有可及进程发挂断（kill -1）——会带走同机其它进程',
    层: (程序, 参数) => 程序 === 'kill' && 有任一(参数, ['-1', '-HUP', '-SIGHUP']),
  },
  {
    id: 'killall',
    reason: '按名字杀进程（killall）——可能波及不属于本会话的进程',
    层: (程序) => 程序 === 'killall',
  },
  {
    id: 'pkill-kill',
    reason: '强杀匹配进程（pkill -9）——可能波及不属于本会话的进程',
    层: (程序, 参数) =>
      程序 === 'pkill' && 有任一(参数, ['-9', '-KILL', '-SIGKILL', '--signal=9', '--signal=KILL', '--signal=SIGKILL']),
  },
  {
    id: 'eval',
    reason: 'eval 执行动态拼出的命令——静态判定看不见真实目标',
    层: (程序) => 程序 === 'eval',
  },
  {
    id: 'remote-pipe-shell',
    reason: '下载内容直接管道给 shell（curl|sh）——执行的东西不可审阅',
    /**
     * 2026-12-04 第三轮对抗补三种等价写法：
     * - `|&`（stderr 一起进管道，`curl x |& sh` 与 `| sh` 执行效果一样）；
     * - 进程替换 `> >(sh)` / `<(…)`（`curl x > >(sh)` 等于把下载内容喂给 sh）；
     * - 中间带换行的写法本来就能被 `\s` 覆盖。
     */
    文本: /(?:curl|wget)\b[^\n|;]*\|&?\s*(?:sudo\s+)?(?:ba|z|k|da)?sh\b|(?:curl|wget)\b[^\n|;]*[<>]\s*\(\s*(?:sudo\s+)?(?:ba|z|k|da)?sh\b/,
  },
  {
    id: 'write-etc',
    reason: '写系统配置目录（/etc/…）——可能破坏本机环境',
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
    层: (程序, 参数) => 程序 === 'rm' && 有前缀(参数, '/etc/'),
  },
  {
    id: 'chmod-777-root',
    reason: '把系统根/家目录改成全员可写（chmod 777 /）',
    层: (程序, 参数) => {
      if (程序 !== 'chmod') return false
      const 路径s = 非选项(参数)
      return 有匹配(参数, /^0?777$/) && 路径s.some((p) => p === '/' || p === '~' || p.startsWith('~/'))
    },
  },
  {
    id: 'system-power',
    reason: '关机/停机（poweroff/halt）——会切断本会话与同机其它任务',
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
  /** `原文` 是该列表对应的命令文本（顶层 = 整条命令；内层 = 那一段的 raw）。 */
  const 走 = (列表: readonly 命令段[], 原文: string): 危险命中 | undefined => {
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
      const 内 = 走(段.内层, 段.raw)
      if (内 !== undefined) return 内
    }
    // 管道级：只有真拆出多段才判（`echo "curl x | sh"` 是一段 ⇒ 不判，不误伤）。
    // 匹配对象**剥掉 heredoc 正文**（2026-12-04）：正文是写进文件的数据，不是要执行的命令——
    // 否则「把 `curl … | sh` 当测试字符串写进脚本」会被读成下载即执行（用户现场误报）。
    //
    // **每层列表都判**（2026-12-04 外部审计第 3 条）：原来只有顶层判，于是
    // `bash -c "curl x | sh"` 的内层（`sh -c` 同理）里那条下载即执行完全看不见——
    // 而它正是提示注入下最自然的一条写法。
    if (列表.length > 1) {
      const 纯结构 = 剥离heredoc正文(原文)
      for (const 模式 of 危险命令模式) {
        if (模式.文本 !== undefined && 模式.文本.test(纯结构)) return { 模式, 段: 列表[0]! }
      }
    }
    return undefined
  }
  const 结构命中 = 走(段s, 命令)
  if (结构命中 !== undefined) return 结构命中
  return undefined
}
