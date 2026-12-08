/**
 * **桌面壳接线门**（`U-32` 审查后的补丁）。
 *
 * **为什么需要它**：审查者用一句话点破了最要紧的事 ——
 * 「纯函数层判据是像样的；**接线层几乎裸奔**。`main.ts` 634 行没有一行被 vitest 覆盖，
 * 冒烟只覆盖『窗口起得来』」。于是「判据全绿」可以掩盖「锁根本没挂到窗口上」：
 * 实测把 `will-navigate` + `setWindowOpenHandler` 整段删掉，70 条判据**仍然全绿**。
 *
 * 这是**结构门**而不是行为门（行为要真起 Electron，成本高且不稳）。它回答的问题很窄但很硬：
 * **那些"必须有"的接线点在不在**。判据是文本存在性 —— 它挡不住"挂错了"，但挡得住"整段没了"，
 * 而后者是删除/重构时最常见的坏法。
 *
 * 退出码：`0` 全在 / `1` 缺接线点（抓住人）/ `2` 闸门失效（文件读不到、或受检点低于下限）。
 */
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

export interface 接线点 {
  /** 仓根相对路径。 */
  文件: string
  /** 人话：这个接线点保护什么。 */
  为什么: string
  /** 必须在文件里出现的文本（真出现才算接上）。 */
  必须含: readonly string[]
}

/**
 * **受检清单**：每条都是「删掉它某个安全/体验保证就没了」的接线。
 * 只收**接线**（`app.on` / `webContents.on` / `ipcMain.handle` / `protocol.handle` / `Menu` 之类），
 * 不收业务逻辑 —— 业务逻辑该由纯函数判据管。
 */
export const 接线点们: readonly 接线点[] = [
  {
    文件: 'packages/desktop/src/main.ts',
    为什么: '导航锁：页面不许被带离本应用（AC-5）',
    必须含: ["webContents.on('will-navigate'", "webContents.on('will-redirect'", 'webContents.setWindowOpenHandler'],
  },
  {
    文件: 'packages/desktop/src/main.ts',
    为什么: '协议处理器只服务自己：`桌面请求` 返回 null 时必须是 403，不许替别人转发（AC-4）',
    必须含: ["protocol.handle('app'", "只服务 app://daluo"],
  },
  {
    文件: 'packages/desktop/src/main.ts',
    为什么: 'IPC 面：目录选择必须**经** `处理选择目录`（校验在它里面，不许在这里直接弹窗）',
    必须含: ["ipcMain.handle('daluo:pick-directory'", '处理选择目录(', '顶层frame:'],
  },
  {
    文件: 'packages/desktop/src/picker.ts',
    为什么: '目录选择的发送方校验本体（AC-9）：不可信调用**先拒且不弹窗**',
    必须含: ['可信调用('],
  },
  {
    文件: 'packages/desktop/src/main.ts',
    为什么: '关窗确认必须走**带 Host 的内部请求**（裸 Request 会 403 ⇒ 被当成"没在跑"）',
    必须含: ["内部请求('/runs?status=running')", "内部请求('/tasks')", '关窗时的在跑('],
  },
  {
    文件: 'packages/desktop/src/main.ts',
    为什么: '托盘轮询的失败必须**整轮放弃**（否则显示"空闲"并弹一串通知）',
    必须含: ['本轮结论(', 'if (!结论.ok)'],
  },
  {
    文件: 'packages/desktop/src/main.ts',
    为什么: '托盘/徽标/通知三件真的挂在轮询上（AC-15/16/17 的接线）',
    必须含: ['刷新托盘(', '刷徽标(', 'new Notification('],
  },
  {
    文件: 'packages/desktop/src/main.ts',
    为什么: '单实例可见化 + 点 Dock 叫回窗口（AC-18 的接线）',
    必须含: ["app.on('second-instance'", "app.on('activate'"],
  },
  {
    文件: 'packages/desktop/src/main.ts',
    为什么: '关窗策略走纯函数（有托盘就隐藏，AC-18）',
    必须含: ['关窗该怎么做({'],
  },
  {
    文件: 'packages/desktop/src/main.ts',
    为什么: '退出前必须清轮询与托盘（否则 before-quit 收尾跑不到）',
    必须含: ['clearInterval(轮询)', '托盘?.destroy()'],
  },
  {
    文件: 'packages/desktop/src/main.ts',
    为什么: '托盘**两个平台**都建 + 收进托盘要说一声（`决策 27` / AC-75）：只剩 macOS 那一支时，Windows 上关窗又把在跑的回合掐了',
    必须含: ["process.platform === 'darwin' || process.platform === 'win32'", '收进托盘要说一声({'],
  },
  {
    文件: 'packages/desktop/src/main.ts',
    为什么: 'Windows 的通知/分组要 AppUserModelID（不设时 `new Notification` 不弹或顶着 electron.app 的名字）',
    必须含: ["app.setAppUserModelId('com.daluo.desktop')"],
  },
  {
    文件: 'packages/desktop/src/preload.ts',
    为什么: '最小桥：目录选择 / 拖入路径 / 平台 / 新窗口（多一个就是多一条特权面）',
    必须含: ['contextBridge.exposeInMainWorld', 'pickDirectory', 'pathForFile', '拖入路径'],
  },
  {
    文件: 'packages/desktop/src/preload.ts',
    为什么: '**不许暴露 ipcRenderer 本体、不许有死通道**（`daluo:open-path` 没有 handler）',
    必须含: [],
  },
]

/** 一票否决：出现这些就等于把特权面交出去了。 */
export const 禁止出现: readonly { 文件: string; 文本: string; 为什么: string }[] = [
  { 文件: 'packages/desktop/src/preload.ts', 文本: 'exposeInMainWorld(\'ipcRenderer\'', 为什么: '把 ipcRenderer 本体交给页面 = 所有 IPC 通道随便调' },
  { 文件: 'packages/desktop/src/preload.ts', 文本: 'daluo:open-path', 为什么: '这条通道没有 handler（死通道）；且 Open In 已明确不做' },
  { 文件: 'packages/desktop/src/main.ts', 文本: 'nodeIntegration: true', 为什么: '页面拿到 Node = RCE 面' },
  { 文件: 'packages/desktop/src/main.ts', 文本: 'sandbox: false', 为什么: '关掉 sandbox 等于放弃 renderer 隔离' },
  { 文件: 'packages/desktop/src/main.ts', 文本: 'corsEnabled: true', 为什么: 'app:// 只服务自己，开 CORS 与「只碰自己的 origin」相反' },
]

/** 受检接线点下限（防「空扫永远绿」）。 */
export const MIN_接线点 = 10

export interface 违规 {
  kind: 'missing' | 'forbidden' | 'unreadable'
  detail: string
}

/** 纯判定（判据可直接喂假文件内容）。`读` 返回 undefined 表示读不到。 */
export function 校验接线(读: (文件: string) => string | undefined): 违规[] {
  const 出: 违规[] = []
  if (接线点们.length < MIN_接线点) {
    出.push({ kind: 'unreadable', detail: `受检接线点只有 ${String(接线点们.length)} 条（下限 ${String(MIN_接线点)}）—— 清单缩水不是通过` })
  }
  for (const 点 of 接线点们) {
    const 文本 = 读(点.文件)
    if (文本 === undefined) {
      出.push({ kind: 'unreadable', detail: `${点.文件} 读不到（${点.为什么}）` })
      continue
    }
    for (const 片段 of 点.必须含) {
      if (!文本.includes(片段)) 出.push({ kind: 'missing', detail: `${点.文件} 缺接线点 \`${片段}\` —— ${点.为什么}` })
    }
  }
  for (const 禁 of 禁止出现) {
    const 文本 = 读(禁.文件)
    if (文本 === undefined) continue
    if (文本.includes(禁.文本)) 出.push({ kind: 'forbidden', detail: `${禁.文件} 出现 \`${禁.文本}\` —— ${禁.为什么}` })
  }
  return 出
}

/** 闸自检：坏样本必须被抓到（否则闸自己坏了）。 */
export function 自检(): boolean {
  const 好 = (): string => 接线点们.flatMap((p) => [...p.必须含]).join('\n')
  const 全好 = 校验接线(() => 好())
  const 缺一 = 校验接线((f) => (f.endsWith('preload.ts') ? '' : 好()))
  const 带禁 = 校验接线((f) => (f.endsWith('main.ts') ? `${好()}\nnodeIntegration: true` : 好()))
  const 读不到 = 校验接线(() => undefined)
  return 全好.length === 0
    && 缺一.some((v) => v.kind === 'missing')
    && 带禁.some((v) => v.kind === 'forbidden')
    && 读不到.some((v) => v.kind === 'unreadable')
}

function main(): void {
  const 根 = process.cwd()
  if (!自检()) {
    process.stderr.write('✗ 接线门失效：自检没抓到坏样本（闸自己坏了）\n')
    process.exit(2)
  }
  const 读 = (文件: string): string | undefined => {
    const p = join(根, 文件)
    if (!existsSync(p)) return undefined
    try {
      return readFileSync(p, 'utf8')
    } catch {
      return undefined
    }
  }
  /**
   * **「根不对」与「接线缺了」必须分成两个码**（`U-32`）：在别处跑这套闸时文件当然读不到，
   * 那是「闸门失效」（2），不是「抓住人」（1）。混成一个码，等于把「跑错目录」报成「代码坏了」。
   */
  if (读('packages/desktop/src/main.ts') === undefined) {
    process.stderr.write('✗ 接线门失效：读不到 packages/desktop/src/main.ts（不像是本仓根）\n')
    process.exit(2)
  }
  /**
   * **`--fault` 故障注入**（只给闸的自我验证用，`gate-registry` 的 G2 靠它证明「这闸真能红」）：
   * 把「接线点必须含」当成永远不满足 ⇒ 必然报 missing ⇒ exit 1。**不碰真文件**（跑点没有清理回调）。
   */
  const 注入 = process.argv.includes('--fault')
  const 违规们 = 注入
    ? [{ kind: 'missing' as const, detail: '（故障注入：--fault）故意判定接线点缺失' }]
    : 校验接线(读)
  if (违规们.length > 0) {
    for (const v of 违规们) process.stderr.write(`  [${v.kind}] ${v.detail}\n`)
    process.stderr.write(`\n✗ 桌面壳接线门：${String(违规们.length)} 处问题\n`)
    process.exit(1)
  }
  process.stdout.write(`✓ 桌面壳接线门通过：${String(接线点们.length)} 组接线点、${String(禁止出现.length)} 条一票否决\n`)
}

/**
 * 只在**被直接执行**时跑闸（判据要 `import` 本模块拿纯函数）。
 * 用 `pathToFileURL` 比绝对 URL 比较——按 `file://${argv[1]}` 或 `new URL(argv[1],'file:')` 拼在 Windows 上恒假
 * （argv[1] 是 `D:\...`，拼出来是 `file://D:\...` / `d:/...`，而 `import.meta.url` 是 `file:///D:/...`），
 * 那会让 `npm run check:xxx` 在 Windows 上**静默什么都不做**、退出码照样 0——
 * 2026-12-06 `check:gates` 一次抓到 8 个闸都是这个形状（它们全被判「塞了违规样本却拿到 0」）。
 */
if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) main()
