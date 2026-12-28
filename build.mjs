import { execFileSync } from 'node:child_process'
import { copyFile, readFile, writeFile } from 'node:fs/promises'
import { build } from 'esbuild'
import { WorkspaceTypertGenerator, writeWorkspaceArtifacts } from '@deepseek-ai/dsh-typert-generator'

const root = 'packages/plugin'
const shim = await readFile('typert-protocol.d.ts', 'utf8')
await writeFile('shim-check-generated.d.ts', shim.replace("declare module '@deepseek-ai/dsh-typert-protocol'", "declare module 'memory-shim-check'"))
execFileSync(process.execPath, ['node_modules/typescript/bin/tsc', 'drift-check.ts', 'shim-check-generated.d.ts', '--target', 'ES2022', '--lib', 'ESNext,DOM', '--module', 'NodeNext', '--moduleResolution', 'NodeNext', '--strict', '--noEmit'], { stdio: 'inherit' })
const artifacts = new WorkspaceTypertGenerator(process.cwd()).generate(['dsh-memory-plugin'], ['host'])
if (!artifacts[0]?.remote) throw new Error('Remote descriptor missing')
writeWorkspaceArtifacts(process.cwd(), artifacts)
execFileSync(process.execPath, ['node_modules/typescript/bin/tsc', `${root}/src/index.ts`, '--target', 'ES2022', '--lib', 'ESNext,DOM', '--module', 'NodeNext', '--moduleResolution', 'NodeNext', '--strict', '--declaration', '--outDir', `${root}/lib`], { stdio: 'inherit' })
for (const file of ['sqlite-repository.mjs','sqlite-repository.d.mts'])
  await copyFile(`${root}/src/memory/${file}`, `${root}/lib/memory/${file}`)
execFileSync(process.execPath, ['node_modules/typescript/bin/tsc', 'typecheck.ts', '--target', 'ES2022', '--lib', 'ESNext,DOM', '--module', 'NodeNext', '--moduleResolution', 'NodeNext', '--strict', '--noEmit'], { stdio: 'inherit' })
execFileSync(process.execPath, ['node_modules/typescript/bin/tsc', `${root}/client.ts`, '--target', 'ES2022', '--lib', 'ESNext,DOM', '--module', 'NodeNext', '--moduleResolution', 'NodeNext', '--strict', '--skipLibCheck', '--noEmit'], { stdio: 'inherit' })
const output = await build({ entryPoints: [`${root}/client.ts`], bundle: true, format: 'cjs', platform: 'browser', external: ['react'], write: false })
await writeFile(`${root}/lib/client.js`, `window.__ModuleLoader__.load({id:"dsh-memory-plugin",factory(require){const module={exports:{}};\n${output.outputFiles[0].text}\nreturn module.exports;}});\n`)
