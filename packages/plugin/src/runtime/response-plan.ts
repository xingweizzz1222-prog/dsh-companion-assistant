import {dialogueMode,light,dialogueHints,type DialogueMode} from './dialogue-intent.js'

// The model never writes instructions into the assistant's context. Validate
// each independent axis before choosing from local, bounded response cues.
const tones=['plain','warm','fun','tired','mixed'] as const
const leads=['listen','ask','first','steps','idea','open'] as const
export type Axes={tone:typeof tones[number];lead:typeof leads[number];certainty:'clear'|'unsure'}
export function validAxes(obj:Record<string,unknown>):obj is Record<string,unknown>&Axes {
  return tones.some(t=>t===obj.tone) && leads.some(l=>l===obj.lead) && (obj.certainty==='clear'||obj.certainty==='unsure')
}
export type Correction='listen'|'help'|'explain'|'stop'
function own(text:string) {
  return text.replace(/“[^”]*”|「[^」]*」|『[^』]*』|"[^"]*"|‘[^’]*’/gu,' ').trim()
}
export function responseCorrection(text:string):Correction|undefined {
  const q=own(text)
  if(/^(?:他说|她说|朋友说|如果|假如|例如|比如)|(?:转述|举个例子|复述|翻译)/u.test(q))return
  if(/(?:先不(?:查|改|排查|继续|折腾|分析)了|停止(?:排查|分析)|先到这[儿里]?|不聊了|就到这)[呀吧啊了\s。！!]*$/u.test(q))return 'stop'
  if(/(?:我(?:只|就|只是|就是)(?:想|是想)?(?:听|知道|问|了解).{0,9}(?:原因|理由|为什么|为啥|思路)|(?:没让|没叫|别急着|不是让)你.{0,5}(?:改|重写|动手))/u.test(q))return 'explain'
  if(/(?:别光|别只|不用再|不是让你)(?:顾着)?(?:安慰|附和|鼓励)|(?:你怎么不|你咋不|倒是|我是让你).{0,8}(?:帮我|解决|想办法|想想|排查)/u.test(q))return 'help'
  if(/(?:我(?:就|只|只是|就是)(?:想|是想)?(?:吐槽|抱怨|说说|分享|嘚瑟)|别(?:再)?(?:给我)?(?:列计划|分析|提建议|排查)|不用(?:再)?(?:给我)?(?:分析|建议|出主意)|听我说就好)/u.test(q) &&
    !/(?:但|不过|还是|现在|然后|接下来|[，,。]).{0,10}(?:帮我|请你|怎么办|先看哪|先查哪)/u.test(q))return 'listen'
}

export function resolveMode(query:string,model:DialogueMode,axes:Axes,previous?:Correction):DialogueMode {
  const q=own(query)
  const repair=responseCorrection(q)
  if(repair==='stop')return 'stop'
  if(repair==='listen')return 'vent'
  if(repair==='help'||repair==='explain')return 'solve'
  const mode=dialogueMode(query,model)
  if(mode==='verify'||mode==='stop')return mode
  if(/(?:可以|能|应该|够|算).{0,7}(?:验收|交付|上线)|(?:验收|交付|上线).{0,6}(?:行吗|够吗|可以吗|还差)/u.test(q))return 'decide'
  if(/(?:先(?:看|查|按|改|试|排查)哪|怎么(?:解决|修复|排查|处理|操作)|咋(?:解决|处理|排查)|帮我(?:看看|想想|查|做|写)|下一步.{0,5}(?:怎么|干啥|是什么)|我换哪个)/u.test(q))return 'solve'
  if(mode==='recall')return mode
  if(axes.certainty==='unsure' && !/[?？]|帮我|请你|怎么|咋|能否|哪[个里]|为什么/u.test(q)){
    if(previous==='listen')return 'vent'
    if(previous==='help')return 'solve'
  }
  if(light(mode) && (axes.lead==='first'||axes.lead==='steps') &&
    /(?:我该|我应该|帮个忙|给个|看哪|怎么办|怎么做|如何|能不能帮|我得先)/u.test(q))return 'solve'
  return mode
}

export function guidance(mode:DialogueMode,a:Axes,q:string):string {
  const repair=responseCorrection(q)
  if(mode==='stop')return dialogueHints.stop
  if(repair==='listen')return '刚才参与太多了，顺着这句话回应，停下分析和建议，不再追问。'
  if(repair==='explain')return '先解释原先的理由和取舍，没有改动授权，不主动改写或给替代方案。'
  if(mode==='verify'||mode==='recall')return dialogueHints[mode]
  if(repair==='help')return '对方现在需要实际帮助。'
  const tone=a.tone==='fun'&&!/严肃|正经|认真|别闹|别开玩笑|别调侃/u.test(q)?'语气轻松。':
    a.tone==='tired'?'对方有些累。':a.tone==='mixed'?'情绪可能复杂。':''
  const evidence=mode==='solve'?'区分已知现象和待验证的原因。':''
  if(a.certainty==='unsure')return tone+'目的还不确定，以原话为准，无须例行追问。'+evidence
  const purpose={
    share:'在分享近况。',vent:'在说自己的遭遇。',play:'在开玩笑。',
    solve:'有具体问题需要处理。',decide:'在征求判断。',explore:'在探索可能性。',neutral:'',
  }
  return tone+purpose[mode]+evidence
}
