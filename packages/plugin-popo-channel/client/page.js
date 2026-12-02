/**
 * POPO 机器人通道 · 设置页（`settings.section`，`spec/plugin-client.md`）。
 *
 * 数据来源全部走宿主已有接缝，**没有新开写通道**：
 * - `GET /plugin-ui`：插件注册的设置行（secret 行只给 `configured`，不回显明文）；
 * - `POST /plugin-ui`：写一行（宿主转发到插件的 `set()`，配置原子落盘并重配通道）；
 * - `GET /plugin-data/popo-channel/status.json`：运行状态（阶段/连接/机器人 UID/会话数）。
 *
 * 页面只做「凭据表单 + 运行状态」两块（对照 dsh 的 POPO 页），通道本身在宿主进程里跑。
 */
export default {
  id: 'popo-channel-page',
  async apply({ slots, React, logger }) {
    const h = React.createElement
    const { useCallback, useEffect, useState } = React

    const 字段顺序 = ['app-key', 'app-secret', 'aes-key']
    const 显示名 = { 'app-key': 'App Key', 'app-secret': 'App Secret', 'aes-key': 'AES Key' }
    const 是凭据 = (id) => 字段顺序.some((suffix) => id.endsWith(suffix))

    async function 拉数据() {
      const [行响应, 状态响应] = await Promise.all([
        fetch('/plugin-ui'),
        fetch('/plugin-data/popo-channel/status.json'),
      ])
      if (!行响应.ok) throw new Error(`读取插件设置行失败：HTTP ${String(行响应.status)}`)
      if (!状态响应.ok) throw new Error(`读取运行状态失败：HTTP ${String(状态响应.status)}`)
      const 行数据 = await 行响应.json()
      const 状态 = await 状态响应.json()
      return { rows: 行数据.rows ?? [], status: 状态 }
    }

    function 收消息方式文本(transport) {
      if (transport === 'long-connection') return '长连接'
      if (transport === 'webhook') return 'HTTP 事件回调（未接）'
      return String(transport ?? '—')
    }

    function 连接文本(status) {
      const 阶段 = { disabled: '已关闭', unconfigured: '未配置', connecting: '连接中', connected: '已连接', reconnecting: '重连中', 'held-elsewhere': '让路（别的实例在收）', error: '异常' }
      return 阶段[status?.phase] ?? String(status?.phase ?? '—')
    }

    function PopoPage() {
      const [数据, set数据] = useState({ rows: [], status: null })
      const [草稿, set草稿] = useState({})
      const [提示, set提示] = useState(null)
      const [错误, set错误] = useState(null)
      const [忙, set忙] = useState(false)

      const 刷新 = useCallback(async () => {
        try {
          set数据(await 拉数据())
          set错误(null)
        } catch (cause) {
          set错误(cause instanceof Error ? cause.message : String(cause))
        }
      }, [])

      useEffect(() => { void 刷新() }, [刷新])

      const 凭据行 = 数据.rows.filter((row) => typeof row.id === 'string' && row.id.startsWith('popo-channel:') && 是凭据(row.id))
      const 按id = new Map(凭据行.map((row) => [row.id, row]))
      const 其它行 = 数据.rows.filter((row) => typeof row.id === 'string' && row.id.startsWith('popo-channel:') && !是凭据(row.id))

      const 保存行 = async (行, 值) => {
        try {
          set错误(null)
          const response = await fetch('/plugin-ui', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ id: 行.id, value: 值 }),
          })
          if (!response.ok) throw new Error((await response.json().catch(() => ({}))).error ?? `保存失败：HTTP ${String(response.status)}`)
          set草稿((current) => { const 下一个 = { ...current }; delete 下一个[行.id]; return 下一个 })
          await 刷新()
          set提示(`已保存：${行.label}`)
        } catch (cause) {
          set错误(cause instanceof Error ? cause.message : String(cause))
        }
      }

      const 保存 = async () => {
        set忙(true)
        set错误(null)
        set提示(null)
        try {
          let 改了 = 0
          for (const suffix of 字段顺序) {
            const 行 = 按id.get(`popo-channel:${suffix}`)
            if (行 === undefined) continue
            const 值 = 草稿[行.id]
            if (值 === undefined || 值 === '') continue // 留空 = 不修改（secret 尤其如此）
            const response = await fetch('/plugin-ui', {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify({ id: 行.id, value: 值 }),
            })
            if (!response.ok) throw new Error((await response.json().catch(() => ({}))).error ?? `保存失败：HTTP ${String(response.status)}`)
            改了 += 1
          }
          set草稿({})
          await 刷新()
          set提示(改了 === 0 ? '没有改动（留空字段不修改）' : `已保存 ${String(改了)} 项；凭据立即生效，通道自动重连`)
        } catch (cause) {
          set错误(cause instanceof Error ? cause.message : String(cause))
        } finally {
          set忙(false)
        }
      }

      // 与「通道设置」的行**同构**（2026-11-30 用户要求对齐）：
      // 标签行 = 粗体名 + 行 id；下面一行 flex 包住输入框。
      // 为什么不能直接把 input 放进纵向 flex：`.plug-input { flex: 1 }` 在纵向容器里会把输入框**拉高**，
      // 于是凭据三行看起来比下面的控件高一截——这是截图上不一致的真实原因。
      const 字段 = (suffix) => {
        const 行 = 按id.get(`popo-channel:${suffix}`)
        if (行 === undefined) return null
        const secret = 行.kind === 'secret'
        const 已设置 = 行.configured === true
        return h('div', { key: suffix, style: { display: 'flex', flexDirection: 'column', gap: '5px' } },
          h('div', { style: { display: 'flex', alignItems: 'center', gap: '8px' } },
            h('b', { style: { fontSize: '12.5px', fontWeight: 500 } }, 显示名[suffix]),
            h('code', { style: { fontSize: '10.5px', color: 'var(--text-3)' } }, `popo-channel:${suffix}`),
          ),
          h('div', { style: { display: 'flex', alignItems: 'center', gap: '8px' } },
            h('input', {
              className: 'plug-input',
              type: secret ? 'password' : 'text',
              value: 草稿[行.id] ?? (secret ? '' : (行.value ?? '')),
              placeholder: secret && 已设置 ? '已设置（留空不修改）' : (secret ? '未设置' : ''),
              autoComplete: 'off',
              onChange: (event) => { set草稿((current) => ({ ...current, [行.id]: event.target.value })) },
            }),
          ),
        )
      }

      const 状态 = 数据.status
      const 状态行 = [
        ['收消息方式', 收消息方式文本(状态?.transport)],
        ['连接', `${连接文本(状态)}${状态?.note ? ` · ${状态.note}` : ''}`],
        ['机器人 UID', 状态?.connection?.robotUid || '—'],
        ['大罗服务', 状态?.config?.daluoBaseUrl ?? '—'],
        ['会话数', String(状态?.chats?.length ?? 0)],
        ['待应答', String(状态?.pending ?? 0)],
      ]

      return h('div', { style: { display: 'flex', flexDirection: 'column', gap: '12px' } },
        h('div', { className: 'set-title' },
          h('h2', null, 'POPO 机器人通道'),
          h('span', { className: 'muted' }, '凭据保存后立即生效（volatile），插件不重载、会话不断开'),
        ),
        错误 === null ? null : h('div', { className: 'err-bar' }, h('span', { className: 'warn' }, '⚠'), h('span', { className: 'grow' }, 错误)),
        提示 === null ? null : h('div', { className: 'save-bar' }, h('span', null, '✓'), h('span', { className: 'grow' }, 提示), h('button', { className: 'btn', onClick: () => { set提示(null) } }, '知道了')),
        h('div', { className: 'card' },
          h('h3', null, '凭据'),
          凭据行.length === 0 ? h('div', { className: 'sub' }, '插件没有注册凭据行（装配未完成？）') : null,
          h('div', { style: { display: 'flex', flexDirection: 'column', gap: '10px' } }, ...字段顺序.map(字段)),
          h('div', { style: { marginTop: '10px' } },
            h('button', { className: 'btn primary', disabled: 忙, onClick: () => { void 保存() } }, 忙 ? '保存中…' : '保存'),
          ),
          h('div', { className: 'sub', style: { marginTop: '8px' } }, '写入位置：<userConfigDir>/popo-channel.json（原子写 0600）；密钥只显示「已设置」不回显明文。'),
        ),
        h('div', { className: 'card' },
          h('h3', null, '通道设置'),
          h('div', { className: 'sub', style: { marginBottom: '8px' } }, '其余设置行由插件注册、宿主渲染；改动立即生效（配置原子写 0600）。'),
          h('div', { style: { display: 'flex', flexDirection: 'column', gap: '10px' } },
            ...其它行.map((行) => h('div', { key: 行.id, style: { display: 'flex', flexDirection: 'column', gap: '5px' } },
              h('div', { style: { display: 'flex', alignItems: 'center', gap: '8px' } },
                h('b', { style: { fontSize: '12.5px', fontWeight: 500 } }, 行.label),
                h('code', { style: { fontSize: '10.5px', color: 'var(--text-3)' } }, 行.id),
              ),
              行.note === undefined ? null : h('div', { style: { fontSize: '11px', color: 'var(--text-3)', lineHeight: 1.5 } }, 行.note),
              h('div', { style: { display: 'flex', alignItems: 'center', gap: '8px' } },
                行.kind === 'toggle'
                  ? h('button', { className: 行.value === true ? 'plug-switch on' : 'plug-switch', role: 'switch', 'aria-checked': 行.value === true, onClick: () => { void 保存行(行, 行.value !== true) } }, h('span', { 'aria-hidden': 'true' }))
                  : 行.kind === 'select'
                    ? h('select', { className: 'plug-select', value: typeof 行.value === 'string' ? 行.value : '', onChange: (event) => { void 保存行(行, event.target.value) } },
                        ...(行.options ?? []).map((选项) => h('option', { key: 选项.value, value: 选项.value }, 选项.label)))
                    : h('input', {
                        className: 'plug-input',
                        type: 行.kind === 'secret' ? 'password' : 'text',
                        value: 草稿[行.id] ?? (行.kind === 'secret' ? '' : (行.value ?? '')),
                        placeholder: 行.kind === 'secret' ? (行.configured === true ? '已设置（留空不修改）' : '未设置') : '',
                        onChange: (event) => { set草稿((current) => ({ ...current, [行.id]: event.target.value })) },
                      }),
                行.kind === 'toggle' || 行.kind === 'select'
                  ? null
                  : h('button', { className: 'btn', disabled: 忙, onClick: () => { void 保存行(行, 草稿[行.id] ?? '') } }, '保存'),
              ),
            )),
          ),
        ),
        h('div', { className: 'card' },
          h('h3', null, '运行状态'),
          h('div', { style: { display: 'flex', flexDirection: 'column' } },
            ...状态行.map(([标签, 值], index) => h('div', {
              key: 标签,
              style: {
                display: 'flex', gap: '12px', padding: '9px 0',
                borderTop: index === 0 ? 'none' : '1px solid var(--border)',
              },
            },
              h('span', { style: { width: '92px', flex: '0 0 92px', color: 'var(--text-3)', fontSize: '12.5px' } }, 标签),
              h('span', { style: { fontSize: '13px', wordBreak: 'break-all' } }, 值),
            )),
          ),
        ),
      )
    }

    const 取消注册 = slots.register({ slot: 'settings.section', id: 'popo-channel', order: 5, title: 'POPO 机器人通道', forPlugin: 'popo-channel' }, PopoPage)
    logger.info?.('POPO 设置页已注册')
    return () => {
      try {
        取消注册()
      } catch {
        // 已卸载
      }
    }
  },
}
