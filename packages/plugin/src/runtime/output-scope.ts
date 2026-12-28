// Restrict output only for a request addressed to the assistant. Quoted
// instructions, code and reports of what someone did are common in bug reports.
const quoted=/“[^”]*”|「[^」]*」|『[^』]*』|‘[^’]*’|"[^"\n]*"|'[^'\n]*'|\x60{3}[\s\S]*?\x60{3}|\x60[^\x60\n]*\x60/gu
const address=/^(?:(?:仅|只限?)?(?:本轮|这次|这回|这一轮|这一次|本次|这条|接下来|现在))?\s*(?:麻烦|请|我希望|希望|要求)?(?:你|助手)?(?:在回答时|回答时|的回答|的回复|就|直接|务必|必须|最后|最终|答案|结果|回复|回答|输出|格式|结论)?\s*/u
const directive=/^(?:(?:只|仅)(?:能|需|需要|要)?(?:输出|给|说|返回|回复|回答|写|发|保留|用一句话)(?!了|过|着|的|给他|给她)|不要(?:任何)?(?:格式|前缀)|仅此一次)/u
const suspend=/^(?:仅|只限?)?(?:本轮|这次|这回|这一轮|这一次|本次)[，,：:\s]*(?:忽略|不按|不遵守|不用|暂停)(?:之前的|所有|原来的)?(?:要求|偏好|规则|规矩|约定)/u

export function strictOutput(query:string) {
  const text=query.trim().replace(quoted,'…')
  if (suspend.test(text))return true
  return text.split(/[，,。！？!?；;\n：:]/u).some(part=>directive.test(part.trim().replace(address,'')))
}
