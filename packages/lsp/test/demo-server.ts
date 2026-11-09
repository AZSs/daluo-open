/**
 * 共享 demo LSP server（真 spawn 用 CJS 源码字符串，command: process.execPath 起 node 跑）。
 * 供 lsp / wait-diagnostics / diagnostics / lsp-edit-loop 测试共用。
 *
 * 语义：
 * - didOpen 存全文；**didChange 只对已经开过的文档生效**（没开过就忽略 —— 与真 server 一致：
 *   LSP 要求先 didOpen，对没开过的文档改内容属于协议违规。这条让「重启之后同步状态有没有清」
 *   变成可判的：不清的话后续只发 didChange，新进程里那份文档**从来不存在** ⇒ 查询回空）。
 *   文本含 `BROKEN` → 回推 publishDiagnostics [severity 1 'demo syntax broken']，
 *   否则推空数组（模拟真 server 的清除语义——诊断随内容变化被更新/清空）。
 * - 支持 documentSymbol / hover / definition / references 四请求（lsp 工具测试用）。
 * - initialize/shutdown/exit 握手。
 */
export const DEMO_LSP_SERVER = String.raw`if (process.env.DEMO_LSP_SPAWN_LOG) { try { require('node:fs').appendFileSync(process.env.DEMO_LSP_SPAWN_LOG, 'spawn\n') } catch {} }
function send(msg){ const body = JSON.stringify(msg); process.stdout.write('Content-Length: ' + Buffer.byteLength(body) + '\r\n\r\n' + body); }
let buf = '';
const texts = new Map();
function readBody(chunk){
  buf += chunk.toString('utf8');
  for (;;) {
    const m = /\r?\n\r?\n/.exec(buf);
    if (!m) return;
    const head = buf.slice(0, m.index);
    const lm = /content-length:\s*(\d+)/i.exec(head);
    if (!lm) return;
    const len = Number(lm[1]);
    const start = m.index + m[0].length;
    if (buf.length < start + len) return;
    const body = buf.slice(start, start + len); buf = buf.slice(start + len);
    handle(body);
  }
}
function pushDiagnostics(uri, text){
  const diags = String(text || '').includes('BROKEN')
    ? [{ severity: 1, message: 'demo syntax broken', range: { start: { line: 0, character: 0 }, end: { line: 0, character: 1 } } }]
    : [];
  send({ jsonrpc: '2.0', method: 'textDocument/publishDiagnostics', params: { uri, diagnostics: diags } });
}
function handle(body){
  let msg; try { msg = JSON.parse(body); } catch { return; }
  if (msg.id !== undefined) {
    const id = msg.id;
    const reply = (result) => send({ jsonrpc: '2.0', id, result });
    const err = (message) => send({ jsonrpc: '2.0', id, error: { code: -32601, message } });
    switch (msg.method) {
      case 'initialize': reply({ capabilities: { textDocumentSync: 1 } }); break;
      case 'shutdown': reply(null); break;
      case 'textDocument/documentSymbol': {
        const text = texts.get(msg.params.textDocument.uri) || '';
        const names = [...text.matchAll(/function\s+([A-Za-z0-9_]+)/g)].map((m) => ({ name: m[1], kind: 12, range: { start: { line: 0, character: 0 } } }));
        reply(names); break;
      }
      case 'textDocument/hover': reply({ contents: { kind: 'markdown', value: 'demo hover' } }); break;
      case 'textDocument/definition': reply({ uri: msg.params.textDocument.uri, range: { start: { line: 0, character: 0 }, end: { line: 0, character: 0 } } }); break;
      case 'textDocument/references': reply([]); break;
      // 调用层级（G2-57）：prepare 回一个符号项，incoming 回「谁调它」、outgoing 回「它调谁」。
      // 名字固定（demo 只用来钉「请求发出去了、结果渲染出来了」这条链）。
      case 'textDocument/prepareCallHierarchy': reply([{ name: 'demoFn', kind: 12, uri: msg.params.textDocument.uri, range: { start: { line: 0, character: 0 }, end: { line: 0, character: 0 } }, selectionRange: { start: { line: 0, character: 0 }, end: { line: 0, character: 0 } } }]); break;
      case 'callHierarchy/incomingCalls': reply([{ from: { name: 'callerA', kind: 12, uri: 'file:///demo/caller-a.ts', range: { start: { line: 4, character: 2 }, end: { line: 4, character: 9 } } }, fromRanges: [{ start: { line: 4, character: 2 }, end: { line: 4, character: 9 } }] }]); break;
      case 'callHierarchy/outgoingCalls': reply([{ to: { name: 'calleeB', kind: 12, uri: 'file:///demo/callee-b.ts', range: { start: { line: 7, character: 0 }, end: { line: 7, character: 4 } } }, fromRanges: [] }]); break;
      case 'textDocument/codeAction': reply([{ title: 'demo 快速修复', kind: 'quickfix', isPreferred: true }]); break;
      default: err('unknown ' + msg.method);
    }
  } else if (msg.method === 'textDocument/didOpen') {
    const uri = msg.params.textDocument.uri;
    texts.set(uri, msg.params.textDocument.text || '');
    pushDiagnostics(uri, msg.params.textDocument.text || '');
  } else if (msg.method === 'textDocument/didChange') {
    const uri = msg.params.textDocument.uri;
    if (!texts.has(uri)) return;
    texts.set(uri, msg.params.contentChanges[0].text);
    pushDiagnostics(uri, msg.params.contentChanges[0].text);
  } else if (msg.method === 'exit') { process.exit(0); }
}
process.stdin.on('data', readBody);`

/** 一个「永不推诊断」的变体（超时/等待用：initialize 正常但 publishDiagnostics 从不发）。 */
export const DEMO_LSP_SERVER_SILENT = DEMO_LSP_SERVER.replace(
  "send({ jsonrpc: '2.0', method: 'textDocument/publishDiagnostics', params: { uri, diagnostics: diags } });",
  '/* silent: no publishDiagnostics */',
)

/**
 * 一个**半路会死**的变体（`G2-59` 的健康检查 / 自动重启用）：答完 `DEMO_LSP_DIE_AFTER` 个请求
 * 之后自己退出（模拟真 server 的 OOM / 项目太大崩掉 / 作者写崩）。
 */
export const DEMO_LSP_SERVER_DYING = DEMO_LSP_SERVER
  .replace(
    'function handle(body){',
    String.raw`let handled = 0;
function handle(body){
  const dieAfter = Number(process.env.DEMO_LSP_DIE_AFTER || 0);
  const mark = process.env.DEMO_LSP_DIE_MARK;
  const 已死过 = !!mark && require('node:fs').existsSync(mark);
  // **先让已写出去的字节走完再退**（process.exit 会把管道里还没 flush 的应答吞掉 ——
  // 那是 Node 的已知行为，不是本仓的 bug；用 20ms 定时器退，前面的应答就不会凭空消失）
  if (!已死过 && dieAfter > 0 && ++handled > dieAfter) {
    if (mark) { try { require('node:fs').writeFileSync(mark, '1'); } catch {} }
    setTimeout(() => process.exit(0), 20);
    return;
  }`,
  )

/**
 * 一个**第一次启动就崩**的变体（`G2-59` 的自动重启用）：`DEMO_LSP_CRASH_MARK` 那个文件不存在时
 * 立刻退出（且**不回** initialize）；存在（= 已经崩过一次、重启过了）就一切正常。
 * 「崩在握手上、重启之后好了」是最典型的那种现场。
 */
export const DEMO_LSP_SERVER_CRASH_ONCE = DEMO_LSP_SERVER.replace(
  'function handle(body){',
  String.raw`function handle(body){
  const mark = process.env.DEMO_LSP_CRASH_MARK;
  if (mark && !require('node:fs').existsSync(mark)) { require('node:fs').writeFileSync(mark, '1'); process.exit(1); }`,
)
