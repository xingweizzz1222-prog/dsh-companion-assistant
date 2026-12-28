import {createElement as h,useEffect,useRef,useState} from 'react'
import type {MemoryOverview,MemoryRow} from '../src/memory/management.js'
import {type Api,group,icon,storageMessage,title} from './shared.js'

const categories={
  communication:['沟通偏好','message'],learning:['学习方式','book'],habits:['行为习惯','habit'],
  background:['个人背景','user'],goals:['个人目标','flag'],interests:['兴趣爱好','heart'],views:['观点','pin'],
} as const
const tabs={active:'用户画像',review:'待确认',pending:'待观察',conflicted:'已暂停',recent:'近期更新'}
const empty={active:'还没有长期记忆',pending:'暂无待观察内容',review:'暂无待确认内容',conflicted:'没有已暂停的记忆',recent:'暂无更新'}
function section(row:MemoryRow){
  return row.status==='pending' && row.conflict?'review':row.status
}
const errors:Record<string,string>={
  INVALID:'请输入单行记忆，长度为 1 到 500 个字符。',SENSITIVE:'内容可能包含敏感信息，请修改后再保存。',
  RULE:'请用一句简短的回答偏好表述，避免敏感信息、操作指令和临时要求。',
  STALE:'记忆已变化或插件已重启。请刷新后重新核对。',DUPLICATE:'已有相同的记忆。',
  CONFLICT:'这个主题已有明确偏好，请直接纠正当前生效的那条。',UNCHANGED:'内容没有变化。',
  DENIED:'当前身份没有管理记忆的权限。'
}
const dateFormat=new Intl.DateTimeFormat('zh-CN',{year:'numeric',month:'long',day:'numeric'})
type Tab=keyof typeof tabs
type View=MemoryOverview & {use:boolean}
type Mode='view'|'correct'|'delete'|'discard'|'clear'|'approve'|'category'

function attribution(row:MemoryRow){
  if(row.status==='pending' && row.conflict)return '同一主题存在不同说法'
  if(row.source==='inferred')return row.groups?(row.status==='pending'?'观察到 ':'从 ')+row.groups+' 个独立场景'+
    (row.status==='pending'?'':'推断'):'场景依据不足'
  return {manual:'你主动要求记住',corrected:'你已纠正',declared:'你明确说过'}[row.source]
}
function evidence(row:MemoryRow) {
  const pending=row.status==='pending',paused=row.status==='conflicted'
  const heading=paused?'为什么暂停使用？':pending?'为什么还在观察？':row.source==='inferred'?'为什么这样判断？':'记忆来源'
  const text=paused?'后续出现了不同要求。这条旧记忆已停止用于回答。':
    pending && row.conflict?'这个主题有不同的说法。请核对后确认或拒绝，当前不参与回答。':
    pending?'尚未得到两个独立场景的支持。同一场景的重复表达只算一次。':
    row.source==='inferred'?'不同场景中出现了相同的要求。这条习惯仅在相关任务中作为参考。':
    row.source==='manual'?'你曾明确要求记住这条信息。':
    row.source==='corrected'?'你已亲自确认或纠正这条内容。旧证据不再用于这条记忆。':
    '你曾在对话中直接表达这条信息，插件将它记录为长期记忆。'
  return h('div',{className:'dm-info'},h('strong',null,heading),h('p',null,text),
    !!row.scenes.length && h('div',{className:'dm-scenes'},row.scenes.map((scene,i)=>
      h('span',{key:i},scene.label,h('time',{dateTime:scene.date},dateFormat.format(new Date(scene.date)))))),
    row.automatic && h('p',null,'每份待观察证据最多保留 30 天。'))
}

export function ManagementPage({api}:{api:Api}){
  const [data,setData]=useState<View>()
  const [tab,setTab]=useState<Tab>('active')
  const [category,setCategory]=useState<MemoryRow['category']>('communication')
  const [opened,open]=useState('')
  const [mode,setMode]=useState<Mode>('view')
  const [draft,edit]=useState('')
  const [notice,notify]=useState('')
  const [error,fail]=useState('')
  const [busy,setBusy]=useState(true)
  const sequence=useRef(0)
  const working=useRef(false)
  const editor=useRef<HTMLTextAreaElement>(null)
  const confirming=mode!=='view'
  const locked=busy||confirming
  function reset(){
    setMode('view');edit('');notify('');fail('')
  }
  async function refresh(success=''){
    const current=++sequence.current
    setBusy(true)
    try {
      const response=await api.memoryOverview()
      if(current!==sequence.current)return
      if(!response.ok)throw Error()
      const value=JSON.parse(response.value)
      if(value.error){
        setData(undefined)
        fail(errors[value.error]??storageMessage(value.storage))
        return
      }
      setData(value)
      fail('');notify(success)
    }catch{
      if(current===sequence.current){
        setData(undefined);fail((success?success+' ':'')+'无法读取记忆，请刷新。')
      }
    }finally{
      if(current===sequence.current){setBusy(false);working.current=false}
    }
  }
  useEffect(()=>{void refresh();return ()=>{sequence.current++}},[])
  useEffect(()=>{if(mode==='correct'||mode==='approve')editor.current?.focus()},[mode])
  async function submit(row?:MemoryRow){
    if(!data || working.current || busy || mode==='view')return
    const payload=mode==='category'?{confirmed:true,category}:mode==='approve'?{id:row?.id,content:draft.trim()}:
      mode==='clear'?{confirmed:true}:mode==='discard'?{id:row?.id}:
      {id:row?.id,revision:row?.revision,...(mode==='correct'?{content:draft.trim()}:{})}
    const order=++sequence.current
    working.current=true;setBusy(true);fail('')
    try{
      const result=await api.changeMemory(JSON.stringify({token:data.token,action:mode,...payload}))
      if(sequence.current!==order)return
      if(!result.ok)throw Error()
      if(result.value!=='OK'){
        if(result.value==='STORAGE'){
          reset();open('');setData(undefined)
          await refresh()
          return
        }
        fail(errors[result.value]??'无法确认操作结果，请刷新后核对。')
        return
      }
      const success={correct:'已纠正，用户画像已更新。',delete:'已删除记忆。',discard:'已移除观察。',clear:'已清空记忆和临时规则。',
        approve:'已确认并加入用户画像。',category:'已删除该类别的全部记忆与观察。'}[mode]
      reset();open('');setData(undefined)
      if(mode==='correct'||mode==='clear'||mode==='approve')setTab('active')
      await refresh(success)
    }catch{
      if(sequence.current===order)fail('没有收到操作结果，请取消并刷新核对。')
    }finally{
      if(sequence.current===order){working.current=false;setBusy(false)}
    }
  }
  const button=(label:string,action:string,fn:()=>void,kind='dm-btn',symbol?:'edit'|'trash',disabled=busy)=>
    h('button',{type:'button','data-memory-action':action,disabled,onClick:fn,className:kind},symbol && icon(symbol,14),label)
  function confirmation(row?:MemoryRow){
    const editing=mode==='correct'||mode==='approve',clearing=mode==='clear',batch=mode==='category'
    const label=batch?'删除“'+categories[category][0]+'”的全部内容？':mode==='approve'?'确认或修改后加入用户画像':
      clearing?'清空当前 Profile 的全部记忆？':editing?'纠正这条记忆':mode==='discard'?'移除这条观察？':'删除这条记忆？'
    return h('div',{className:'dm-info','data-memory-confirm':mode,role:'group','aria-label':label,
      onKeyDown:(e:{key:string;stopPropagation():void})=>{if(e.key==='Escape'&&!busy){e.stopPropagation();reset()}}},
      h('strong',null,label),
      editing && h('textarea',{ref:editor,'aria-label':'记忆内容',value:draft,rows:3,disabled:busy,maxLength:500,
        onChange:(e:{target:{value:string}})=>{edit(e.target.value);fail('')}}),
      h('p',null,batch?'共 '+data?.items.filter(r=>r.category===category).length+' 条，包含该类画像、已暂停记录和所有候选。保留聊天历史，无法撤销。':
        mode==='approve'?'将作为明确偏好使用。'+(row?.prior?'将替换原记录“'+row.prior+'”。':''):
        clearing?'将清除 '+data?.items.length+' 条记忆和观察，以及临时规则。模型配置、用量、聊天记录和防重放标识摘要会保留。无法撤销。':
        editing?'请保持原主题。保存后按你明确表达的内容使用。'+(row?.rule?'请使用单句回答偏好。':''):
        '操作无法撤销。DSH 中的原始聊天记录会保留。'),
      mode!=='discard' && !!row?.related && h('p',null,'同时移除同一主题下的 '+row.related+' 条候选内容。其他主题不受影响。'),
      error && h('output',{role:'alert'},error),
      h('div',{className:'dm-actions'},button('取消','cancel',reset),
        button(clearing?'确认清空':mode==='approve'?'确认保存':editing?'保存纠正':mode==='discard'?'确认移除':'确认删除','confirm',()=>void submit(row),
          editing?'dm-btn dm-primary':'dm-danger dm-confirm',undefined,busy || (editing&&!draft.trim()))))
  }
  function entry(row:MemoryRow){
    const expanded=opened===row.id, pending=row.status==='pending'
    const symbol=pending?'clock':row.status==='conflicted'?'pause':row.source==='manual'?'pin':
      row.source==='inferred'?'spark':row.source==='corrected'?'edit':'user'
    return h('div',{className:'dm-entry',key:row.id,'data-memory-row':row.status},
      h('button',{className:'dm-line',type:'button','aria-expanded':expanded,disabled:locked,
        onClick:()=>{reset();open(expanded?'':row.id)}},
        h('span',{className:'dm-copy'},h('span',{dir:'auto'},row.content),
          h('span',{className:'dm-meta'},h('span',{className:row.source==='inferred'?'dm-infer':''},icon(symbol,14),attribution(row)),
            tab==='recent' && ' · '+categories[row.category][0]+' · '+tabs[section(row)],
            '·',h('time',{dateTime:row.updatedAt},dateFormat.format(new Date(row.updatedAt))))),icon('arrow')),
      expanded && h('div',{className:'dm-detail'},confirming?confirmation(row):
        h('div',null,evidence(row),h('div',{className:'dm-actions'},
          !pending && button('纠正','correct',()=>{edit(row.content);setMode('correct')},'dm-btn','edit'),
          pending && button('确认或修改','approve',()=>{edit(row.content);setMode('approve')},'dm-btn','edit'),
          button(pending?(row.conflict?'拒绝':'移除'):'删除',pending?'discard':'delete',()=>setMode(pending?'discard':'delete'),'dm-danger','trash')))))
  }
  const list=(key:Tab)=>data?.items.filter(r=>key==='recent'||section(r)===key)
    .sort((a,b)=>b.updatedAt.localeCompare(a.updatedAt)).slice(0,key==='recent'?20:undefined)??[]
  const rows=list(tab)
  const hint=tab==='active'?(data?.use?'':'记忆使用已关闭。已有画像仍保留在本机。'):
    tab==='review'?'同一主题出现不同说法，请核对后再使用。':tab==='recent'?'按更新时间展示最多 20 条现有记录，不保留已删除内容。':
    tab==='pending'?'这些观察还未进入用户画像，回答时不会使用。':'这些旧记忆因出现矛盾而暂停使用。纠正后可以重新进入画像。'
  return h('section',{'data-dsh-memory':'','data-memory-management':'','aria-busy':busy},
    title('记忆管理',()=>{reset();open('');void refresh()},locked,true),
    !confirming && h('output',{role:error?'alert':'status','aria-live':'polite'},error||notice||(busy?'正在读取记忆…':'')),
    data && h('div',null,h('div',{className:'dm-tabs',role:'group','aria-label':'记忆分类'},
      (Object.keys(tabs) as Tab[]).map(key=>h('button',{key,type:'button','data-memory-tab':key,'aria-pressed':tab===key,disabled:locked,
        onClick:()=>{reset();open('');setTab(key)}},tabs[key],h('span',null,list(key).length)))),
    !!hint && !!rows.length && h('p',{className:'dm-info dm-space'},hint),
    !rows.length && h('p',{className:'dm-zero'},empty[tab]),
    tab==='recent'?rows.length>0 && group('最近更新',rows.map(entry),'clock'):
    (Object.keys(categories) as MemoryRow['category'][]).map(key=>{
      const matching=rows.filter(r=>r.category===key)
      return matching.length?group(categories[key][0],h('div',null,
        mode==='category' && category===key && confirmation(),matching.map(entry)),categories[key][1],
        button('删除整个类别','category',()=>{reset();open('');setCategory(key);setMode('category')},'dm-batch',undefined,locked)):null
    }),
    mode==='clear'?h('div',{className:'dm-space'},confirmation()):
      h('div',{className:'dm-foot'},'本次会话的临时规则不进入画像。',
        button('清空全部记忆','clear',()=>{reset();open('');setMode('clear')},'dm-clear',undefined,locked))))
}
