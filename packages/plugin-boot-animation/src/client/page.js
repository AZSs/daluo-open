/**
 * 启动动画 · 设置分区页（`settings.section`，`spec/plugin-client.md`）。
 *
 * 数据/写入全部走宿主既有接缝，不新开通道：
 * - 读：`GET /plugin-ui`（本插件的设置行，含每个片段的开关）+ `GET /plugin-data/boot-animation/boot.json`
 *   （clips 清单 + 当前设置）；
 * - 写：`POST /plugin-ui`（宿主转发到插件行的 set()，配置原子写 0600）。
 * 页面额外给两件「看得见」的能力：**片段悬停预览**（同源 video）与**试播**（一次性覆盖层），
 * 以及**验证素材**（HEAD 每个片段 URL）。
 */
export default {
  id: 'boot-animation-page',
  async apply({ slots, React, logger }) {
    const h = React.createElement
    const { useState, useEffect, useRef } = React

    async function 拉数据() {
      const [行响应, boot响应] = await Promise.all([
        fetch('/plugin-ui'),
        fetch('/plugin-data/boot-animation/boot.json'),
      ])
      if (!行响应.ok) throw new Error(`读取设置行失败：HTTP ${String(行响应.status)}`)
      if (!boot响应.ok) throw new Error(`读取启动动画清单失败：HTTP ${String(boot响应.status)}`)
      const 行数据 = await 行响应.json()
      const boot = await boot响应.json()
      return {
        rows: (行数据.rows ?? []).filter((row) => typeof row.id === 'string' && row.id.startsWith('boot-animation:')),
        boot,
      }
    }

    function 档名(name) {
      return name.replace(/^boot-animation:/, '')
    }

    /** 一次性试播覆盖层（与真启动动画同源视频；播完/点击/超时都清掉）。 */
    function 试播(clip, fadeMs) {
      const 层 = document.createElement('div')
      Object.assign(层.style, {
        position: 'fixed', inset: '0', zIndex: '2147483000', background: '#000',
        display: 'flex', alignItems: 'center', justifyContent: 'center',
        transition: `opacity ${String(fadeMs)}ms ease`,
      })
      const 视频 = document.createElement('video')
      视频.src = clip.src
      视频.muted = true
      视频.autoplay = true
      视频.playsInline = true
      Object.assign(视频.style, { maxWidth: '100%', maxHeight: '100%' })
      const 清理 = () => {
        层.style.opacity = '0'
        window.setTimeout(() => { 视频.pause(); 层.remove() }, fadeMs)
      }
      层.appendChild(视频)
      层.addEventListener('click', 清理)
      document.body.appendChild(层)
      window.setTimeout(清理, Math.max(1500, fadeMs * 2))
    }

    function BootPage() {
      const [数据, set数据] = useState({ rows: [], boot: null })
      const [提示, set提示] = useState(null)
      const [错误, set错误] = useState(null)
      const [忙, set忙] = useState(false)
      const 视频表 = useRef(new Map())

      const 刷新 = async () => {
        try {
          set数据(await 拉数据())
          set错误(null)
        } catch (cause) {
          set错误(cause instanceof Error ? cause.message : String(cause))
        }
      }
      useEffect(() => { void 刷新() }, [])

      const byId = new Map(数据.rows.map((row) => [row.id, row]))
      const 片段 = 数据.boot?.clips ?? []
      const 固定行 = 数据.rows.filter((row) => !row.id.includes(':clip:'))

      const 保存 = async (row, value) => {
        if (忙) return
        set忙(true)
        set错误(null)
        try {
          const response = await fetch('/plugin-ui', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ id: row.id, value }),
          })
          if (!response.ok) throw new Error((await response.json().catch(() => ({}))).error ?? `保存失败：HTTP ${String(response.status)}`)
          await 刷新()
          set提示(`已保存：${row.label}`)
        } catch (cause) {
          set错误(cause instanceof Error ? cause.message : String(cause))
        } finally {
          set忙(false)
        }
      }

      const 控件 = (row) => {
        if (row.kind === 'select') {
          return h('select', {
            className: 'plug-select',
            value: typeof row.value === 'string' ? row.value : '',
            disabled: 忙,
            onChange: (event) => { void 保存(row, event.target.value) },
          }, ...(row.options ?? []).map((option) => h('option', { key: option.value, value: option.value }, option.label)))
        }
        return h('button', {
          className: row.value === true ? 'plug-switch on' : 'plug-switch',
          role: 'switch',
          'aria-checked': row.value === true,
          'aria-label': row.label,
          disabled: 忙,
          onClick: () => { void 保存(row, row.value !== true) },
        }, h('span', { 'aria-hidden': 'true' }))
      }

      const 验证素材 = async () => {
        set提示('正在验证素材…')
        let 好 = 0
        const 坏 = []
        for (const clip of 片段) {
          try {
            const response = await fetch(clip.src, { method: 'HEAD' })
            if (response.ok) 好 += 1
            else 坏.push(`${clip.name}（HTTP ${String(response.status)}）`)
          } catch {
            坏.push(`${clip.name}（请求失败）`)
          }
        }
        set提示(坏.length === 0 ? `素材完整：${String(好)} 个片段都可读` : `素材有问题：${坏.join('、')}`)
      }

      const 片段卡 = (clip) => {
        const 行 = byId.get(`boot-animation:clip:${clip.name}`)
        const 启用 = 行 === undefined ? true : 行.value === true
        return h('div', {
          key: clip.name,
          style: { border: '1px solid var(--border)', borderRadius: '12px', overflow: 'hidden', background: 'var(--panel)', opacity: 启用 ? 1 : 0.55 },
        },
          h('video', {
            src: clip.src,
            muted: true,
            loop: true,
            preload: 'metadata',
            playsInline: true,
            style: { width: '100%', height: '120px', objectFit: 'cover', background: '#000', display: 'block' },
            onMouseEnter: (event) => { const v = event.currentTarget; 视频表.current.set(clip.name, v); void v.play().catch(() => undefined) },
            onMouseLeave: (event) => { event.currentTarget.pause() },
          }),
          h('div', { style: { padding: '9px 10px', display: 'flex', flexDirection: 'column', gap: '6px' } },
            h('div', { style: { display: 'flex', alignItems: 'center', gap: '8px' } },
              h('b', { style: { fontSize: '12.5px' } }, clip.name),
              h('span', { style: { flex: 1 } }),
              行 === undefined ? null : 控件(行),
            ),
            h('div', { style: { display: 'flex', gap: '8px' } },
              h('button', { className: 'btn', onClick: () => { 试播(clip, 数据.boot?.settings?.fadeMs ?? 2000) } }, '试播'),
            ),
          ),
        )
      }

      return h('div', { style: { display: 'flex', flexDirection: 'column', gap: '12px' } },
        h('div', { className: 'set-title' },
          h('h2', null, '启动动画'),
          h('span', { className: 'muted' }, '首屏覆盖层 · 片段随机/片尾交叉溶解；这里改设置，下次刷新页面生效'),
        ),
        错误 === null ? null : h('div', { className: 'err-bar' }, h('span', { className: 'warn' }, '⚠'), h('span', { className: 'grow' }, 错误), h('button', { className: 'btn', onClick: () => { void 刷新() } }, '重试')),
        提示 === null ? null : h('div', { className: 'save-bar' }, h('span', null, '✓'), h('span', { className: 'grow' }, 提示), h('button', { className: 'btn', onClick: () => { set提示(null) } }, '知道了')),
        h('div', { className: 'card' },
          h('h3', null, '行为'),
          h('div', { style: { display: 'flex', flexDirection: 'column', gap: '10px' } },
            ...固定行.map((row) => h('div', { key: row.id, style: { display: 'flex', flexDirection: 'column', gap: '4px' } },
              h('div', { style: { display: 'flex', alignItems: 'center', gap: '10px' } },
                h('b', { style: { fontSize: '12.5px', fontWeight: 500 } }, row.label),
                h('code', { style: { fontSize: '10.5px', color: 'var(--text-3)' } }, 档名(row.id)),
                h('span', { style: { flex: 1 } }),
                控件(row),
              ),
              row.note === undefined ? null : h('div', { style: { fontSize: '11px', color: 'var(--text-3)', lineHeight: 1.5 } }, row.note),
            )),
          ),
        ),
        h('div', { className: 'card' },
          h('h3', null, `片段（${String(片段.length)}）`),
          h('div', { className: 'sub', style: { marginBottom: '8px' } }, '悬停预览；关掉的片段不参与随机；「试播」只在本页放一次、不落盘。'),
          片段.length === 0
            ? h('div', { className: 'plug-empty' }, '素材目录里没有可用片段（插件设置行的 note 里有路径）。')
            : h('div', { style: { display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(180px, 1fr))', gap: '10px' } }, ...片段.map(片段卡)),
        ),
        h('div', { style: { display: 'flex', gap: '8px' } },
          h('button', { className: 'btn', onClick: () => { void 验证素材() } }, '验证素材'),
          h('button', { className: 'btn', onClick: () => { void 刷新() } }, '刷新'),
        ),
      )
    }

    const 取消注册 = slots.register({ slot: 'settings.section', id: 'boot-animation', order: 15, title: '启动动画', forPlugin: 'boot-animation' }, BootPage)
    logger.info?.('启动动画设置页已注册')
    return () => {
      try {
        取消注册()
      } catch {
        // 已卸载
      }
    }
  },
}
