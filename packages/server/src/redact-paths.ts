/**
 * **响应的路径脱敏**（`spec/agent-profiles.md` 的「错误一律 400」与 `spec/web-static.md` 同一条纪律）：
 * 别把服务器目录结构告诉调用方。
 *
 * 为什么要有它：`loadAgentProfile` 给 `parseAgentProfile` 传的 `source` 是**真实绝对路径**
 * （报错要能定位到文件），而 `/chat` 直接把 `error.message` 原样写成 400 正文。于是
 * 「超 64KB」「空档」这两类错误会带上 `<root>/.daluo/agents/x.md`，另几类（未知键、未知档名）
 * 只带档名——**漏得还不一致**，自查时最容易漏掉的就是「只有两种错误漏」这种。
 *
 * 修在**出口一处**（而不是逐个 throw 点）：一处管全部，将来加新错误类型自动覆盖；
 * 也不必让 core 知道「谁是 workspace、谁是 configDir」。
 *
 * 占位符 `<workspace>` / `<config>`：替换掉前缀，**保留后半段相对路径**——可定位性不能一起脱掉
 * （否则「哪个档写坏了」又得靠猜）。
 */
export interface RedactRoots {
  root?: string
  configDir?: string
}

export function redactServerPaths(text: string, roots: RedactRoots): string {
  const 对: [string, string][] = []
  for (const [前缀, 占位] of [
    [roots.root, '<workspace>'],
    [roots.configDir, '<config>'],
  ] as const) {
    // 只替换**有内容**的前缀：`root === '/'` 时替换 '/' 会把整段文字撕碎（且它不泄漏任何东西）
    const 去尾 = 前缀?.replace(/[/\\]+$/, '')
    if (去尾 !== undefined && 去尾.length >= 2) 对.push([去尾, 占位])
  }
  // 长的先换：`configDir` 可能落在 `root` 之内（把家目录当工作区的极端装法）
  对.sort((a, b) => b[0].length - a[0].length)
  let out = text
  for (const [前缀, 占位] of 对) {
    // **前缀后必须紧跟分隔符或字符串结尾**：纯子串替换会把 `/Users/z/codegen/x.md` 当成
    // `/Users/z/code` 的子路径，替换成 `<workspace>gen/x.md`——那是失真，不是脱敏。
    // 本调用点触发不了（错误里的路径都来自 `join(dir, name + '.md')`），但它是导出函数，
    // 接在别的错误出口就会踩；边界语义本来就该由替换器负责。
    out = out.replace(new RegExp(`${转义(前缀)}(?![^/\\\\])`, 'g'), 占位)
  }
  return out
}

/** 前缀是用户给的路径：特殊字符要转义，否则 `(` / `+` 这类会让正则抛或匹配错。 */
function 转义(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}
