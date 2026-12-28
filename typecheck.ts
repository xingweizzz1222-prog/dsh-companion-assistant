import type { TypertRemoteNamespaceMap } from '@deepseek-ai/dsh-typert-protocol'
import './packages/plugin/lib/typert.remote-client.js'

declare const api: TypertRemoteNamespaceMap['memoryDiagnostics']
const result: Promise<import('@deepseek-ai/dsh-typert-protocol').RemoteResult<string>> = api.ping(false)
void result
