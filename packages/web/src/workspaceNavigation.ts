/** 切工作区成功后的统一去向：回首页，清掉旧工作区的 `?session=` 深链。 */
export function 回到首页(): void {
  location.href = '/'
}
