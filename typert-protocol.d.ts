// Build-time generator declarations. Runtime and compilation use the npm package.
declare module '@deepseek-ai/dsh-typert-protocol' {
  export abstract class TypertRemoteService {
    readonly typertRemote: { readonly service: TypertRemoteService; readonly serviceKey: string; readonly namespace: string }
    protected constructor(ctx: unknown, serviceKey: string, options?: { readonly namespace?: string })
  }
  export function Remote<This extends object, Args extends unknown[], Result>(method: (this: This, ...args: Args) => Result, context: ClassMethodDecoratorContext<This, (this: This, ...args: Args) => Result>): void
  export class RemoteError extends Error { constructor(code: string, message: string, data: object) }
}
