import {execFileSync} from 'node:child_process'
import {mkdtempSync,mkdirSync,readFileSync,writeFileSync,readdirSync} from 'node:fs'
import {fileURLToPath} from 'node:url'
import {join} from 'node:path'

const root=fileURLToPath(new URL('./',import.meta.url))
const tmp=join(root,'runtime')
mkdirSync(tmp,{recursive:true})
const dir=mkdtempSync(join(tmp,'offline-'))
const run=(...args)=>execFileSync(process.execPath,args,{cwd:root,windowsHide:true,stdio:'inherit'})
const compile=(...entries)=>run('node_modules/typescript/bin/tsc',...entries,'--target','ES2022','--lib','ESNext,DOM',
  '--module','NodeNext','--moduleResolution','NodeNext','--strict')
run('build.mjs')
run('node_modules/typescript/bin/tsc','-p','tsconfig.memory.json')
compile('packages/plugin/src/runtime/retrieval.ts','--outDir','runtime/retrieval-test')
// The legacy semantic tests require a restricted build without the write API.
// Preserve their original paths relative to a private scratch directory.
mkdirSync(join(dir,'tests'))
mkdirSync(join(dir,'semantic-evaluation'))
compile('packages/plugin/src/runtime/trusted-input.ts','packages/plugin/src/semantic/semantic-evaluator.ts',
  '--outDir',join(dir,'semantic-build'))
for(const entry of ['tests/semantic.test.mjs','semantic-evaluation/runner.mjs']){
  writeFileSync(join(dir,entry),readFileSync(join(root,entry)))
}
const tests=['tests','tests/mvp4d','tests/mvp5a','tests/mvp5a2','tests/mvp5a3','tests/mvp5a4','tests/mvp5a5','tests/mvp5a6'].flatMap(path=>readdirSync(join(root,path))
  .filter(f=>f.endsWith('.test.mjs')&&f!=='semantic.test.mjs').map(f=>join(path,f)))
run('--test','--test-reporter=spec',...tests,join(dir,'tests/semantic.test.mjs'))
