/**
 * 可读根的**来源**与两张回执（刀71，`spec/permission-response.md` 的演进节）。
 *
 * 背景：刀64 让 `/allow-dir` 加得进来、`--save` 写进设置，但**只能加不能减**——
 * 加错一个目录（或加了整棵 `~`）之后，除了重启改设置/改 env 没有别的出路。
 * 刀71 补 `rm <序号>`，而这个「删」比 `/permissions rm` 更难说清：
 * 同一份清单里的目录来自**三个寿命不同的地方**，删掉一个的后果各不相同。
 *
 * - `env`（`DALUO_SKILL_ROOTS` 技能根）：**内存里删得掉，重启还会回来** ⇒ 必须明说「改 env 才彻底」，
 *   不然用户会以为删了就没了（下一次启动同一个问题原样复现，且没有任何提示）。
 * - `setting`（`permission.readRoots`）：内存 + 盘一起删 ⇒ 真的永久没了。
 * - `session`（本次 `/allow-dir` 加的，没 `--save`）：只在内存里，删掉即干净。
 *
 * 一个目录可能**同时**来自两三个地方（技能根与设置写同一个目录很常见）。这时「删了它」
 * 必须一次把能删的都删掉，并如实点出删不掉的那一份——留下半条会变成「删了还在」的怪事
 * （同 `removePermissionRule` 的「按内容删」与「重复项一并删」的教训）。
 *
 * 两张回执抽成纯函数：**摆什么、说什么**能单独判，不必起 pty（同 `权限总览` 的手法）。
 */

/** 一个可读根来自哪里。三种寿命不同，故删的时候要分开说。 */
export type ReadRootSource = 'env' | 'setting' | 'session'

export interface ReadRootEntry {
  readonly dir: string
  readonly from: readonly ReadRootSource[]
}

/** 一个可读根从哪「删掉」的结果（`removeReadRoot` 的返回）。 */
export interface RemoveReadRootResult {
  readonly dir: string
  readonly from: readonly ReadRootSource[]
  /** 设置文件里那条真的被删掉了（`from` 不含 `setting` 时恒为 false）。 */
  readonly 设置已删: boolean
  /** 设置文件路径（回执要能指向它）。 */
  readonly 文件: string
}

/** 来源的显示名：**面板与回执共用这一份**（两处各写一遍必然漂）。 */
export const 来源标签: Readonly<Record<ReadRootSource, string>> = {
  env: '技能根（env）',
  setting: '设置',
  session: '本会话',
}

/** 来源的固定次序（列表与回执都按它排，用户才好对照）。 */
const 来源次序: readonly ReadRootSource[] = ['env', 'setting', 'session']

/** 排序 + 拼接来源标签（`技能根（env） · 设置`）。 */
function 描述来源(from: readonly ReadRootSource[]): string {
  return 来源次序.filter((s) => from.includes(s)).map((s) => 来源标签[s]).join(' · ')
}

/**
 * `/allow-dir` 不带参数时那张表。空态要**说清「没有额外的可读根」**并给出下一步——
 * 一片空白看起来像没查到（同 `权限总览` 的空态）。
 */
export function 可读根总览(清单: readonly ReadRootEntry[]): string {
  if (清单.length === 0) {
    return '本会话只认工作目录（没有额外的可读根）。加一个：/allow-dir <绝对路径> [--save]'
  }
  const 行 = 清单.map((e, i) => `  ${i + 1}. ${e.dir} · ${描述来源(e.from)}`)
  return [
    '本会话的可读根（工作目录之外，只加读）：',
    ...行,
    // 三种来源的寿命不同 ⇒ 单列一句，用户才知道「我删掉的那条明天还在不在」
    `（${来源标签.env} 来自环境变量，删掉了下次启动还会回来；${来源标签.setting} 跨会话；${来源标签.session} 重启即消失）`,
    '加一个：/allow-dir <绝对路径> [--save]；删一个：/allow-dir rm <序号>',
  ].join('\n')
}

/**
 * `/allow-dir rm <序号>` 的回执。**方向这件事必须说清**（同 `/permissions rm`）：
 * 撤掉一个可读根 = 读那里**重新要走确认**（不是「删了个缓存」）。
 */
export function 可读根删除回执(序号: number, r: RemoveReadRootResult): string {
  const 行 = [`已删掉第 ${序号} 个可读根：${r.dir}`]
  if (r.from.includes('setting')) {
    行.push(r.设置已删
      ? `设置 \`permission.readRoots\` 里那条也删了（${r.文件}）——重启后不再出现`
      // 盘上没找到：可能是用户刚手改过、或本来就是会话里加的。如实说「没动设置」，不假装删了盘
      : `设置 \`permission.readRoots\` 里没找到它（${r.文件} 未改动）——它可能只在本会话里`)
  } else if (r.from.includes('session') && !r.from.includes('env')) {
    行.push('它只在本会话里（没写进设置），重启后本来也不会出现')
  }
  if (r.from.includes('env')) {
    行.push(`⚠ 它同时是技能根（env \`DALUO_SKILL_ROOTS\` 里那一份）：env 不改，下次启动它还会回来；要彻底去掉就改那一处`)
  }
  行.push('之后读这里会重新走确认（只加了读，删掉就是收回这一份）')
  return 行.join('\n')
}
