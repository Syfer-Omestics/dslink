// Installs the plugin into a throwaway DSH, then drives it over its local API.
//   node test/smoke.mjs [ADDRESS]
// Without an address it checks loading, key creation and that ssh starts. With one it also
// registers on this machine (sudo dslink) and opens the cloud workspace.
import {spawn,execFileSync} from 'node:child_process'
import {mkdtempSync,mkdirSync,readFileSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join,resolve} from 'node:path'
import {setTimeout as sleep} from 'node:timers/promises'
import assert from 'node:assert/strict'
const address=process.argv[2]
const dir=mkdtempSync(join(tmpdir(),'dslink-smoke-')),shell=process.platform==='win32'
const env={...process.env,DSH_HOME:join(dir,'home'),DSH_LINK_CONFIG:join(dir,'link dir','config.json')}
mkdirSync(join(dir,'home'))
let child
async function until(what,check,seconds=40){
  for(let i=0;i<seconds*4;i++){const v=await check();if(v)return v;await sleep(250)}
  assert.fail('timeout: '+what)
}
try{
  execFileSync('dsh',['plugin','--profile','web','add',shell?`"${resolve('.')}"`:resolve('.')],{env,shell,stdio:'inherit'})
  let out=''
  child=spawn('dsh',['web','--no-open','--host','127.0.0.1','--port','0'],{env,shell,cwd:dir})
  for(const s of [child.stdout,child.stderr])s.on('data',b=>{out+=b})
  const url=new URL(await until('DSH start',()=>/http:\/\/127\S+/.exec(out)?.[0]))
  const login=await fetch(url,{redirect:'manual'})
  const cookie=login.headers.getSetCookie().map(c=>c.split(';')[0]).join('; ')
  const api=async body=>{
    const r=await fetch(url.origin+'/api/dsh-link',{method:'POST',headers:{cookie,origin:url.origin,'content-type':'application/json','x-link-action':'1'},body:JSON.stringify(body)})
    assert.equal(r.status,200)
    return r.json()
  }
  assert.equal((await fetch(url.origin+'/api/dsh-link',{method:'POST',headers:{'x-link-action':'1'},body:'{"op":"settings"}'})).ok,false,'the local API needs a DSH login')
  const fresh=await api({op:'settings'})
  assert.deepEqual([fresh.address,fresh.pinned,fresh.pub,fresh.managed,fresh.hosts,fresh.sharing],['',false,'',false,[],false])
  assert.match(fresh.lan.code,/^([A-Z2-9]{4}-){4}[A-Z2-9]{4}$/)
  assert.deepEqual([fresh.lan.serve,fresh.lan.members],[false,[]])
  const {dsh,dslink}=await api({op:'status'})
  assert.match(String(dsh),/^\d+\.\d+\.\d+/,'devices compare DSH versions')
  assert.equal(dslink,JSON.parse(readFileSync(new URL('../package.json',import.meta.url),'utf8')).version)
  console.log('plugin loaded in DSH',dsh)
  if(!address){
    const saved=await api({op:'configure',address:'127.0.0.1:9'})
    assert.equal(saved.issue,undefined)
    assert.match(saved.pub,/^ssh-ed25519 /)
    await until('ssh error',async()=>(await api({op:'settings'})).error==='SSH 连接失败，请检查地址和网络')
    console.log('key created, ssh started')
    await api({op:'lan-serve',on:true})
    const lan=await until('local server',async()=>{const s=(await api({op:'settings'})).lan;return s.running&&s.pairing&&s})
    assert.match(lan.pairing.code,/^[A-Z2-9]{4}-[A-Z2-9]{4}$/)
    assert.equal((await api({op:'lan-serve',on:false})).lan.running,false)
    console.log('local server started and stopped')
  }else{
    const {pub}=await api({op:'configure',address})
    await until('waiting for registration',async()=>(await api({op:'settings'})).error==='等待服务端登记公钥')
    console.log(execFileSync('sudo',['dslink','register',pub,'smoke-test'],{encoding:'utf8'}).trim())
    const s=await until('connection',async()=>{const s=await api({op:'settings'});return s.self&&s.hosts.length&&s},15)
    assert.equal(s.self,'smoke-test')
    const {workspaces}=await until('catalog',async()=>{const c=await api({op:'catalog',to:s.hosts[0].id});return c.workspaces&&c},15)
    assert(Array.isArray(workspaces))
    const opened=await fetch((await api({op:'open',to:s.hosts[0].id})).url)
    assert.equal(opened.status,200)
    console.log('connected to',s.hosts[0].name,'through an end-to-end tunnel')
    console.log(execFileSync('sudo',['dslink','remove','smoke-test'],{encoding:'utf8'}).trim())
    await until('revocation',async()=>!(await api({op:'settings'})).self,15)
    console.log('revoked')
  }
}finally{
  if(child){
    if(shell)try{execFileSync('taskkill',['/pid',String(child.pid),'/T','/F'],{stdio:'ignore'})}catch{}
    else child.kill()
  }
  await sleep(1000)
  try{rmSync(dir,{recursive:true,force:true,maxRetries:5,retryDelay:500})}catch{}
}
process.exit()
