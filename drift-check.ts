import { Remote as officialRemote, TypertRemoteService as OfficialService } from '@deepseek-ai/dsh-typert-protocol'
import { Remote as shimRemote, TypertRemoteService as ShimService } from 'memory-shim-check'

// Compare only the bare decorator and service members used by this plugin.
type Decorator = <T extends object, A extends unknown[], R>(method: (this: T, ...args: A) => R, context: ClassMethodDecoratorContext<T, (this: T, ...args: A) => R>) => void
const officialDecorator: Decorator = officialRemote
const shimDecorator: Decorator = shimRemote
type Binding = Pick<OfficialService['typertRemote'], 'serviceKey' | 'namespace'>
declare const shimBinding: ShimService['typertRemote']
const binding: Binding = shimBinding
void [officialDecorator, shimDecorator, binding]
