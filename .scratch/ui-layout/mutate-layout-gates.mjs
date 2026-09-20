// 变异验证：本轮三处布局改动的判据都要能被违反样本打红。
import { readFileSync, writeFileSync } from 'node:fs'
import { execSync } from 'node:child_process'

const UI = 'packages/server/src/ui.ts'
const 原 = readFileSync(UI, 'utf8')

/**
 * **锚点必须唯一命中**（2026-09-20 加）：`replace` 只换第一处，锚点若不唯一，
 * 变异可能改到别处、判据却「没红」——那会被读成「这条判据不灵」，把工具自身的毛病
 * 算在被测对象头上。宁可当场炸。
 */
const 换 = (找, 换为) => (s) => {
  const n = s.split(找).length - 1
  if (n !== 1) throw new Error(`锚点必须唯一命中，实际 ${n} 次：${找.slice(0, 70)}`)
  return s.replace(找, 换为)
}

const 变异 = [
  { 名: '①摘要改回 dsh 的右对齐', 改: 换('text-align:left;padding-left:10px;', 'text-align:right;') },
  { 名: '②短会话贴底拿掉（首个孩子不吃 auto）', 改: 换('#stream > :first-child{margin-top:auto}', '') },
  { 名: '③改用 justify-content:flex-end（溢出滚不回去的写法）', 改: 换('#stream > :first-child{margin-top:auto}', '#stream{justify-content:flex-end}') },
  { 名: '④气泡 min-width 拿掉（单字符又变圆形徽章）', 改: 换('padding:10px 16px;min-width:4.5em;', 'padding:10px 16px;') },
  // ⑤ 2026-09-20（决策 65）：消息列居中全靠容器那对对称内边距——去掉它就退回「消息左贴流区左缘」。
  { 名: '⑤消息列居中的内边距去掉（退回消息左贴 + 右侧空一片）', 改: 换('padding:1rem max(32px, calc((100% - var(--daluo-chat-content-width)) / 2))', 'padding:1rem') },

  // ── 2026-09-20 决策 66（按 dsh 真源对齐组件度量）的 15 条，逐条配一个违规样本 ──────────────
  { 名: '⑥消息节奏退回 8px（把 dsh 的特例当默认）', 改: 换('display:flex;flex-direction:column;gap:16px}', 'display:flex;flex-direction:column;gap:8px}') },
  { 名: '⑦会话列横向下限退回 max(0px,…)（窄视口正文贴边）', 改: 换('max(32px, calc((100% - var(--daluo-chat-content-width)) / 2))', 'max(0px, calc((100% - var(--daluo-chat-content-width)) / 2))') },
  { 名: '⑧代码块退回 6px 圆角 + 一圈 1px 描边', 改: 换('.md .codeblock{margin:16px 0;border-radius:12px;background:var(--daluo-alias-markdown-code-block);overflow:hidden}', '.md .codeblock{margin:16px 0;border:1px solid var(--line);border-radius:6px;background:var(--daluo-alias-markdown-code-block);overflow:hidden}') },
  { 名: '⑨代码块语言条内边距退回 .15rem .6rem（压扁）', 改: 换('padding:9px 14px;border-bottom', 'padding:.15rem .6rem;border-bottom') },
  // ⑩ 的锚点带上 `;padding:16px` 与收尾 `}`——2026-09-20 决策 68 把 `.dbody`/`.taskout` 也换成了
  // `font:var(--daluo-font-markdown-code-block);white-space:pre…`（`pre` 是 `pre-wrap` 的前缀），
  // 光靠那半条声明会命中三处，唯一性守卫当场拦下。
  { 名: '⑩代码块内容字号退回 12px/1.55 等宽', 改: 换('font:var(--daluo-font-markdown-code-block);white-space:pre}', 'font:12px/1.55 var(--daluo-font-family-code);white-space:pre}') },
  { 名: '⑪工具行退回 12px 等宽（字号小一档 + 字体族分家）', 改: 换('font-size:var(--daluo-content-font-size-secondary,13px);line-height:calc(24px + var(--daluo-content-font-delta,0px));color:var(--muted);border-radius:6px}', 'font:12px var(--daluo-font-family-code);color:var(--muted);border-radius:4px}') },
  { 名: '⑫输入框退回 52px 下限 / 192px 上限', 改: 换('min-height:36px;max-height:336px', 'min-height:52px;max-height:12rem') },
  { 名: '⑬hero 的 52px 两行下限拿掉', 改: 换('section[data-hero="1"] textarea{min-height:52px}', '') },
  // ⑭ 的锚点带上前缀 `padding-left:14px;`——2026-09-20 本轮把 `.sysline` 的竖线也改成
  // `border-left:2px solid var(--daluo-alias-label-caption)`（同一套语言），光靠那条声明会命中两处，
  // 唯一性守卫当场把它拦了下来（这正是守卫存在的理由）。
  { 名: '⑭引用条退回 3px + 边框灰', 改: 换('padding-left:14px;border-left:2px solid var(--daluo-alias-label-caption)', 'padding-left:14px;border-left:3px solid var(--line)') },
  { 名: '⑮分隔线退回 1px 实线', 改: 换('.md hr{border:none;height:0.5px;margin:32px 0;background:var(--daluo-alias-border-l2)}', '.md hr{border:0;border-top:1px solid var(--line);margin:32px 0}') },
  { 名: '⑯行内码退回 1px / 4px 圆角 / --soft 底', 改: 换('background:var(--daluo-alias-markdown-inline-code);border:0.5px solid var(--daluo-alias-border-l1);border-radius:6px', 'background:var(--soft);border:1px solid var(--line);border-radius:4px') },
  { 名: '⑰底部设置入口退回 36px/8px/7px 8px', 改: 换('height:42px;padding:0 10px 0 8px;box-sizing:border-box;border:none;border-radius:12px', 'min-height:36px;padding:7px 8px;border:none;border-radius:8px') },
  { 名: '⑱设置面板头上内边距退回 14px', 改: 换('padding:20px 14px 8px 10px', 'padding:14px 14px 8px 10px') },
  { 名: '⑲设置行分隔线退回 border-l1（淡一档）', 改: 换('padding:16px 0;border-bottom:0.5px solid var(--daluo-alias-border-l2)', 'padding:16px 0;border-bottom:0.5px solid var(--daluo-alias-border-l1)') },
  { 名: '⑳模型座位退回写死 260px', 改: 换('max-width:220px;max-width:min(360px,45cqw)', 'max-width:260px') },
  { 名: '㉑芯片的尺寸容器拿掉（45cqw 会落到视口上）', 改: 换('min-width:0;container-type:inline-size}', 'min-width:0}') },

  // ── 2026-09-20 第二轮样式对齐（决策 67：菜单族 / 模型菜单 / 推理正文 / 终端 / 抬升面滚动条）────────
  // 触发：用户「你看看还有什么其他功能的样式是不是也不对，比如什么设置探查滚之内的」。
  { 名: '㉒菜单圆角退回 10px', 改: 换('min-width:13rem;padding:4px;background:var(--daluo-specific-menu);border:0;border-radius:20px;', 'min-width:13rem;padding:4px;background:var(--daluo-specific-menu);border:0;border-radius:10px;') },
  { 名: '㉓菜单又画回实体 0.5px l3 描边（与柔光描边叠成双线）', 改: 换('min-width:13rem;padding:4px;background:var(--daluo-specific-menu);border:0;', 'min-width:13rem;padding:4px;background:var(--daluo-specific-menu);border:0.5px solid var(--daluo-alias-border-l3);') },
  // ㉔ 锚点必须带 `.setpanel` 自己的专有前缀：光靠「box-shadow + 两个 scrollbar 变量」这一串
  // 会在本轮之后命中 **5 处**（菜单族也都长这样）——唯一性守卫当场拦下。
  { 名: '㉔设置面板的滚动条重绑拿掉（暗色下拇指比参考深一档）', 改: 换('width:800px;height:min(800px,calc(var(--ui-vh) - 48px));max-width:calc(var(--ui-vw) - 48px);border-radius:32px;overflow:hidden;background:var(--daluo-alias-bg-layer-2);box-shadow:var(--daluo-elevation-prominent);--daluo-scrollbar-thumb:var(--daluo-alias-scrollbar-bg-l2);--daluo-scrollbar-thumb-hover:var(--daluo-alias-scrollbar-hover-l2)}', 'width:800px;height:min(800px,calc(var(--ui-vh) - 48px));max-width:calc(var(--ui-vw) - 48px);border-radius:32px;overflow:hidden;background:var(--daluo-alias-bg-layer-2);box-shadow:var(--daluo-elevation-prominent)}') },
  { 名: '㉕模型列表行退回 30px / 圆角 7px / 13px', 改: 换('min-height:38px;padding:6px 8px;border:0;border-radius:10px', 'min-height:30px;padding:0 8px;border:0;border-radius:7px') },
  { 名: '㉖模型分组标题的 sticky 拿掉（长列表里滚走）', 改: 换('position:sticky;top:0;z-index:1;display:flex;align-items:center;gap:6px;padding:5px 8px 3px', 'display:flex;align-items:center;gap:6px;padding:5px 8px 3px') },
  { 名: '㉗推理正文退回 12px 等宽（与正文分家）', 改: 换('padding:4px 0 4px calc(22px + var(--daluo-content-font-delta,0px));font-size:var(--daluo-content-font-size-secondary,13px)', 'font:12px/1.55 var(--daluo-font-family-code);padding:4px 0 4px calc(22px + var(--daluo-content-font-delta,0px));font-size:var(--daluo-content-font-size-secondary,13px)') },
  { 名: '㉘终端字号退回写死 12px', 改: 换('font-size:var(--daluo-font-markdown-code-block-font-size);line-height:22px', 'font-size:12px;line-height:22px') },
  { 名: '㉙右栏左缘退回 1px l2 + 旧 --bg', 改: 换('border-right:0;border-left:0.5px solid var(--daluo-alias-border-l4);background:var(--daluo-alias-bg-base)', 'border-right:0;border-left:1px solid var(--line);background:var(--bg,#fff)') },
  { 名: '㉚回底钮退回 1px 硬描边 + 硬阴影', 改: 换('right:1.2rem;bottom:1rem;border:0.5px solid var(--daluo-alias-border-l2);background:var(--daluo-alias-bg-layer-1)', 'right:1.2rem;bottom:1rem;border:1px solid var(--line);background:var(--bg,#fff)') },
  // ㉛ 2026-09-20 决策 68 换靶：旧锚点指的是模态卡的旧形状（`max-height:calc(var(--ui-vh) * 0.7)`），
  // 那一版已被 r24 + min(500px, vh−32px) 取代 ⇒ 锚点失配（守卫报 0 次）。现在这条打的是**同一个规则的
  // 另一个违规面**：头再画一条线，与路径行底下那条 0.5px l3 叠成双线（dsh 的 header 只有一条）。
  { 名: '㉛模态头多画一条 1px 硬线（与路径行底下那条叠成双线）', 改: 换('.modal .phead{display:flex;align-items:center;justify-content:space-between;gap:8px;min-height:28px;padding:16px 14px 0 24px}', '.modal .phead{display:flex;align-items:center;justify-content:space-between;gap:8px;min-height:28px;padding:16px 14px 0 24px;border-bottom:1px solid var(--line)}') },
  { 名: '㉜系统行竖线退回 3px 边框灰', 改: 换('max-width:52rem;border-left:2px solid var(--daluo-alias-label-caption)', 'max-width:52rem;border-left:3px solid var(--line)') },
  { 名: '㉝会话行菜单的行退回 12px / 圆角 6px', 改: 换('.sessmenu button{display:flex;align-items:center;gap:8px;width:100%;min-height:40px;padding:8px 10px;border:0;border-radius:10px;background:none;color:var(--daluo-alias-label-primary);cursor:pointer;text-align:left;font-size:14px;line-height:22px}', '.sessmenu button{border:0;background:none;color:var(--fg);cursor:pointer;text-align:left;font-size:12px;padding:.25rem .45rem;border-radius:6px}') },
  { 名: '㉞追问条退回 --warn 描边（用了非 warn-secondary 的档）', 改: 换('border-top:1px solid var(--daluo-alias-state-warn-secondary)', 'border-top:1px solid var(--warn)') },
  { 名: '㉟语言条分隔线退回 1px', 改: 换('padding:9px 14px;border-bottom:0.5px solid var(--daluo-alias-border-l2)', 'padding:9px 14px;border-bottom:1px solid var(--line)') },

  // ── 2026-09-20 决策 68：内容列宽改成**运行时发布的 px**（治 `%` 逐元素重解析，见审计 §8）──────────
  { 名: '㊱列宽发布不挂在形态一处（形态变了列宽不重算）', 改: 换('    publishColumnWidth()\n', '') },
  { 名: '㊲列宽发布丢 px 单位（裸数字进 calc，整条内边距作废）', 改: 换("setProperty('--daluo-chat-content-width', cw + 'px')", "setProperty('--daluo-chat-content-width', String(cw))") },
  { 名: '㊳列宽公式退回 0.5（与 CSS 的 64% 不是同一条）', 改: 换('Math.max(680, Math.min(920, avail * 0.64))', 'Math.max(680, Math.min(920, avail * 0.5))') },

  // ── 2026-09-20 决策 68 第二批：模态内部行走 / 工具组头 / 细枝归族 ────────────────────────────
  { 名: '㊴模态卡退回 r20 + 1px 硬描边（与菜单混族，dsh Modal .dialog 是 r24）', 改: 换('.modal .box{width:min(680px,calc(var(--ui-vw) * 0.92));max-height:min(500px,calc(var(--ui-vh) - 32px));display:flex;flex-direction:column;background:var(--daluo-alias-bg-layer-2);border:0;border-radius:24px;', '.modal .box{width:32rem;max-width:calc(var(--ui-vw) * 0.92);max-height:calc(var(--ui-vh) * 0.7);display:flex;flex-direction:column;background:var(--daluo-alias-bg-layer-2);border:1px solid var(--line);border-radius:20px;') },
  { 名: '㊵目录行退回 12px 等宽 + 块式行（.row 是 28px/flex/13-500）', 改: 换('.modal .prow{width:100%;flex:none;display:flex;align-items:center;gap:4px;height:28px;padding:4px;border:0;border-radius:6px;background:none;text-align:left;cursor:pointer;font-size:13px;line-height:20px;font-weight:500;color:var(--daluo-alias-label-primary)}', '.modal .prow{display:block;width:100%;text-align:left;border:0;background:none;padding:.3rem .5rem;border-radius:6px;cursor:pointer;font:12px var(--daluo-font-family-code);color:var(--fg)}') },
  { 名: '㊶路径行退回 11px 等宽 muted（.crumb 是 13-20-500 tertiary）', 改: 换('min-height:24px;padding:8px 14px 8px 24px;border-bottom:0.5px solid var(--daluo-alias-border-l3);font-size:13px;line-height:20px;font-weight:500;color:var(--daluo-alias-label-tertiary)', 'font:11px var(--daluo-font-family-code);color:var(--muted);padding:.3rem .6rem;border-bottom:1px solid var(--line)') },
  { 名: '㊷工具组头退回 1px 虚线框 + 12px 等宽（dsh 是一条发丝线 + 14/24 正文）', 改: 换('.tgroup-head{box-sizing:border-box;display:flex;align-items:center;width:100%;min-width:0;height:33px;padding:0 0 8px;border:0;border-bottom:0.5px solid var(--daluo-alias-border-l2);background:none;color:var(--daluo-alias-label-secondary);cursor:pointer;text-align:left;font-size:14px;line-height:24px}', '.tgroup-head{display:flex;gap:.35rem;align-items:baseline;border:1px dashed var(--line);background:none;color:var(--muted);border-radius:6px;padding:.15rem .5rem;cursor:pointer;font:12px var(--daluo-font-family-code);width:100%;text-align:left}') },
  { 名: '㊸芯片退回 999px 胶囊 + 12px 等宽（.select 是无边框 r8 13-500）', 改: 换('button.chip{display:inline-flex;align-items:center;max-width:24rem;height:28px;padding:0 8px;border:0;border-radius:8px;background:var(--daluo-specific-selector);color:var(--daluo-alias-label-secondary);cursor:pointer;font-size:var(--daluo-content-font-size-secondary,13px);line-height:calc(20px + var(--daluo-content-font-delta-secondary,0px));font-weight:500;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}', 'button.chip{background:var(--daluo-specific-selector);border:1px solid var(--line);border-radius:999px;corner-shape:round;padding:.05rem .5rem;font:12px var(--daluo-font-family-code);color:var(--muted);cursor:pointer;max-width:24rem;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}') },
  { 名: '㊹导轨当前格退回「加高 + 强调色」（dsh 是**加宽**到 20px + label-primary）', 改: 换('.railmark[aria-current="true"]{background:var(--daluo-alias-label-primary);width:20px}', '.railmark[aria-current="true"]{background:var(--accent);height:4px}') },
  { 名: '㊺归档徽章退回 1px 描边 + 999px 胶囊（脱离本页徽章族）', 改: 换('.badge-archived{flex:none;padding:0 5px;border:0.5px solid var(--daluo-alias-border-l1);border-radius:5px;font-size:11px;line-height:17px;color:var(--daluo-alias-label-tertiary);margin-left:4px}', '.badge-archived{font:10px var(--daluo-font-family-code);color:var(--muted);border:1px solid var(--line);border-radius:999px;corner-shape:round;padding:0 .3rem;margin-left:.3rem}') },
  { 名: '㊻重命名输入框退回 1px 强调蓝 + r6 + 硬编码 #fff 底', 改: 换('padding:0 2px;border:0.5px solid var(--daluo-alias-border-l4);border-radius:4px;background:var(--daluo-alias-button-elevated-fill)', 'font-size:13px;padding:.15rem .3rem;border:1px solid var(--accent);border-radius:6px;background:var(--bg,#fff)') },

  // ── 2026-09-20 决策 68 第三批：文件/差异面的逐值核 ─────────────────────────────────────────
  { 名: '㊼文件过滤框退回 1px l1（dsh Browser .address 是 0.5px l2 + xxs-12）', 改: 换('border:0.5px solid var(--daluo-alias-border-l2);border-radius:6px;background:var(--daluo-alias-bg-layer-1);color:var(--daluo-alias-label-primary);font:var(--daluo-font-xxs-12)}', 'border:1px solid var(--daluo-alias-border-l1);border-radius:6px;background:var(--daluo-alias-bg-layer-1);color:var(--daluo-alias-label-primary);font-size:12px}') },
  { 名: '㊽「既非文件也非目录」的行退回整行 opacity（dsh .other 是颜色降级）', 改: 换('.frow.other{color:var(--daluo-alias-label-tertiary);cursor:default}', '.frow.other{cursor:default;opacity:.6}') },
  { 名: '㊾差异体字号退回写死 12px/20px（与它自己的 code 底不是一个族）', 改: 换('.dbody{flex:1;min-height:0;overflow:auto;margin:0;padding:8px 0;background:var(--daluo-alias-markdown-code-block);font:var(--daluo-font-markdown-code-block);', '.dbody{flex:1;min-height:0;overflow:auto;margin:0;padding:8px 0;background:var(--daluo-alias-markdown-code-block);font-family:var(--daluo-font-family-code);font-size:12px;line-height:20px;') },

  // ── 2026-09-20 第四轮（客户走查）：排队键溢出 / 顶栏文件名 / 权限档标识 / 右栏页签名 ──────────
  // （圈号到 ㊾ 为止，51 起用普通数字）
  { 名: '51 发送键忙时箭头没藏（与「排队」在 grid 里叠成两行，34px 高装不下 ⇒ 文字被卡片下沿切掉）', 改: 换('button.primary.busy svg{display:none}', 'button.primary.busy svg{display:inline}') },
  { 名: '52 顶栏标题不回填（分组路漏调 syncTopTitle，文件名在顶栏挂一整场）', 改: 换('      }\n      syncTopTitle()\n    })', '      }\n    })') },
  { 名: '53 设置页权限档退回原样贴内部标识（芯片写完全权限、设置页写 danger-full）', 改: 换('(PROFILE_LABEL[j.profile] || j.profile)', 'j.profile') },
  { 名: '54 右栏空态页签退回类型名「引导」（dsh tab.guide.title 的实况是「开始」）', 改: 换("kindTitle: '开始'", "kindTitle: '引导'") },
  { 名: '55 hero 加回第二颗芯片（决策 70：模型芯片与 composer 重复，hero 只留工作区）', 改: 换('chips.appendChild(wsChip)', 'chips.appendChild(wsChip)\n    chips.appendChild(wsChip)') },
]

const 跑 = () => {
  try {
    const out = execSync('npx vitest run packages/server/test/ui-dsh-metrics.test.ts --reporter=basic', { encoding: 'utf8', stdio: 'pipe' })
    return { 码: 0, out }
  } catch (e) {
    return { 码: e.status ?? 1, out: `${e.stdout ?? ''}${e.stderr ?? ''}` }
  }
}
const 概要 = (out) => ((out.match(/Tests\s+.*/) ?? [''])[0] ?? '').replace(/\x1b\[[0-9;]*m/g, '').replace(/\s+/g, ' ').trim()

let 全红 = true
try {
  for (const m of 变异) {
    writeFileSync(UI, m.改(原))
    const { 码, out } = 跑()
    const 红 = 码 !== 0
    if (!红) 全红 = false
    console.log(`${红 ? '✓ 红' : '✗✗ 没红'}  ${m.名}  → ${码}  ${概要(out)}`)
    writeFileSync(UI, 原)
  }
} finally {
  writeFileSync(UI, 原)
  const 尾 = 跑()
  console.log(`\n已还原：逐字节一致 = ${readFileSync(UI, 'utf8') === 原}；还原后基线 = ${尾.码}（期望 0）  ${概要(尾.out)}`)
  console.log(全红 ? '结论：每条变异都真红 ✓' : '结论：有变异没红 ✗')
}
