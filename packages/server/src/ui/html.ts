/**
 * 页面骨架（spec/web-ui.md）。**从 `ui.ts` 切出来的三段之一**（2026-09-21）。
 *
 * 样式与脚本都在**别的文件**里（真资源文件 `./page.css` / `./page.js`，读取口见 `./assets.ts`），
 * 这里只有 HTML（也是三段里**唯一**还在模板字面量里的一段）：不放内联脚本，
 * 好让 CSP 收紧到 `script-src 'self'`（spec/web-static.md 决策 8）。
 */
import { brandFaviconHref, brandMarkSvg } from '../brand.ts'
import { escapeHtml } from '../copy.ts'
import { UI_CSS } from './assets.ts'

/** 页面骨架（样式与对 /ui.js 的引用；不放内联脚本，好让 CSP 收紧到 script-src 'self'）。 */
export function uiHtml(cwd: string, themeCss = '', version = ''): string {
  return `<!doctype html>
<html lang="zh-CN" data-theme="light"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>daluo</title>
<link rel="icon" href="${brandFaviconHref()}">
<style>${UI_CSS}</style></head>
<body>
<main>
  <!-- ── 侧栏（dsh SidebarRoot 形态，2026-09-17）：logo 行（品牌 + 收起）→ 新会话条 →
       会话树区（工作区菜单入口 / 搜索 / 树）→ 底部设置。全局 header 没了：模型去 composer、
       主题去设置、文件去会话头角部——控件跟着它的动作走，不挤一排。 -->
  <aside>
    <div class="logoRow"><span class="brand" title="大罗：三十三重天外天，九霄云外有神仙">${brandMarkSvg(20)}<b>daluo</b></span><button class="iconButton" id="collapse" title="收起侧栏（再点展开）" aria-expanded="false" aria-label="收起侧栏"><svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><rect x="2" y="3" width="12" height="10" rx="2" fill="none" stroke="currentColor" stroke-width="1.4"/><path d="M6 3v10" stroke="currentColor" stroke-width="1.4"/></svg></button></div>
    <!-- 顶部动作列（spec/web-ui.md 决策 63，2026-09-19 用户指定参考图的形态）：
         一行 = 字形 + 标签 + 右贴快捷键提示。**只摆 daluo 真有的动作**——参考图里的「自动化」「插件市场」
         以及 ✕/←/→ 在 daluo 没有对应能力，一律不摆（摆一个点不动的入口比不摆更坏）。 -->
    <div class="navList">
      <button class="navRow" id="new-session"><span class="navglyph"><svg viewBox="0 0 16 16" width="15" height="15" aria-hidden="true"><path d="M8 3.4v9.2M3.4 8h9.2" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg></span><span class="navlabel">新建会话</span><span class="navkey">Ctrl+N</span></button>
      <button class="navRow" id="nav-search"><span class="navglyph"><svg viewBox="0 0 16 16" width="15" height="15" aria-hidden="true"><circle cx="7.2" cy="7.2" r="4.3" fill="none" stroke="currentColor" stroke-width="1.4"/><path d="M10.4 10.4l3 3" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/></svg></span><span class="navlabel">搜索会话</span><span class="navkey">Ctrl+K</span></button>
      <button class="navRow" id="nav-plugins"><span class="navglyph"><svg viewBox="0 0 16 16" width="15" height="15" aria-hidden="true"><path d="M6.4 2.4h3.2v1.4a1.2 1.2 0 0 0 2.4 0V2.4h2.1v3.4h-1.5a1.2 1.2 0 0 0 0 2.4h1.5v5.2H9.5v-1.5a1.2 1.2 0 0 0-2.4 0v1.5H2.3V8.2h1.5a1.2 1.2 0 0 0 0-2.4H2.3V2.4h4.1z" fill="none" stroke="currentColor" stroke-width="1.25" stroke-linejoin="round"/></svg></span><span class="navlabel">插件</span></button>
    </div>
    <div class="regionArea">
      <!-- 视图页签（对齐参考图的「分组 | 项目」分段控件）：两档都是**真视图**，数据同一份（/sessions?grouped=1），
           不新增服务端能力——「项目」= 按工作区分组的树；「会话」= 把各组的会话平铺成一张按最近活动排的表。 -->
      <div class="viewTabs" id="viewtabs" role="tablist" aria-label="会话视图"><button class="viewTab" role="tab" data-view="projects" aria-selected="true">项目</button><button class="viewTab" role="tab" data-view="sessions" aria-selected="false">会话</button></div>
      <div class="wsSection" id="sessions-head"><span class="wsSectionLabel" id="wslabel">项目</span><div class="searchSlot" id="wsslot"><button class="iconButton" id="ws-search" title="搜索会话（标题 / 正文）" aria-label="搜索会话" aria-expanded="false"><svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><circle cx="7.2" cy="7.2" r="4.3" fill="none" stroke="currentColor" stroke-width="1.4"/><path d="M10.4 10.4l3 3" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/></svg></button><input class="filter" id="filter" type="search" placeholder="搜索会话（标题 / 正文）…" aria-label="搜索会话：标题与正文"></div><div class="wsSectionActions" id="wsactions"><button class="iconButton" id="show-archived" title="显示已归档的会话（归档只是从列表里收起来，文件不动）" aria-pressed="false" aria-label="显示归档"><svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><rect x="2.2" y="3" width="11.6" height="3.2" rx="1" fill="none" stroke="currentColor" stroke-width="1.3"/><path d="M3.4 6.2v5.4c0 .7.5 1.2 1.2 1.2h6.8c.7 0 1.2-.5 1.2-1.2V6.2M6.4 8.8h3.2" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/></svg></button><button class="iconButton" id="ws-add" title="添加工作区（选一个目录登记进来）" aria-label="添加工作区"><svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><path d="M8 3.5v9M3.5 8h9" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg></button></div></div>
      <div id="wsmenu" class="wsmenu" hidden></div>
      <div class="wsgroup" id="wsgroup" role="button" tabindex="0" aria-haspopup="menu" aria-expanded="false" title="${escapeHtml(cwd)}"><span class="wslead"><span class="caret" id="ws-caret">▾</span><span class="wsrglyph" id="ws-glyph"></span><span class="wstitle" id="ws-title"></span></span><span class="wscount" id="ws-count"></span></div>
      <div id="sessions"></div>
    </div>
    <!-- 底部任务段（对齐参考图的「任务」段）：数据是**已有**的 GET /tasks（此前只在会话头那颗钮的菜单里），
         侧栏常驻一段。空态如实写「还没有任务」，不画空框。 -->
    <div class="taskArea" id="taskarea"><div class="taskHead"><span class="taskTitle">任务</span><span class="taskCount" id="task-head-count"></span></div><div id="tasklist"></div></div>
    <div class="footArea"><button class="panelRow" id="settings" title="设置（外观 / 对话 / 模型 / 配置文件）" aria-haspopup="dialog"><svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><circle cx="8" cy="8" r="2.4" fill="none" stroke="currentColor" stroke-width="1.4"/><path d="M8 1.6v2M8 12.4v2M1.6 8h2M12.4 8h2M3.5 3.5l1.4 1.4M11.1 11.1l1.4 1.4M12.5 3.5l-1.4 1.4M4.9 11.1l-1.4 1.4" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/></svg><span>设置</span></button><span class="fnote appver" id="appver" title="daluo 版本（= daluo 命令的版本，serve 启动时注入）">${version === '' ? '' : `daluo v${escapeHtml(version)}`}</span></div>
  </aside>
  <section id="conv">
    <!-- 会话头（spec/web-ui.md 决策 16 + dsh ConversationRoot 76px 双行形态，2026-09-17）：
         标题行（标题 + 导出/文件角钮）在上，对话/轨迹页签（蓝条选中）在下。
         没选会话时整块不出现（空态由 hero 承担，别留一条空栏）。 -->
    <div class="sesshead" id="sesshead" hidden>
      <div class="titleRow">
        <div class="titleCluster"><span class="meta" id="title"></span></div>
        <div class="headerUtilities">
          <a class="btn" id="export" hidden download>导出此会话</a>
          <button class="branchchip" id="branchchip" title="当前分支（点开看变更）" hidden></button>
          <button class="branchchip" id="tasks" title="后台任务（这个服务进程里的）" aria-haspopup="menu" aria-expanded="false" hidden></button>
          <span class="branchchip planchip" id="planchip" title="计划模式开着：只读探索、先出计划（模型交出计划后自己关；这个档由会话启动决定，网页里不切）" hidden>计划模式</span>
          <div class="taskmenu" id="taskmenu" role="menu" hidden></div>
          <button class="iconButton" id="reveal" title="在文件管理器里显示这个工作区" aria-label="显示工作区"><svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><path d="M1.8 4.2h4.4l1.2 1.6h6.8v6.2H1.8z" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/><path d="M4.6 9.2h6.8" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/></svg></button>
          <button class="iconButton" id="openwith" title="用其他应用打开这个工作区" aria-expanded="false" aria-haspopup="menu" aria-label="用其他应用打开" hidden><svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><rect x="1.8" y="3" width="9" height="10" rx="1.4" fill="none" stroke="currentColor" stroke-width="1.3"/><path d="M10.6 6.4L14 9.8l-3.4 3.4" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round"/></svg></button>
          <div class="appmenu" id="appmenu" role="menu" hidden></div>
          <div class="accessmenu" id="accessmenu" role="menu" hidden></div>
          <button class="iconButton" id="more" title="更多会话操作（重命名 / 分支 / 归档 / 删除）" aria-haspopup="menu" aria-expanded="false" aria-label="更多会话操作"><svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><circle cx="3.6" cy="8" r="1.2" fill="currentColor"/><circle cx="8" cy="8" r="1.2" fill="currentColor"/><circle cx="12.4" cy="8" r="1.2" fill="currentColor"/></svg></button>
          <div class="sessmenu headmenu" id="headmenu" role="menu" hidden></div>
          <button class="iconButton" id="files" title="右侧栏（文件 / 预览 / 终端）" aria-expanded="false" aria-controls="rightdock" aria-label="右侧栏"><svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><path d="M1.5 4.5h4l1.2 1.5h7.8v6.5h-13z" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"/></svg></button>
        </div>
      </div>
      <div class="tabs" role="tablist" aria-label="会话视图">
        <button class="tab" id="tab-chat" role="tab" aria-selected="true">对话</button>
        <button class="tab" id="tab-traj" role="tab" aria-selected="false">轨迹</button>
      </div>
    </div>
    <div class="streamwrap">
      <div id="stream"><div class="note">左栏选一个会话，或在下面直接提问——事件流会实时显示（读、改、跑命令都会出现在这里）。</div></div>
      <!-- 回合导航条（spec/web-ui.md 决策 15）：一格一轮，点它跳过去；跑到哪一格自己居中。数据全从 DOM 取。 -->
      <div class="rail" id="rail" hidden role="navigation" aria-label="回合导航"></div>
      <button class="tobottom" id="tobottom" hidden>回到最新 ↓</button>
    </div>
    <div id="ask"><span class="originbadge" id="ask-origin" hidden></span><span class="riskbadge" id="ask-risk" hidden></span><span class="q" id="ask-q"></span><input id="ask-text" type="text" placeholder="回答它的问题（Enter 提交）" hidden><button id="ask-send" hidden>提交</button><span id="ask-opts"></span><button id="ask-allow">允许</button><button id="ask-deny">拒绝</button></div>
    <!-- 本会话已授予的「总是允许」（spec/permission-response.md 决策 3）：可枚举、可撤销。
         常驻在审批条**下面一条**（审批条不在时它就是最靠近 composer 的那行）——授权看得见才敢用；
         撤销要一眼能找到。没有任何授予时整块 hidden（不画空壳）。 -->
    <div class="askgrants" id="ask-grants" hidden aria-label="本会话已允许"></div>
    <!-- 任务面板（spec/todo.md 呈现侧 + dsh TodoPanel）：todo/update 的最新整表——空清单不画。
         它是 composer 上方的 dock 卡（与待发队列同一条节奏），不是流里的一条消息。 -->
    <div class="tododock" id="tododock" hidden aria-label="任务"></div>
    <div class="qpanel" id="queue-panel" hidden></div>
    <form id="composer"><div class="refs" id="refs" hidden></div><div class="refs" id="cmds" hidden></div><textarea id="prompt" placeholder="问点什么，或让它去改代码（@ 引用工作区文件；Enter 发送，Shift+Enter 换行）"></textarea><input type="file" id="file-input" multiple hidden><div class="crow"><div class="tools"><button class="accesschip" id="accesschip" hidden></button><button class="add" id="attach" title="附件（拖进来也行）：落盘到工作区 .daluo/uploads/，随后插入 @ 提及" aria-label="附件"><svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><path d="M8 3v10M3 8h10" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg></button><button class="btn" id="interject" title="立刻改方向：下一次 request 前就投进去" hidden>插话</button><button class="btn" id="stop" title="中断这一轮（待发队列不丢：那些排队项还在，下次发送照常投递）" hidden>停止</button></div><div class="trailing"><button class="ctxchip" id="ctxchip" hidden></button><button class="modelseat" id="model" aria-haspopup="menu" aria-expanded="false" title="会话内模型与提供方（下一个请求生效）"><span class="mslabel" id="model-label">模型</span><span class="mscaret">▾</span></button><div class="modelmenu" id="modelmenu" role="menu" hidden></div><button class="primary" id="send" aria-label="发送"><svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><path d="M8 13V3.5M3.5 8L8 3.5 12.5 8" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" fill="none"/></svg><span class="plabel" id="send-label"></span></button></div></div></form>
    <!-- 会话统计（spec/web-ui.md 决策 14）：数据**全在页面已收到的事件里**，不新增端点 -->
    <div class="stats" id="stats" hidden></div>
  </section>
  <button class="fresize" id="fresize" title="拖动调宽（只影响这台浏览器）" aria-label="调整右侧栏宽度" hidden></button>
  <!-- 右侧栏 dock（spec/web-ui.md 决策 24 翻面）：**标签条 + 页容器**。页是 JS 按下面的模板克隆的，
       一个标签一份页——滚动位置、已展开的树、已搜的词都留在自己那一页里，切标签不重画。
       dsh 的标签类型由插件注册（文件 / 文档预览 / 引导）；我们的注册表见 JS 的 dockKinds。 -->
  <aside class="rightdock" id="rightdock" hidden aria-label="右侧栏">
    <div class="docktabs">
      <div class="dockstrip" id="dockstrip" role="tablist" aria-label="面板"></div>
      <div class="dockfill"></div>
      <div class="dockchrome">
        <button class="dockadd" id="dock-add" title="打开一个面板" aria-label="打开一个面板" aria-haspopup="menu" aria-expanded="false"><svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><path d="M8 3.5v9M3.5 8h9" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg></button>
        <button class="iconButton" id="dock-full" title="右栏占满窗口" aria-label="右栏占满窗口" aria-pressed="false"><svg viewBox="0 0 16 16" width="15" height="15" aria-hidden="true"><path d="M6 2H2v4M10 2h4v4M6 14H2v-4M10 14h4v-4" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg></button>
        <button class="iconButton" id="dock-collapse" title="收起右栏" aria-label="收起右栏"><svg viewBox="0 0 16 16" width="15" height="15" aria-hidden="true"><rect x="1.6" y="2.6" width="12.8" height="10.8" rx="2.4" fill="none" stroke="currentColor" stroke-width="1.4"/><path d="M10.4 2.6v10.8" stroke="currentColor" stroke-width="1.4"/></svg></button>
      </div>
    </div>
    <div class="appmenu dockmenu" id="dockmenu" role="menu" hidden></div>
    <div class="dockpages" id="dockpages"></div>
  </aside>
</main>
<!-- 面板页模板：克隆即用（同一段 HTML 长在几个标签里也不会撞 id——页内元素一律 class）。 -->
<template id="tpl-files">
  <div class="dockpage" data-kind="files">
    <div class="fhead"><span class="ftitle">工作区文件</span><input class="ffilter" type="search" placeholder="搜整个工作区：文件名（@ 引用同款引擎）" aria-label="按名字搜索整个工作区"><span class="fnote froot"></span></div>
    <div class="ftree"></div>
    <div class="fsearch" hidden></div>
  </div>
</template>
<template id="tpl-preview">
  <div class="dockpage" data-kind="preview">
    <div class="fview"></div>
  </div>
</template>
<template id="tpl-git">
  <div class="dockpage" data-kind="git">
    <div class="gitwrap">
      <div class="ghead"><span class="gbranch">…</span><span class="gtrack"></span><button class="btn grefresh" title="重新读一次 git 状态">刷新</button></div>
      <div class="gchanges" role="list"></div>
    </div>
  </div>
</template>
<template id="tpl-diff">
  <div class="dockpage" data-kind="diff">
    <div class="dhead"><span class="dpath"></span><span class="dstat"></span></div>
    <pre class="dbody"></pre>
  </div>
</template>
<template id="tpl-terminal">
  <div class="dockpage" data-kind="terminal">
    <div class="termwrap">
      <div class="thead"><span class="ftitle">终端</span><span class="tstatus">连接中…</span><button class="btn trestart" hidden>重启</button><button class="btn tclear" title="只清这一页的显示；服务端回滚还在，重开这页能读回来">清屏</button><button class="btn tsig" title="给前台命令发 SIGINT">中断</button></div>
      <div class="tout" role="log" aria-live="polite"></div>
      <form class="tform"><span class="tprompt">$</span><input class="tline" type="text" placeholder="敲命令，Enter 执行（↑ ↓ 翻历史）" aria-label="终端输入"></form>
    </div>
  </div>
</template>
<template id="tpl-guide">
  <div class="dockpage" data-kind="guide">
    <div class="guide" data-guide></div>
  </div>
</template>
<div class="setoverlay" id="settings-panel" hidden role="dialog" aria-modal="true" aria-label="设置">
  <div class="setmask" id="settings-mask"></div>
  <div class="setpanel">
    <div class="setnav">
      <div class="setnavtitle">设置</div>
      <div class="setgrouphead">配置</div>
      <div class="setnavlist" role="tablist" aria-label="设置分栏">
        <button class="navcell" id="setnav-general" role="tab" data-page="general" aria-selected="true" aria-controls="setpage-general"><svg viewBox="0 0 16 16" width="15" height="15" aria-hidden="true"><circle cx="8" cy="8" r="2.2" fill="none" stroke="currentColor" stroke-width="1.4"/><path d="M8 1.8v2.2M8 12v2.2M1.8 8h2.2M12 8h2.2M3.6 3.6l1.6 1.6M10.8 10.8l1.6 1.6M12.4 3.6l-1.6 1.6M5.2 10.8l-1.6 1.6" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/></svg><span>通用设置</span></button>
        <button class="navcell" id="setnav-models" role="tab" data-page="models" aria-selected="false" aria-controls="setpage-models"><svg viewBox="0 0 16 16" width="15" height="15" aria-hidden="true"><rect x="2" y="3.5" width="12" height="9" rx="2" fill="none" stroke="currentColor" stroke-width="1.4"/><path d="M4.6 6.6h6.8M4.6 9.4h4.4" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/></svg><span>模型</span></button>
        <button class="navcell" id="setnav-plugins" role="tab" data-page="plugins" aria-selected="false" aria-controls="setpage-plugins"><svg viewBox="0 0 16 16" width="15" height="15" aria-hidden="true"><path d="M3 3h4v4H3zM9 3h4v4H9zM3 9h4v4H3zM9 9h4v4H9z" fill="none" stroke="currentColor" stroke-width="1.4"/></svg><span>插件</span></button>
        <button class="navcell" id="setnav-persona" role="tab" data-page="persona" aria-selected="false" aria-controls="setpage-persona"><svg viewBox="0 0 16 16" width="15" height="15" aria-hidden="true"><circle cx="8" cy="5.6" r="2.6" fill="none" stroke="currentColor" stroke-width="1.4"/><path d="M3.2 13.2c.6-2.6 2.5-3.8 4.8-3.8s4.2 1.2 4.8 3.8" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/></svg><span>人格</span></button>
      </div>
    </div>
    <div class="setcontent">
      <div class="setheader"><span class="setpagetitle" id="set-title">通用设置</span><span class="setheaderacts"><button class="btn" id="settings-open-config" title="配置文件在哪（路径由服务端启动时的配置目录决定）">打开配置文件</button><button class="iconButton" id="settings-close" title="关闭" aria-label="关闭设置">×</button></span></div>
      <!-- 面板内的回执（决策 64 顺手修的真 bug）：在设置里点保存，回执要落在**面板里**。
           改前 note() 无条件写进会话流 —— 于是「提供方已保存」出现在**面板背后的对话里**，
           关掉面板它还挂在 hero 上方（用户实测截图）。谁在前台，回执就报给谁。 -->
      <div class="setnote" id="setnote" role="status" aria-live="polite" hidden></div>
      <div class="setpages">
        <!-- 通用设置：**网页里真的会改行为**的那几条（spec/settings.md 决策 5 的同一条纪律） -->
        <div class="setpage" id="setpage-general" role="tabpanel" aria-labelledby="setnav-general">
      <div class="setrow"><div class="settext"><span class="setlabel">主题</span></div>
        <span class="setctl" id="set-theme"
          ><span class="segbox"><button class="seg" data-v="system">跟随系统</button><button class="seg" data-v="light">亮</button><button class="seg" data-v="dark">暗</button></span></span>
      </div>
      <div class="setrow"><div class="settext"><span class="setlabel">对话字号</span><span class="setdesc">只影响对话内容，不动侧栏与头部的密度</span></div>
        <span class="setctl"><span class="stepper"><button id="font-dec" title="小一点" aria-label="小一点">−</button><span class="stepvalue" id="font-val"></span><span class="stepunit">px</span><button id="font-inc" title="大一点" aria-label="大一点">＋</button></span></span>
      </div>
      <div class="setrow"><div class="settext"><span class="setlabel">界面缩放</span><span class="setdesc">整页一起放大（字号、间距、面板宽）——大屏上按设计尺寸画会显得小。自动档只在窗口明显大于设计参照
          （1280×800）时放大：≥1.5 倍取 150%，≥2 倍取 200%，否则 100%</span></div>
        <span class="setctl" id="set-scale"
          ><span class="segbox"><button class="seg" data-v="auto">自动</button><button class="seg" data-v="1">100%</button><button class="seg" data-v="1.25">125%</button><button class="seg" data-v="1.5">150%</button><button class="seg" data-v="2">200%</button></span></span>
      </div>
      <div class="setrow"><div class="settext"><span class="setlabel">跑着时发送</span></div>
        <span class="setctl" id="set-busy"
          ><span class="segbox"><button class="seg" data-v="queued">排队</button><button class="seg" data-v="steering">插话</button></span></span>
      </div>
      <div class="setrow"><div class="settext"><span class="setlabel">完成回合的过程</span></div>
        <span class="setctl" id="set-process"
          ><span class="segbox"><button class="seg" data-v="fold">折成一行</button><button class="seg" data-v="expand">全摊开</button></span></span>
      </div>
      <div class="setrow"><div class="settext"><span class="setlabel">目标模式</span><span class="setdesc">开了才有「目标」这一步：模型会为目标建条目，并在收尾时显式宣布完成/受阻。缺省关——
          随便问一句或只探查仓库不该被催着表态（对齐 codex 的「只在明确要求时才建目标」）</span></div>
        <span class="setctl" id="set-goal"
          ><span class="segbox"><button class="seg" data-v="off">关</button><button class="seg" data-v="on">开</button></span></span>
      </div>
      <div class="setrow"><div class="settext"><span class="setlabel">权限档</span><span class="setdesc">这是<strong>启动缺省</strong>那一档（<code>DALUO_PROFILE</code>）。会话内可以在 composer 的芯片上切——<strong>用户可双向切</strong>（收紧与放宽都是你的显式决定，下一次请求生效），而模型自己只能申请往高切、要你批准</span></div>
        <span class="setctl"><b id="set-profile"></b></span>
      </div>
      </div>
        <!-- 模型：清单与当前值都来自 /models（它自己就说清了「清单完不完整、验没验过」）；
             密钥/提供方那些**归 CLI 与配置文件**，网页不摆编辑框（那是假能力）。 -->
        <div class="setpage" id="setpage-models" role="tabpanel" aria-labelledby="setnav-models" hidden>
          <div class="pvtoolbar">
            <div>
              <p class="pvtitle">模型设置</p>
              <p class="pvsub">管理自定义模型供应商，配置后可在聊天时选择使用。</p>
            </div>
            <div class="pvactions">
              <button class="btn" id="pv-refresh" title="重读提供方列表（配置可能被别处改过）">刷新</button>
              <button class="btn" id="pv-add" title="新增一个提供方">＋ 添加供应商</button>
            </div>
          </div>
          <div class="setsub">当前进程在用：<b id="pv-running">读取中…</b></div>
          <div class="pvside-note fnote" id="pv-note"></div>
          <div class="pvsplits">
            <div class="pvside">
              <div class="pvsidegroup">提供方</div>
              <div id="pv-list" class="pvlist"></div>
            </div>
            <div class="pvdetail" id="pv-detail"></div>
          </div>
          <!-- 模型（新会话默认 / 可用清单）——与提供方清单分开：那两件是「会话用哪个」的事，
               与「提供方怎么连」不同层（参考图里也在另一处）。 -->
          <div class="pvmodelshead" style="margin-top:22px"><span class="pvlabel">会话用的模型</span></div>
          <div class="setrow"><span class="setlabel">本会话当前</span><span class="setctl"><b id="set-model-current"></b></span></div>
          <div class="setrow"><span class="setlabel">新会话默认</span>
            <span class="setctl"><select class="setselect" id="set-model-default" aria-label="新会话默认模型"></select><button class="btn" id="set-model-save">保存为默认</button>
            <span class="fnote" id="set-model-savehint"></span></span>
          </div>
          <div class="setrow"><span class="setlabel">可用清单</span><span class="setctl"><span id="set-model-catalog" class="fnote"></span></span></div>
          <div class="setrow"><span class="setlabel">配置文件</span>
            <span class="setctl"><code id="set-file"></code><button class="btn" id="set-copy">复制路径</button>
            <span class="fnote">提供方与密钥存这里（<code>mode 0600</code>）</span></span>
          </div>
        </div>
        <!-- 插件：行由 /plugin-ui 给（spec/plugin-ui.md），没有插件行时如实说 -->
        <div class="setpage" id="setpage-plugins" role="tabpanel" aria-labelledby="setnav-plugins" hidden>
          <div id="plugin-rows" hidden></div>
          <div class="fnote" id="plugin-empty" hidden>这个装配里没有插件贡献设置行。</div>
        </div>
        <!-- 人格（spec/system-prompt.md 决策 9）：列已安装预设 + 设默认。
             只摆「真的会改行为」的那条：写设置 agent.personaFile，下个新会话生效；--persona 仍按次覆盖。
             版式逐字对 dsh「Agent 预设」：圆角卡片网格（名字 + 范围徽标 + 路径 + 操作），
             「自定义」是虚线卡片按钮（新建 / 让 Agent 帮我创建），不再是行式开关。 -->
        <div class="setpage" id="setpage-persona" role="tabpanel" aria-labelledby="setnav-persona" hidden>
          <div class="setsub">默认人格随<strong>新会话</strong>生效（写设置 <code>agent.personaFile</code>）；<code>--persona &lt;文件&gt;</code> 仍可按次覆盖。人格文件在 <code>&lt;配置目录&gt;/personas/</code> 与 <code>&lt;项目&gt;/.daluo/personas/</code>，用 <code>daluo persona install</code> 安装（支持本地文件与 https URL）。</div>
          <div class="persona-section">已安装</div>
          <div id="persona-list" class="persona-grid"></div>
          <div class="fnote" id="persona-empty" hidden>还没有人格预设。用 <code>daluo persona install &lt;文件|URL&gt;</code> 安装一份，或点下面的「新建人格」。</div>
          <!-- 新建人格（spec/system-prompt.md 决策 9）：页面内直接造一份，落盘与 CLI 同一目录；
               「让 Agent 帮我创建」不写文件，只是把一句话放进新会话——写文件仍是 Agent 的工具动作。 -->
          <div class="persona-section">自定义</div>
          <div class="persona-actions">
            <button class="persona-newcard" id="persona-new">＋ 新建人格</button>
            <button class="persona-newcard" id="persona-agent" title="打开新会话，让 Agent 写好人格文件并 install 到用户级">让 Agent 帮我创建</button>
          </div>
          <div id="persona-form" hidden>
            <div class="setrow"><span class="setlabel">名称</span><span class="setctl"><input id="persona-id" class="pvinput" placeholder="例如 night-owl（小写，就是文件名）" autocomplete="off" spellcheck="false"></span></div>
            <div class="setrow"><span class="setlabel">模板</span><span class="setctl"><select id="persona-template" class="pvinput"><option value="blank">空白（九节骨架）</option><option value="desktop">桌面助手</option><option value="socrates">苏格拉底式提问</option><option value="explainer">解释者</option></select></span></div>
            <div class="setrow"><span class="setlabel">范围</span><span class="setctl"><select id="persona-scope" class="pvinput"><option value="user">用户级（跨项目可用）</option><option value="project">项目级（写当前项目 .daluo/personas/）</option></select></span></div>
            <textarea id="persona-content" class="pvinput" rows="16" spellcheck="false" placeholder="人格全文：身份 / 性格 / 说话方式 / 记忆与连续性 / 工具 / 边界 / 开场 / 示例对话"></textarea>
            <div class="setrow"><span class="setlabel">立即设为默认</span><span class="setctl"><input type="checkbox" id="persona-default"></span></div>
            <div class="setrow"><span class="setlabel"></span><span class="setctl"><button class="btn" id="persona-create">创建</button><button class="btn" id="persona-cancel">取消</button></span></div>
          </div>
          <div class="setrow"><span class="setlabel">当前默认</span><span class="setctl"><b id="persona-current"></b></span></div>
          <div class="setrow"><span class="setlabel">恢复缺省</span><span class="setctl"><button class="btn" id="persona-clear">清除默认人格（回到编程 agent）</button></span></div>
          <div class="fnote" id="persona-note" role="status"></div>
        </div>
      </div>
    </div>
  </div>
</div>
<div class="modal" id="picker" hidden role="dialog" aria-label="选择项目目录">
  <div class="box">
    <div class="phead"><span>选择项目目录</span><span class="spacer"></span><button class="btn" id="picker-close" title="关闭">×</button></div>
    <div class="ppath" id="picker-path"></div>
    <div class="plist" id="picker-list"></div>
    <div class="pfoot"><span class="fnote" id="picker-note"></span><span class="spacer"></span><button class="btn" id="picker-choose">选中此目录</button></div>
  </div>
</div>
<style id="user-theme">${escapeHtml(themeCss)}</style>
<script src="/ui.js"></script>
</body></html>`
}
