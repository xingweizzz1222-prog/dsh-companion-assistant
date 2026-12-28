import { createElement as h, useState, useEffect, useRef } from 'react'
import contribution from './lib/typert.remote-client.js'
import type { TypertRemoteNamespaceMap } from '@deepseek-ai/dsh-typert-protocol'
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-api-gateway/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-settings/client'
import {ManagementPage} from './ui/management.js'
import {group,icon,storageMessage,title} from './ui/shared.js'

type Api = TypertRemoteNamespaceMap['memoryDiagnostics']
const reason:Record<string,string>={
  STARTUP:'重启后需要核对模型',CATALOG:'读取模型目录失败',UNAVAILABLE:'所选模型已不可用或发生变化',
  'llm/adapters-updated':'DSH 模型服务已变更','loader/volatile-update':'服务配置已更新',
  'credentials/reference-updated':'凭据引用已变化','credentials/record-updated':'凭据已更新',
  'deepseek-account/signed-out':'账号已退出','deepseek-account/session-expired':'登录已过期',
  TIMEOUT:'等待提取超时',NETWORK:'网络连接失败',BALANCE:'服务商提示余额不足',CREDENTIAL:'供应商拒绝访问',
  LIMIT:'供应商限制了请求频率',FORMAT:'模型结果未通过校验',WRITE:'本地写入失败',FAILED:'提取未完成，请检查模型服务',
}

// DSH supplies these services to the browser-side Cordis context.
export const inject = ['remote', 'slots']
export async function apply(ctx: Context): Promise<void> {
  await ctx.remote.$mount(contribution)
  ctx.inject(['remote', 'remote.memoryDiagnostics', 'slots'], (child: Context) => {
    const api: Api = child.remote.memoryDiagnostics
    child.slots.inject('settings.section', () => child.slots.register({
      name: 'settings.section', id: 'dsh-memory-management', order: 97, label: '记忆管理',
    }, ()=>h(ManagementPage,{api})))

    child.slots.inject('settings.section', () => child.slots.register({
      name: 'settings.section', id: 'dsh-memory-model', order: 98, label: '记忆模型',
    }, ModelPage))

    for(const [id,symbol] of [['dsh-memory-management','book'],['dsh-memory-model','model']] as const){
      child.slots.inject('settings.section.icon',()=>child.slots.register({
        name:'settings.section.icon',id,
      }, ({size,active})=>icon(symbol,size,active)))
    }

    type Meter = { calls:number; input:number; output:number; missing:number }
    type State = {
      pauses?:string[];lastFailure?:string;smart?:boolean;recent?:boolean;selectionFailure?:string
      config: {providerId:string; modelId:string; autoMemoryEnabled:boolean; memoryUseEnabled:boolean; configRevision:number}
      providers:string[]; models:{model:string; key:string; adapter:string; endpoint:string}[]
      instanceId:string; authorized:boolean; authorizationRevision:number; day:Meter; month:Meter; status:string; error?:string; storage?:string
    }
    function ModelPage():ReturnType<typeof h> {
      const [state,setState]=useState<State>()
      const [draft,setDraft]=useState<State['config']>()
      const [smart,setSmart]=useState(false)
      const [recent,setRecent]=useState(false)
      const [message,notify]=useState('')
      const [busy,setBusy]=useState(false)
      const sequence=useRef(0)
      async function refresh(provider?:string, success='') {
        const revision=++sequence.current
        setBusy(true)
        try {
          async function read(id:string):Promise<State> {
            const result=await api.modelState(id)
            if (!result.ok) throw Error()
            const value=JSON.parse(result.value)
            if (value.error==='MEMORY_STORAGE') throw new Error('STORE_'+value.storage)
            if (value.error) throw Error()
            return value
          }
          let value=await read(provider??'')
          if (provider===undefined && value.config.providerId) value=await read(value.config.providerId)
          if (revision!==sequence.current) return
          if (provider!==undefined && draft && (value.config.configRevision!==draft.configRevision || value.instanceId!==state?.instanceId))
            throw Error()
          setState(value)
          setSmart(provider===undefined && value.smart===true)
          setRecent(provider===undefined && value.recent===true)
          setDraft(provider===undefined || !draft ? value.config : {...draft,providerId:provider,modelId:''})
          notify(success)
        } catch (e) {
          if (revision===sequence.current) {
            setState(undefined)
            const fault=e instanceof Error && /^STORE_([A-Z]+)$/.exec(e.message)
            notify(fault?storageMessage(fault[1]):'无法读取或配置已变化，请刷新。')
          }
        } finally { if (revision===sequence.current) setBusy(false) }
      }
      useEffect(()=>{ void refresh(); return ()=>{sequence.current++} },[])
      const route=state?.models.find(r=>r.model===draft?.modelId)
      async function save() {
        if (!state || !draft) return
        const revision=++sequence.current
        setBusy(true)
        try {
          const result=await api.saveModel(JSON.stringify({instanceId:state.instanceId,config:draft,routeKey:route?.key??'',
            authorizationRevision:state.authorizationRevision,smart:smart && draft.memoryUseEnabled,
            recent:recent && smart && draft.memoryUseEnabled}))
          if (revision!==sequence.current) return
          if (!result.ok || result.value!=='OK') throw Error()
          await refresh(undefined,'已保存')
        } catch {
          if (revision===sequence.current) { setBusy(false); notify('未确认保存成功，请刷新后核对授权。') }
        }
      }
      const option=(value:string)=>h('option',{key:value,value},value)
      const meter=(label:string,v:Meter)=>h('div',{className:'dm-setting',key:label},
        h('span',null,label+' '+v.calls+' 次，已报告输入 '+v.input+' Token，输出 '+v.output+' Token，缺失用量 '+v.missing+' 次'))
      const setting=(label:string,hint:string,control:ReturnType<typeof h>)=>h('label',{className:'dm-setting',key:label},
        h('span',{className:'dm-copy'},label,h('span',{className:'dm-meta'},hint)),control)
      const toggle=(key:'autoMemoryEnabled'|'memoryUseEnabled',label:string)=>h('input',{type:'checkbox',role:'switch',
        className:'dm-switch','aria-label':label,checked:!!draft?.[key],
        onChange:()=>{if(draft){
          if(key==='memoryUseEnabled' && draft[key]){setSmart(false);setRecent(false)}
          setDraft({...draft,[key]:!draft[key]})
        }}})
      return h('section',{'data-memory-model':'','data-dsh-memory':'','aria-busy':busy},
        title('记忆模型',()=>void refresh(),busy),
        h('output',{'aria-live':'polite',role:message && message!=='已保存'?'alert':'status'},busy?'正在读取或保存配置…':message),
        state && draft && h('fieldset',{disabled:busy},
          h('p',{className:'dm-note dm-space'},'当前模型 '+(state.config.providerId ? state.config.providerId+' / '+state.config.modelId : '未选择')
            +' · '+(state.authorized?'提取已授权':state.config.autoMemoryEnabled?'提取已暂停，请重新保存授权':'自动提取已关闭')),
          state.config.autoMemoryEnabled && (!state.authorized || state.lastFailure) &&
            h('p',{className:'dm-info dm-space',role:'status'},!state.authorized
              ?(reason[state.pauses?.[0]??'']??'授权已失效')+'。请核对供应商和模型后重新保存。'
              :'上次提取异常。'+(reason[state.lastFailure!]??'未知错误')+'。刷新可查看最新状态。'),
          group('提取模型',[
            setting('供应商','来自 DSH 的模型服务',h('select',{'aria-label':'供应商',value:draft.providerId,
              onChange:(e:{target:{value:string}})=>void refresh(e.target.value)},
              h('option',{value:''},'不选用'),...state.providers.map(option))),
            setting('模型','用于已勾选的自动记忆或智能选取',h('select',{'aria-label':'模型',value:draft.modelId,
              onChange:(e:{target:{value:string}})=>{setSmart(false);setRecent(false);setDraft({...draft,modelId:e.target.value})}},
              h('option',{value:''},'请选择'),...state.models.map(r=>option(r.model)))),
          ]),
          h('p',{className:'dm-note dm-space'},state.status==='DSH'
            ? (draft.providerId && !state.models.length ? '模型目录暂不可用，请检查 DSH 的供应商配置。' : '使用 DSH 中的模型和凭据。查询目录可能联网，独立提取可能产生费用。')
            : state.status==='NO_AUTHORITY' ? '当前模型服务不可用，自动提取暂停。' : route ? route.adapter+' · '+route.endpoint : '仅列出已核验的测试模型。'),
          group('使用方式',[
            setting('自动记忆','将本轮用户输入发给所选记忆模型。重启或授权失效后需再次保存。',toggle('autoMemoryEnabled','自动记忆')),
            setting('记忆使用','回答时参考相关记忆，这些内容可能发给聊天模型。',toggle('memoryUseEnabled','记忆使用')),
            ...(state.status==='DSH'?[setting('智能选取','本次启动有效。把本轮问题、场景标签和候选记忆的简短线索发给所选模型，可能增加等待和费用。失败时只用本地匹配。',
              h('input',{type:'checkbox',role:'switch',className:'dm-switch','aria-label':'智能选取',disabled:!draft.memoryUseEnabled,
                checked:smart && draft.memoryUseEnabled,onChange:()=>{setRecent(false);setSmart(!smart)}})),
              setting('参考近期对话','仅本次启动。追问时可把同一会话授权后最近两轮的用户短消息发给所选记忆模型，可能增加用量。不含助手回复、附件和工具输出。',
                h('input',{type:'checkbox',role:'switch',className:'dm-switch','aria-label':'参考近期对话',
                  disabled:!smart || !draft.memoryUseEnabled,checked:recent && smart && draft.memoryUseEnabled,
                  onChange:()=>setRecent(!recent)}))]:[]),
          ]),
          state.smart && state.selectionFailure && h('p',{role:'note',className:'dm-info dm-space'},
            '上次智能选取已回退到本地匹配。'+(reason[state.selectionFailure]??'请检查模型服务。')),
          state.status==='DSH' && !state.config.autoMemoryEnabled && !state.config.memoryUseEnabled &&
            h('p',{role:'note',className:'dm-info dm-space'},'共用账号可能混入他人的信息，也可能让他人看到你的记忆。共用前请关闭两个开关。'),
          h('div',{className:'dm-actions'},h('button',{type:'button',className:'dm-btn dm-primary',
            'data-save-model':'',disabled:!route && (draft.autoMemoryEnabled || smart || (!!draft.providerId &&
            (draft.providerId!==state.config.providerId || draft.modelId!==state.config.modelId))),
            onClick:()=>void save()},'确认用途和模型并保存')),
          group('记忆模型用量',[meter('今日',state.day),meter('本月',state.month)]),
          h('p',{className:'dm-note dm-space'},'合计自动提取与智能选取的调用尝试。费用以供应商账单为准。'),
          h('p',{className:'dm-note dm-space'},'当前 Profile 的记忆保存在本地 SQLite 数据库中，未加密。卸载插件默认保留。')))
    }
  })
}
