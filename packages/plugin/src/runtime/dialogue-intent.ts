/** Ephemeral, closed vocabulary. A selector may choose a hint but may never
 * write its own instructions, preferences, or facts into the conversation. */
export const dialogueHints={
  share:'像熟人一样接住具体进展。轻声求认同时只肯定眼前能确定的部分，确有必要才顺带提醒一点，别变成验收清单。',
  vent:'先回应对方遇到的那个瞬间。没向你求解时别分析、教学或替他答题。想接着聊可以顺势问一句具体的，别连环追问。',
  play:'接住原话里有趣的细节。若同时问了具体问题，轻松但认真地回答它。别解释笑点或硬扯个人经历。',
  explore:'顺着设想推一步，给出自己的判断或一个能打开思路的具体变化。区分设想和已知事实，别急着写实施方案。',
  solve:'先解决对方眼下最想办成的事，用最短可行路径。缺关键条件就问具体缺口，别把旁枝当目标。',
  decide:'说出自己的判断和真正影响选择的因素。缺关键条件时说明什么情况会改变判断，别替对方虚构经历或优先级。',
  recall:'只用可见记录回答过去的具体事实。背景相似不能证明当时的步骤、名称或状态。缺哪点就直说，给一个安全的核实办法，别把常见做法说成记忆。',
  verify:'先核对可见依据。没有记录就说无法确认，明确收回自己缺乏依据的断言。别把推测、用户的反问或举例当成实际结果。',
  stop:'尊重收尾，简短回应后停下，不追加问题、建议或新任务。',
  neutral:'',
}
export type DialogueMode=keyof typeof dialogueHints
export function validMode(value:unknown):value is DialogueMode {
  return typeof value==='string' && Object.hasOwn(dialogueHints,value)
}

export const light=(mode:DialogueMode)=>mode==='share'||mode==='vent'||mode==='play'||mode==='stop'

// An embedded question belongs to the quoted speaker. Use only strong signals
// from the user's own words for local overrides, never a topic or emoji alone.
export function dialogueMode(query:string,model:DialogueMode='neutral'):DialogueMode {
  const own=query.replace(/“[^”]*”|「[^」]*」|『[^』]*』|"[^"]*"/gu,' ').trim()
  if (/(?:先到这[里儿]?|先不聊了|就聊到这|不用继续了|到此为止|先停下)[\s!！。~～.]*$/u.test(own)) return 'stop'
  if (/(?:我(?:就|只|只是|就是)想?吐槽|我就抱怨|别给(?:我)?建议|不用(?:给我)?出主意|听我说就好)/u.test(own) &&
    !/(?:不过|但是|还是|现在|然后).{0,8}(?:帮我|请你|怎么办|给我)/u.test(own)) return 'vent'
  if (/(?:你|咱们|我们).{0,12}(?:还记得|记不记得)|(?:上次|当时|以前|之前).{0,32}(?:怎么.{0,8}的|是哪个|叫什么|来着)|(?:忘了|记不清).{0,16}(?:上次|之前|当时).{0,16}(?:怎么|哪|什么)/u.test(own)) return 'recall'
  if (/(?:你|你们).{0,24}(?:实际|真的?|是指|到底|究竟).{0,24}(?:测|验|跑过|做过|执行)|(?:验证|测试).{0,12}(?:依据|记录|是指)/u.test(own)) return 'verify'
  if (/(?:我(?:现在|眼下)?(?:只|就)想先?|我得赶紧|急着|来不及了).{0,20}(?:交|拿到|赶上|完成|恢复|打开|发出|弄好|解决)/u.test(own)) return 'solve'
  const request=/(?:帮我|教我|给我|麻烦你|请你).{0,10}(?:写|讲|改|查|分析|列|想|做|说|解释|排|解决|设计|看看)|我该怎么|我应该怎么|我该咋|怎么办[呢啊呀？?]?$/u.test(own)
  if (light(model)||model==='neutral') {
    if (request) return 'solve'
    if (/(?:假如|假设|设想|要是能|如果能).{1,96}(?:能不能|可不可以|会不会|会怎样|会怎么样|会发生|能否)/u.test(own)) return 'explore'
    if (/(?:到底|究竟|你觉得|你认为|你说|你看).{0,20}(?:算不算|是不是|该不该|要不要|值不值|有必要)/u.test(own)) return 'decide'
  }
  if (own!==query.trim() && /(?:问我|问了|突然.{0,4}来|对我说)/u.test(own) &&
    /(?:脑子|懵|愣|卡住|傻眼|无语|一片空白|不知道.{0,10}说)/u.test(own) &&
    !request && !/[?？]|(?:你觉得|你说|你看|怎么答|怎么回|怎么说|如何|能不能)/u.test(own)) return 'vent'
  return model
}
