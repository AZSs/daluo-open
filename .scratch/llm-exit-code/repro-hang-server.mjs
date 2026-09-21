import { createServer } from 'node:http'
// 接了连接就挂着（永不响应）——确定性触发首字节超时
createServer((req, res) => { void req; void res /* 故意不 respond */ }).listen(34599, '127.0.0.1', () => console.log('hang server on 34599'))
