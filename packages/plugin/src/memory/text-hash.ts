// Host-only Node 24 binding. Topic IDs and input provenance never contain the raw text.
declare const process: {
  getBuiltinModule(name: 'node:crypto'): { hash(algorithm: 'sha256', input: string, encoding: 'hex'): string }
}
export function textHash(text: string): string {
  return process.getBuiltinModule('node:crypto').hash('sha256', text, 'hex')
}
