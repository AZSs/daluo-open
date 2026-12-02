/**
 * 事件词汇表冻结（TODO.md 重构欠账 ④，2026-11-05 冻结；spec/session-event.md 演进节）。
 *
 * **为什么冻结**：SessionEvent 联合是 append-only JSONL 的唯一真相契约——每加一个 type，
 * fold 投影、读侧容错、schema 校验、外部导入全都要认得它。内核边界收敛（①eval ②computer-use
 * ③terminal）之后，第 ⑤ 刀要拆 memory 引擎：memory/extract 是词汇表的一员、引擎要下沉而
 * **事件留内核**——词汇表先冻结，拆的时候才不会顺手漂移（漏事件 = fold 缺账；多事件 =
 * 契约膨胀，每个 type 都是读侧永远的债）。
 *
 * **判据（谁该进词汇表）**：删掉这个事件，fold 还能不能算对会话当前态？不能 ⇒ 它是内核
 * 契约（留）；能 ⇒ 它是实现细节，该走派生索引/旁路账本，不该进 SessionEvent。
 *
 * **冻结名单 ≠ 永久禁止**：新增不是不许，是不许**悄悄**。要动这张表：①spec/session-event.md
 * 同 commit 补演进节（为什么这个事件过得了上面的判据）；②本表同 commit 更新；
 * ③变更账留一条。三步缺一，本闸红。
 */
import { describe, expect, it } from 'vitest'

import { SESSION_EVENT_TYPES } from '../../../src/session/event/schema.ts'

/**
 * 冻结基线：50 个 type（2026-11-05 冻结时点从 `SESSION_EVENT_TYPES` 逐字誊抄；2026-11-19 加 `tool/intent` + `compaction/prune` + `hook/exec`；2026-11-28 加 `run/aborted`；2026-11-29 加 `tools/activated`）。
 * 断言先取源——基线抄错了下面的比对就是假绿，所以第三条用例先钉基线自身的健全性。
 */
const 冻结词汇表: readonly string[] = [
  'ask/answered',
  'ask/requested',
  'assistant/delta',
  'command/done',
  'command/run',
  'compaction/prune',
  'compaction/reclaim',
  'compaction/summary',
  'context/injected',
  'context/report',
  'feedback/recorded',
  'feedback/retracted',
  'goal/cleared',
  'goal/set',
  'hook/exec',
  'inbox/edited',
  'inbox/queued',
  'inbox/removed',
  'inbox/requeued',
  'memory/extract',
  'message/assistant',
  'message/user',
  'plan/mode',
  'policy/profile',
  'prompt/cache-break',
  'prompt/system',
  'run/aborted',
  'session/archived',
  'session/branch-summary',
  'session/created',
  'session/imported',
  'session/labels',
  'session/model-changed',
  'session/renamed',
  'subagent/report',
  'subagent/start',
  'team/member',
  'team/message/delivered',
  'team/message/queued',
  'team/task',
  'team/task/result',
  'todo/update',
  'tool/batch',
  'tool/intent',
  'tool/result',
  'tools/activated',
  'verify/verdict',
  'workflow/end',
  'workflow/start',
  'working-directory/change',
]

/** 变更账：动上面那张表，必须同 commit 在这里留一条（日期 / 动作 / 为什么 / spec 出处）。 */
const 变更账: readonly { date: string; action: string; why: string }[] = [
  {
    date: '2026-11-05',
    action: 'freeze',
    why: '冻结于 45 type（内核边界收敛第 ④ 刀，memory 引擎拆分的前置）：词汇表是内核契约的'
      + '收口点，先钉死再动引擎。冻结时点清单逐字来自 SESSION_EVENT_TYPES。',
  },
  {
    date: '2026-11-19',
    action: 'add tool/intent',
    why: '撕裂 turn 的「没开始 / 结果未知」此前分辨不了（recovery.ts 头注释记的缺口）：'
      + 'tool-call 只活在 assistant 消息里，没有独立记录。加「工具开始执行」意图事件后，恢复能分两码；'
      + '删掉它，「结果未知」就退化成对两种情况的保守合并 ⇒ fold 算不出真实的「开始过没有」，'
      + '过得了词汇表判据。spec 出处：spec/session-event.md「演进加入：tool/intent」。',
  },
  {
    date: '2026-11-19',
    action: 'add hook/exec',
    why: '外部命令 hook 的幂等回执（P1-j）：hook 是宿主的 shell 脚本，副作用在进程外、不可撤销——'
      + '重放/恢复时必须有「这条副作用已经发生过」的真相可查，否则同一次工具调用重检（改后批准）或'
      + '恢复重跑会让副作用发生两次。回执事件（intent/done+digest）是唯一能落进真相的载体；'
      + '删掉它，幂等只能靠进程内记忆（进程死即灭，重放不成立）。'
      + 'spec 出处：spec/external-hooks.md 演进「幂等回执 + 会话起止事件」。',
  },
  {
    date: '2026-11-28',
    action: 'add run/aborted',
    why: '终止态（`D-24`，`U-33` 之后用户选 A：只标终止、不续跑、不改写结局）：应用退出时服务端为'
      + '在跑的会话补一条，读侧据此如实说「已终止 · 应用退出」。删掉它，fold 还能不能算对当前态？'
      + '不能——「这一轮是被应用退出终止的」是跨进程仍成立的事实，进程内的 run 注册表死了就没了；'
      + '崩溃场景写不了日志，仍只能靠悬挂 intent + 无运行态推断，这条不替代那条。'
      + 'spec 出处：spec/session-event.md「演进加入：run/aborted」。',
  },
  {
    date: '2026-11-29',
    action: 'add tools/activated',
    why: '工具组按需激活（V-07，spec/tool-groups.md）：激活改变**下一请求的工具面**（前缀的一部分），'
      + '进程内开关会让「为什么这轮它没调 X」无法重放（违「可见即已记录」）。删掉它，fold 算不出'
      + '当前激活集 ⇒ 重放后工具面与当时不同（模型可见的契约直接漂移）。'
      + 'spec 出处：spec/session-event.md「演进加入：tools/activated」+ spec/tool-groups.md 决策 2。',
  },
  {
    date: '2026-11-19',
    action: 'add compaction/prune',
    why: '分级回收（P0-4）：长会话常被几条旧巨型 tool result 撑爆，而摘要要花钱/丢细节。'
      + '裁剪事件把「哪些结果被裁成头+尾」变成可重放的投影事实（原文仍在 tool/result 里）——'
      + '删掉它，fold 就还原不出「模型当时看到的是裁剪版」，重放与真跑就不是同一份上下文。'
      + 'spec 出处：spec/compaction.md 演进「分级回收」。',
  },
]

describe('事件词汇表冻结（50 type 封顶棘轮）', () => {
  it('★ 双向冻结：联合的 type 集合与基线逐字一致（多一条 = 契约膨胀，少一条 = 旧日志读不回）', () => {
    const live = [...SESSION_EVENT_TYPES].sort()
    const added = live.filter((t) => !冻结词汇表.includes(t))
    const removed = 冻结词汇表.filter((t) => !SESSION_EVENT_TYPES.has(t))
    expect(
      added,
      `词汇表冒出了基线外的 type：${added.join('、')}。新事件要过判据（删掉它 fold 还能不能算对当前态？）——`
        + '过了就 spec/session-event.md 补演进节 + 本表同 commit 更新 + 变更账留一条；过不了它是实现细节，'
        + '走派生索引/旁路账本，别进 SessionEvent（每个 type 都是读侧永远的债）。',
    ).toEqual([])
    expect(
      removed,
      `词汇表少了基线里的 type：${removed.join('、')}。旧日志里有它——从联合里删掉等于那些会话读不回`
        + '（jsonl 读循环按 type 校验，schema 五道闸之一）。要退役先给迁移/兼容故事（spec 演进节），'
        + '不是从联合里静默消失。',
    ).toEqual([])
  })

  it('★ 基线自身健全：50 条、无重复、已排序（表塌了或抄错了，上面的比对就是假绿）', () => {
    expect(冻结词汇表.length, '基线条数 = 冻结时点的 50').toBe(50)
    expect(new Set(冻结词汇表).size, '无重复').toBe(50)
    expect([...冻结词汇表], '已排序（新增插对位置，别破坏这条）').toEqual([...冻结词汇表].sort())
    expect(SESSION_EVENT_TYPES.size, '活集合与基线同数（上面那条红了会先给出更准的方向）').toBe(50)
  })

  it('★ 变更账非空且每条带出处形状（账本空了 = 表被改过但没交代）', () => {
    expect(变更账.length, '至少有冻结那一条').toBeGreaterThan(0)
    for (const 条 of 变更账) {
      expect(typeof 条.date, '日期').toBe('string')
      expect(typeof 条.action, '动作（add/remove/freeze）').toBe('string')
      expect(条.why.length, '为什么——没有 why 的账是走过场').toBeGreaterThan(10)
    }
  })
})
