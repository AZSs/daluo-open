import { useEffect, useState } from 'react'

import {
  claimTeamTask,
  clearFinishedTasks,
  stopBackgroundTask,
  stopSubagent,
  type BackgroundTaskData,
  type SubagentData,
  type TeamPanelData,
  type TeamTaskData,
} from '../api.ts'
import {
  agentFacts,
  agentSubline,
  agentTitle,
  claimable,
  commandLine,
  formatElapsed,
  jobFacts,
  leadMember,
  memberDot,
  memberFacts,
  memberStatusText,
  tabCount,
  tabLabel,
  taskDot,
  taskStatusText,
  warningsFor,
  type PanelKind,
  type TeamTaskTab,
} from '../taskPanels.ts'
import type { TaskPanelsState } from '../useTaskPanels.ts'

/** 顶栏三个读数（模块 13）：团队按钮 + 子智能体 chip + 后台任务 chip。0 个时后两条整条不出现。 */
export function PanelChips({
  team,
  agents,
  jobs,
  open,
  onOpen,
}: {
  readonly team: TeamPanelData | null
  readonly agents: readonly SubagentData[]
  readonly jobs: readonly BackgroundTaskData[]
  readonly open: PanelKind | null
  readonly onOpen: (kind: PanelKind) => void
}): React.JSX.Element {
  const facts = memberFacts(team?.members ?? [])
  const runningAgents = agentFacts(agents).running
  const job = jobFacts(jobs)
  return (
    <>
      <button
        className={`tp-team-btn${open === 'team' ? ' on' : ''}`}
        title="智能体团队：成员花名册 + 共享任务板"
        onClick={() => { onOpen('team') }}
        disabled={team === null}
      >
        <span className="ticon">⊛</span>智能体团队
        <span className="n">{team === null ? 0 : team.members.length + 1}</span>
        {facts.running > 0 ? <span className="tp-live-dot" /> : null}
      </button>
      {agents.length === 0 ? null : (
        <button className={`chip tp-chip-btn${open === 'agents' ? ' on' : ''}`} onClick={() => { onOpen('agents') }}>
          <span className="g">◉</span>
          {agents.length} 个子智能体
          {runningAgents > 0 ? <span className="tp-live-dot" /> : null}
          <span className="caret">▾</span>
        </button>
      )}
      {job.running === 0 ? null : (
        <button className={`chip tp-chip-btn live${open === 'jobs' ? ' on' : ''}`} onClick={() => { onOpen('jobs') }}>
          <span className="pulse" />
          {job.running} 个后台任务运行中
          <span className="caret">▾</span>
        </button>
      )}
    </>
  )
}

/** 弹层外壳：点遮罩关闭（弹层自身不吃这次点击）。 */
function Popover({
  title,
  count,
  facts,
  foot,
  wide,
  onClose,
  children,
}: {
  readonly title: string
  readonly count?: number
  readonly facts?: React.ReactNode
  readonly foot?: React.ReactNode
  readonly wide?: boolean
  readonly onClose: () => void
  readonly children: React.ReactNode
}): React.JSX.Element {
  return (
    <div className="tp-overlay" onMouseDown={onClose}>
      <div
        className={`tp-pop${wide === true ? ' wide' : ''}`}
        role="dialog"
        aria-label={title}
        onMouseDown={(event) => { event.stopPropagation() }}
      >
        <div className="tp-pop-head">
          <span className="ttl">{title}</span>
          {count === undefined ? null : <span className="count">{count}</span>}
          {facts === undefined ? null : <span className="facts">{facts}</span>}
          <button className="tp-close" title="关闭" aria-label="关闭弹层" onClick={onClose}>✕</button>
        </div>
        <div className="tp-pop-body">{children}</div>
        {foot === undefined ? null : <div className="tp-pop-foot">{foot}</div>}
      </div>
    </div>
  )
}

/** 三个弹层之一（团队 / 子智能体 / 后台任务）。 */
export function TaskPanelPopover({
  kind,
  panel,
  session,
  onClose,
  onOpenMember,
}: {
  readonly kind: PanelKind
  readonly panel: TaskPanelsState
  readonly session: string
  readonly onClose: () => void
  /** 模块 19：打开成员子会话抽屉（成员行「对话」）。 */
  readonly onOpenMember?: (name: string) => void
}): React.JSX.Element {
  if (kind === 'agents') return <AgentsPanel panel={panel} onClose={onClose} />
  if (kind === 'jobs') return <JobsPanel panel={panel} onClose={onClose} />
  return <TeamPanel panel={panel} session={session} onClose={onClose} onOpenMember={onOpenMember} />
}

function TeamPanel({ panel, session, onClose, onOpenMember }: { readonly panel: TaskPanelsState; readonly session: string; readonly onClose: () => void; readonly onOpenMember?: (name: string) => void }): React.JSX.Element {
  const team = panel.team
  const [tab, setTab] = useState<TeamTaskTab>('all')
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set())
  const [claiming, setClaiming] = useState<string | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)
  if (team === null) {
    return (
      <Popover title="智能体团队" onClose={onClose}>
        <div className="tp-empty">还没有团队读数（会话未选中或读取失败）。</div>
      </Popover>
    )
  }
  const lead = leadMember(team.running)
  const facts = memberFacts(team.members)
  const 切筛选 = (next: TeamTaskTab): void => {
    setTab(next)
    panel.setFilter(next === 'all' ? {} : { status: next })
  }
  const 展开 = (id: string): void => {
    setExpanded((current) => {
      const next = new Set(current)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }
  const 认领 = async (task: TeamTaskData): Promise<void> => {
    setActionError(null)
    setClaiming(task.id)
    try {
      await claimTeamTask(session, task.id, task.revision)
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : String(cause)
      // revision 过期是**可重试**的语义（别人刚改过这张卡）：提示刷新，不原样抛给人看长句。
      setActionError(message.includes('revision 过期') ? '这张任务刚被改过（revision 过期）：读数已刷新，请再试一次。' : message)
    } finally {
      setClaiming(null)
      await panel.reload({ silent: true })
    }
  }
  return (
    <Popover
      title="成员"
      count={team.members.length + 1}
      wide
      facts={
        <>
          <span>运行中 {facts.running + (team.running ? 1 : 0)}</span>
          <span className="sep">·</span>
          <span>空闲 {facts.idle + (team.running ? 0 : 1)}</span>
          <span className="sep">·</span>
          <span>启动中 {facts.provisioning}</span>
          <span className="sep">·</span>
          <span>失败 {facts.failed}</span>
        </>
      }
      onClose={onClose}
      foot={
        <>
          <span>认领 / 成员消息是写操作（均走服务端校验）</span>
          <button className="go" onClick={() => { void panel.reload({ silent: true }) }}>刷新</button>
        </>
      }
    >
      {team.failures.length > 0 ? (
        <div className="tp-banner warn">
          <span>⚠</span>
          <span>投影层拒绝了 {team.failures.length} 条团队事件：{team.failures[0]}</span>
        </div>
      ) : null}
      {actionError === null ? null : (
        <div className="tp-banner err">
          <span>⚠</span>
          <span>{actionError}</span>
          <button onClick={() => { setActionError(null) }}>知道了</button>
        </div>
      )}
      <div className="tp-member-grid">
        <div className={`tp-member lead${lead.status === 'running' ? ' running' : ''}`}>
          <div className="tp-ava">●</div>
          <div className="tp-m-main">
            <div className="tp-m-name"><span className="nm">lead</span><span className="tp-badge lead">LEAD</span></div>
            <div className="tp-m-desc">{lead.description}</div>
            <div className="tp-m-status"><span className={`st-dot ${memberDot(lead)}`} />{memberStatusText(lead)} · 当前会话</div>
          </div>
        </div>
        {team.members.map((member) => (
          <div key={member.id} className={`tp-member${member.status === 'failed' ? ' failed' : ''}${member.status === 'provisioning' ? ' provisioning' : ''}${member.status === 'running' ? ' running' : ''}`}>
            <div className="tp-ava">{member.status === 'running' ? '◌' : '◌'}</div>
            <div className="tp-m-main">
              <div className="tp-m-name">
                <span className="nm">{member.name}</span>
                <span className={`tp-badge${member.kind === 'seat' ? ' seat' : ''}`}>{member.kind === 'seat' ? '席位' : '临时'}</span>
                {member.unread > 0 ? <span className="tp-badge unread">{member.unread}</span> : null}
              </div>
              <div className="tp-m-desc">{member.description}</div>
              <div className="tp-m-status">
                <span className={`st-dot ${memberDot(member)}`} />
                {member.status === 'failed' && member.error !== undefined ? (
                  <>失败 <span className="why">· {member.error}</span></>
                ) : member.status === 'idle' ? '空闲 · 可唤醒' : memberStatusText(member)}
              </div>
            </div>
            {onOpenMember === undefined ? null : (
              <button
                className="tp-talk"
                type="button"
                title={member.status === 'failed' || member.status === 'provisioning' ? '成员不可对话（失败/启动中）' : '打开子会话并给它发消息'}
                disabled={member.status === 'failed' || member.status === 'provisioning'}
                onClick={() => { onOpenMember(member.name) }}
              >
                对话
              </button>
            )}
          </div>
        ))}
      </div>

      <div className="tp-tsec">
        <span className="ttl">共享任务</span>
        <span className="count">{team.counts.pending + team.counts.in_progress + team.counts.completed}</span>
        <div className="tp-fchips">
          {(['all', 'pending', 'in_progress', 'completed'] as const).map((item) => (
            <button key={item} className={`fc${tab === item ? ' on' : ''}`} onClick={() => { 切筛选(item) }}>
              {tabLabel(item)} {tabCount(team.counts, item)}
            </button>
          ))}
        </div>
      </div>

      {team.tasks.tasks.length === 0 ? (
        <div className="tp-empty">
          {team.counts.pending + team.counts.in_progress + team.counts.completed === 0
            ? '还没有共享任务——Lead 建的活会出现在这里（轮询自动刷新）。'
            : '这个筛选下没有任务。'}
        </div>
      ) : null}

      {team.tasks.tasks.map((task) => {
        const warnings = warningsFor(team.warnings, task.id)
        const open = expanded.has(task.id)
        return (
          <div key={task.id} className={`tp-tcard${open ? ' open' : ''}`}>
            <div className="tp-trow1">
              <span className={`st-dot ${taskDot(task)}`} />
              <span className="subj" title={task.subject}>{task.subject}</span>
              <span className={`tp-tstat${task.status === 'completed' ? ' done' : task.status === 'in_progress' ? ' prog' : ' todo'}`}>
                <span className={`st-dot ${taskDot(task)}`} />{taskStatusText(task)}
              </span>
            </div>
            {task.description === '' ? null : <div className="tp-tdesc">{task.description}</div>}
            <div className="tp-tfoot">
              <span className="tid">{task.id}</span>
              <span>·</span>
              <span className="who">{task.ownerName === undefined ? 'Owner 未认领' : `Owner ${task.ownerName}`}</span>
              {task.writeScopes.length === 0 ? null : (
                <>
                  <span>·</span>
                  <span className="scope">写入范围 {task.writeScopes.join(' ')}</span>
                </>
              )}
              {claimable(task) ? (
                <button
                  className="tp-claim"
                  disabled={team.running || claiming !== null}
                  title={team.running ? '会话在跑：等这一轮结束再认领（任务板同时只许一个写者）' : '认领给当前会话（lead）'}
                  onClick={() => { void 认领(task) }}
                >
                  {claiming === task.id ? '认领中…' : '认领'}
                </button>
              ) : null}
              <button className="expand" onClick={() => { 展开(task.id) }}>{open ? '收起 ▴' : '展开 ▾'}</button>
            </div>
            {open ? (
              <div className="tp-tdetail">
                <div className="tp-drow"><span className="dk">版本</span><span className="dv"><span className="mono">revision {task.revision}</span>（CAS：认领/改状态要带这版，spec 决策 21）</span></div>
                <div className="tp-drow"><span className="dk">阻塞</span><span className="dv">{task.blockedBy.length === 0 ? '无' : task.blockedBy.join('、')}{task.ready ? '' : '（未完成，暂不可认领）'}</span></div>
                <div className="tp-drow">
                  <span className="dk">写入范围</span>
                  <span className="dv">{task.writeScopes.length === 0 ? '未声明' : task.writeScopes.map((scope) => <span key={scope} className="tp-scope-chip">{scope}</span>)}</span>
                </div>
                {task.obligations.length === 0 ? null : (
                  <div className="tp-drow"><span className="dk">核验义务</span><span className="dv">{task.obligations.map((item) => <span key={item} className="tp-scope-chip">{item}</span>)}</span></div>
                )}
                {warnings.map((warning) => {
                  const other = warning.taskId === task.id ? warning.otherTaskId : warning.taskId
                  return (
                    <div key={`${warning.taskId}:${warning.otherTaskId}:${warning.a}:${warning.b}`} className="tp-scope-warn">
                      <span className="w">⚠</span>
                      <span>与 <b>{other}</b> 的写入范围重叠（{warning.a} 与 {warning.b}）——只提醒不阻塞，spec 决策 16。</span>
                    </div>
                  )
                })}
              </div>
            ) : null}
          </div>
        )
      })}
      {team.tasks.hasMore ? <div className="tp-more">还有 {team.tasks.total - team.tasks.tasks.length} 条（筛选/分页由服务端算）</div> : null}
    </Popover>
  )
}

function AgentsPanel({ panel, onClose }: { readonly panel: TaskPanelsState; readonly onClose: () => void }): React.JSX.Element {
  const [stopping, setStopping] = useState<string | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)
  const [now, setNow] = useState(() => Date.now())
  // 时长每秒刷新（运行中的读数是「已运行 N 秒」，停在一个数上会看起来像卡住）。
  useEffect(() => {
    const id = setInterval(() => { setNow(Date.now()) }, 1000)
    return () => { clearInterval(id) }
  }, [])
  const facts = agentFacts(panel.agents)
  const 停止 = async (agent: SubagentData): Promise<void> => {
    setActionError(null)
    setStopping(agent.agentId)
    try {
      await stopSubagent(agent.agentId)
    } catch (cause) {
      setActionError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setStopping(null)
      await panel.reload({ silent: true })
    }
  }
  return (
    <Popover
      title="子智能体"
      count={panel.agents.length}
      facts={
        <>
          <span>运行中 {facts.running}</span>
          <span className="sep">·</span>
          <span>已完成 {facts.completed}</span>
          <span className="sep">·</span>
          <span>失败 {facts.failed}</span>
          <span className="sep">·</span>
          <span>已停止 {facts.cancelled}</span>
        </>
      }
      onClose={onClose}
      foot={<><span>进程内读数 · 重启即空</span><button className="go" onClick={() => { void panel.reload({ silent: true }) }}>刷新</button></>}
    >
      {actionError === null ? null : (
        <div className="tp-banner err"><span>⚠</span><span>{actionError}</span><button onClick={() => { setActionError(null) }}>知道了</button></div>
      )}
      {panel.agents.length === 0 ? <div className="tp-empty">没有子智能体在跑，也没有历史记录。</div> : null}
      {panel.agents.map((agent) => {
        const running = agent.taskStatus === 'running'
        const started = Date.parse(agent.startedAt)
        const elapsed = running && Number.isFinite(started) ? now - started : agent.elapsedMs
        return (
          <div key={agent.agentId} className="tp-srow">
            <span className={`st-dot ${memberDot({ status: running ? 'running' : agent.taskStatus === 'failed' ? 'failed' : agent.taskStatus === 'completed' ? 'idle' : 'idle' })}`} />
            <div className="tp-s-main">
              <div className="tp-s-title">
                <span className="tp-kind">subagent</span>
                <span className="nm" title={agentTitle(agent)}>{agentTitle(agent)}</span>
              </div>
              <div className="tp-s-sub" title={agentSubline(agent)}>{agentSubline(agent)}</div>
            </div>
            <div className="tp-s-right">
              <span className={`tp-s-status${running ? ' run' : agent.taskStatus === 'failed' ? ' fail' : agent.taskStatus === 'completed' ? ' done' : ''}`}>{agent.statusText}</span>
              <span className={`tp-s-time${running ? ' run' : ''}`}>{formatElapsed(elapsed)}</span>
              {running ? (
                <button className="tp-stop-btn" title="停止这只子智能体" aria-label={`停止 ${agentTitle(agent)}`} disabled={stopping !== null} onClick={() => { void 停止(agent) }}>
                  {stopping === agent.agentId ? '◌' : '■'}
                </button>
              ) : null}
            </div>
          </div>
        )
      })}
    </Popover>
  )
}

function JobsPanel({ panel, onClose }: { readonly panel: TaskPanelsState; readonly onClose: () => void }): React.JSX.Element {
  const [showFinished, setShowFinished] = useState(false)
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set())
  const [stopping, setStopping] = useState<string | null>(null)
  const [clearing, setClearing] = useState(false)
  const [actionError, setActionError] = useState<string | null>(null)
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const id = setInterval(() => { setNow(Date.now()) }, 1000)
    return () => { clearInterval(id) }
  }, [])
  const facts = jobFacts(panel.jobs)
  const 可见 = showFinished ? panel.jobs : panel.jobs.filter((job) => job.taskStatus === 'running')
  const 展开 = (id: string): void => {
    setExpanded((current) => {
      const next = new Set(current)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }
  const 停止 = async (job: BackgroundTaskData): Promise<void> => {
    setActionError(null)
    setStopping(job.taskId)
    try {
      await stopBackgroundTask(job.taskId)
    } catch (cause) {
      setActionError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setStopping(null)
      await panel.reload({ silent: true })
    }
  }
  const 清空 = async (): Promise<void> => {
    setActionError(null)
    setClearing(true)
    try {
      await clearFinishedTasks()
    } catch (cause) {
      setActionError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setClearing(false)
      await panel.reload({ silent: true })
    }
  }
  return (
    <Popover
      title="后台任务"
      facts={<><span>{facts.running} 个运行中</span><span className="sep">·</span><span>已结束 {facts.finished}</span></>}
      onClose={onClose}
      foot={
        <>
          <button className={showFinished ? 'on' : ''} onClick={() => { setShowFinished((value) => !value) }}>
            {showFinished ? '只看运行中' : `查看已结束 ${facts.finished}`}
          </button>
          <button className="go" disabled={facts.finished === 0 || clearing} title={facts.finished === 0 ? '没有已结束的任务' : '清掉已结束条目（运行中的不动）'} onClick={() => { void 清空() }}>
            {clearing ? '清空中…' : '清空'}
          </button>
        </>
      }
    >
      {actionError === null ? null : (
        <div className="tp-banner err"><span>⚠</span><span>{actionError}</span><button onClick={() => { setActionError(null) }}>知道了</button></div>
      )}
      {可见.length === 0 ? (
        <div className="tp-empty">{showFinished ? '没有后台任务。' : '没有正在运行的后台任务。'}</div>
      ) : null}
      {可见.map((job) => {
        const running = job.taskStatus === 'running'
        const started = Date.parse(job.startedAt)
        const elapsed = running && Number.isFinite(started) ? now - started : undefined
        const open = expanded.has(job.taskId)
        return (
          <div key={job.taskId} className="tp-jrow">
            <span className={`st-dot ${running ? 'run' : job.taskStatus === 'failed' ? 'fail' : job.taskStatus === 'completed' ? 'idle' : 'idle'}`} />
            <div className="tp-j-main">
              <div className="tp-j-cmd">
                <span className="tp-kind">bash</span>
                <span className="nm" title={commandLine(job.command)}>{commandLine(job.command)}</span>
              </div>
              <div className="tp-j-sub">
                <span>{job.taskId}</span>
                <span className="sep">·</span>
                <span>{running ? `已运行 ${formatElapsed(elapsed ?? 0)}` : job.statusText}</span>
                {job.exitCode === undefined ? null : (<><span className="sep">·</span><span>exit {job.exitCode}</span></>)}
                {job.truncated === true ? (<><span className="sep">·</span><span>输出被截断</span></>) : null}
              </div>
              {open ? <pre className="tp-out">{job.outputTail === '' ? '（无输出）' : job.outputTail}</pre> : null}
            </div>
            <div className="tp-s-right">
              <span className={`tp-s-status${running ? ' run' : job.taskStatus === 'failed' ? ' fail' : job.taskStatus === 'completed' ? ' done' : ''}`}>{job.statusText}</span>
              <button className="tp-caret-btn" title={open ? '收起输出' : '展开输出'} onClick={() => { 展开(job.taskId) }}>{open ? '▴' : '▾'}</button>
              {running ? (
                <button className="tp-stop-btn" title="停止这条后台任务" aria-label={`停止 ${job.taskId}`} disabled={stopping !== null} onClick={() => { void 停止(job) }}>
                  {stopping === job.taskId ? '◌' : '■'}
                </button>
              ) : null}
            </div>
          </div>
        )
      })}
    </Popover>
  )
}
