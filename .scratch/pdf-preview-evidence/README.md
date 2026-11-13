# 实测证据（模块 10 P2 服务端 PDF 预览，2026-11-04）

环境：macOS；**Chrome 157.0.8103.38**（headful 与 `--headless=new` 各一份，CDP :9345 / :9346；Lead 的 :9338 未动）；
serve `http://127.0.0.1:5194`；真页面 `/?session=s-1793689243823.jsonl`；测试 PDF = **手写 589 字节最小 PDF**（测完已删，不在 git）。

> 结论先行：**iframe + `frame-src 'self'` 能渲出 Chrome PDF 查看器；`/file/raw` 上现有的 `sandbox` CSP 不挡查看器**，
> 所以 PDF **不需要**「去 sandbox」例外，图片与 PDF 共用同一套响应头。

## 0) 改前：真页面注入 iframe（旧 CSP = 没有 frame-src）
`00-before-no-frame-src-blocked.png`（iframe 绿框内空白）。CDP evidence：

```json
{ "violations": [ { "directive": "frame-src",
    "blockedURI": "http://127.0.0.1:5194/file/raw?path=.scratch/pdf-preview-test.pdf" } ],
  "iframeContentType": null, "frames": 1 }
```

## 1) 改后：真页面注入 iframe（绿框）+ embed（红框），headful 与 headless 各一遍
`01-after-frame-src-iframe-renders-embed-blocked.png`（headful :9345）
`03-headless-real-page-iframe-renders.png`（`--headless=new` :9346）

```json
{ "violations": [ { "directive": "object-src",
    "blockedURI": "http://127.0.0.1:5194/file/raw?path=.scratch/pdf-preview-test.pdf" } ],
  "iframeContentType": "application/pdf",
  "iframeLocation": "http://127.0.0.1:5194/file/raw?path=.scratch/pdf-preview-test.pdf",
  "frames": 1,
  "frameTree": [ { "depth": 0, "mimeType": "text/html" },
                 { "depth": 1, "mimeType": "application/pdf", "securityOrigin": "http://127.0.0.1:5194" } ] }
```

- iframe（左绿框）里是 Chrome 内置 PDF 查看器（工具栏 `1 / 1`、`100%`、页面文字 `PDF preview OK`）——**渲出来了**。
- `<embed>`（右红框）仍被拦：`object-src` 回落 `default-src 'none'` ⇒ 证明只放宽了 **frame-src 一条**，没顺手开 object-src。

## 2) 关键实测：`/file/raw` 的 `sandbox` CSP 会不会挡 PDF 查看器？——不会（Chrome 157）
PDF 响应头（`00` 那两轮同一条，curl 见 `raw-headers.txt`）：

```
content-type: application/pdf
x-content-type-options: nosniff
content-security-policy: default-src 'none'; style-src 'unsafe-inline'; sandbox
```

- **直连导航**（`04-direct-nav-sandboxed-pdf-viewer.png`）：`/file/raw?...pdf` 带上面那条 sandbox CSP，照样是完整 PDF 查看器，不是下载。
- **iframe 内嵌**（`01`/`03`）：同样带 sandbox，查看器照常渲染；CDP `frameTree` 里该 frame 的 `securityOrigin` 仍是
  `http://127.0.0.1:5194`（**不是**不透明 origin）⇒ Chrome 157 并没有把该 `sandbox` 施加到「PDF 查看器文档」上。
  「sandbox 文档不能加载插件」的老行为在本机 Chrome 157 的 PDF 查看器上**不复现**。

结论：**PDF 档不去 sandbox**；图片与 PDF 共用同一套头（`nosniff` + `no-store` + sandbox），
content-type 只由扩展名白名单决定 ⇒ 不存在「用户可控 HTML 被当文档解释」的面。
（若将来换内核/版本复现拦截：再按「PDF 去 sandbox、图片保留」分档，trigger 已写进 `spec/web-files.md` 决策 8。）

## 3) 复现命令（CDP 小工具不入仓，当时在 /tmp/cdp.mjs）
```bash
# 真页面注入 iframe+embed（在 CDP :9345 上）
node /tmp/cdp.mjs '{"url":"http://127.0.0.1:5194/?session=s-...","eval":"<注入脚本>","shot":"..."}'
```
注入脚本 = `document.createElement('iframe')` / `('embed')`，`src='/file/raw?path=.scratch/pdf-preview-test.pdf'`，
监听 `securitypolicyviolation` + 读 `iframe.contentDocument.contentType` + `Page.getFrameTree` + `Page.captureScreenshot`。
