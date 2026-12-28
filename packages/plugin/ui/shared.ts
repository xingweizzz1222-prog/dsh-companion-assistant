import {createElement as h, type ReactNode} from 'react'
import type {TypertRemoteNamespaceMap} from '@deepseek-ai/dsh-typert-protocol'
import {styles} from './styles.js'

export type Api=TypertRemoteNamespaceMap['memoryDiagnostics']

const paths={
  book:'M12 6Q7 3 2 5v14q5-2 10 1 5-3 10-1V5q-5-2-10 1v14M5 9l4 1M5 13l4 1',
  model:'M8 3h8v3H8zM4 9h16v11H4zM12 6v3M8 13v2m8-2v2M1 12v5m22-5v5',
  refresh:'M20 5v6h-6M4 19v-6h6M20 11a8.3 8.3 0 0 0-15-4m-1 6a8.3 8.3 0 0 0 15 4',
  disk:'M5 4h14l3 10v6H2v-6zM2 14h20m-5 3h1m-5 0h1',
  user:'M20 21a8 8 0 0 0-16 0M16.5 7.5a4.5 4.5 0 1 1-9 0 4.5 4.5 0 0 1 9 0',
  pin:'M6 3h12v18l-6-4-6 4z',
  edit:'M13 6l5 5M4 20l1-5L17 3q1-1 2 0l2 2q1 1 0 2L9 19z',
  trash:'M3 6h18m-12 0V3h6v3M5 6l1 15h12l1-15M10 10v7m4-7v7',
  arrow:'M7 10l5 5 5-5',
  spark:'M10 3c0 6 3 9 8 9-5 0-8 3-8 9 0-6-3-9-8-9 5 0 8-3 8-9m9-2v6m-3-3h6',
  message:'M4 4h16v12H9l-5 4zM8 8h8m-8 4h5',
  flag:'M5 22V3m0 1q4-2 8 0t7 0v10q-4 2-7 0t-8 0',
  heart:'M12 21 3 12C-2 5 7-1 12 6c5-7 14-1 9 6z',
  clock:'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0M12 7v5l4 2',
  habit:'M3 6l2 2 4-5m3 3h9M3 16l2 2 4-5m3 3h9',
  pause:'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0M10 9v6m4-6v6',
}
export function icon(name:keyof typeof paths,size=16,active=false){
  return h('svg',{width:size,height:size,viewBox:'0 0 24 24',fill:'none',stroke:'currentColor',
    strokeWidth:active?2:1.7,strokeLinecap:'round',strokeLinejoin:'round','aria-hidden':true},
    h('path',{d:paths[name]}))
}
export function storageMessage(code?:string) {
  const reasons:Record<string,string>={
    BUSY:'另一个 DSH 实例正在使用当前记忆库。请关闭占用它的实例后重新启用插件。',
    PROFILE:'无法确认当前 DSH 配置目录。请检查 Profile 后重新启用插件。',
    MISMATCH:'记忆文件不完整或版本不匹配。请保留原文件，检查是否还原过旧备份。',
    DAMAGED:'记忆库损坏或格式不兼容。请保留原文件，避免覆盖。',
    FULL:'本地存储空间不足。请释放磁盘空间后重新启用插件。'
  }
  return '记忆已暂停，聊天可继续。'+(reasons[code??'']??'记忆库不可用，请检查本地目录后重新启用插件。')
}
export function title(text:string,refresh:()=>void,disabled:boolean,local=false) {
  const label=local?'刷新记忆':'刷新配置与用量'
  return h('div',{className:'dm-heading'},h('style',null,styles),h('h2',null,text),
    local && h('span',{className:'dm-meta'},icon('disk',15),'本地存储'),
    h('button',{type:'button',className:'dm-refresh','aria-label':label,title:label,disabled,onClick:refresh},icon('refresh')))
}
export function group(name:string,rows:ReactNode,symbol?:keyof typeof paths,action?:ReactNode) {
  return h('section',{key:name,className:'dm-group'},h('h3',null,symbol && icon(symbol,15),name,action),
    h('div',{className:'dm-box'},rows))
}
