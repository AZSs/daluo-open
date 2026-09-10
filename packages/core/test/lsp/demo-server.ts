/**
 * 共享 demo LSP server（真 spawn 用 CJS 源码字符串，command: process.execPath 起 node 跑）。
 * 供 lsp / wait-diagnostics / diagnostics / lsp-edit-loop 测试共用。
 *
 * 语义：
 * - didOpen / didChange 都存全文；文本含 `BROKEN` → 回推 publishDiagnostics [severity 1 'demo syntax broken']，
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
      default: err('unknown ' + msg.method);
    }
  } else if (msg.method === 'textDocument/didOpen') {
    const uri = msg.params.textDocument.uri;
    texts.set(uri, msg.params.textDocument.text || '');
    pushDiagnostics(uri, msg.params.textDocument.text || '');
  } else if (msg.method === 'textDocument/didChange') {
    const uri = msg.params.textDocument.uri;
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
