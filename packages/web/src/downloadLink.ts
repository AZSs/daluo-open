/**
 * **预览栏的「下载」链接**（`T-02`）——交付给用户的产物要能真的拿走。
 *
 * 为什么单独一个纯函数：`Preview.tsx` 是 JSX，判据碰不到里面的字符串；把「链接长什么样」抽出来，
 * 「路径要不要 encode、`download` 属性给什么名字」这两条就能直测（与 `openFile.ts` 同一手法）。
 */
export function 下载链接(path: string): { href: string; download: string } {
  /**
   * 名字取 basename：`download` 只认文件名的语义，把整条相对路径塞进去，浏览器会存成带目录的名字
   * （部分浏览器还会直接忽略这个属性）。取不到 basename 时退回 `file`（不能给空串——空 `download`
   * 等于「用 URL 的最后一段」，而我们刚把整条路径 encode 进 query，那样会存成一个怪名字）。
   */
  const 末段 = path.split('/').filter((x) => x !== '').at(-1) ?? ''
  return { href: `/file/raw?path=${encodeURIComponent(path)}`, download: 末段 === '' ? 'file' : 末段 }
}
