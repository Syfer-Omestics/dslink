// Installs the plugin into a throwaway DSH, then drives it over its local API.
//   node test/smoke.mjs [ADDRESS]
// Without an address it checks loading, key creation, that ssh starts, and that DSH's own page still works
// in a browser. With one it registers on this machine (sudo dslink) and opens the cloud workspace.
import {spawn,execFileSync} from 'node:child_process'
import {mkdtempSync,mkdirSync,readFileSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join,resolve} from 'node:path'
import {setTimeout as sleep} from 'node:timers/promises'
import assert from 'node:assert/strict'
import {executable} from '../plugin/browser.js'
const address=process.argv[2]
const dir=mkdtempSync(join(tmpdir(),'dslink-smoke-')),shell=process.platform==='win32'
const env={...process.env,DSH_HOME:join(dir,'home'),DSH_LINK_CONFIG:join(dir,'link dir','config.json')}
mkdirSync(join(dir,'home'))
let child,browser
async function until(what,check,seconds=40){
  for(let i=0;i<seconds*4;i++){const v=await check();if(v)return v;await sleep(250)}
  assert.fail('timeout: '+what)
}
function quit(p){
  if(!p?.pid||p.exitCode!==null||p.signalCode)return
  if(shell)try{execFileSync('taskkill',['/pid',String(p.pid),'/T','/F'],{stdio:'ignore'})}catch{}
  else p.kill()
}
// The plugin takes part in everything DSH's page reads. A DSH that loads it can still have a page that does not work.
async function page(url,title){
  const file=executable()
  if(!file){
    assert(!process.env.CI,'a browser is needed here')
    return console.log('no Chrome, Edge or Chromium on this computer, the page was not opened')
  }
  let said='',n=0
  browser=spawn(file,['--headless=new','--remote-debugging-port=0','--user-data-dir='+join(dir,'chrome'),'--no-first-run','--window-size=1280,800',...process.env.CI?['--no-sandbox']:[],'about:blank'])
  browser.on('error',e=>{said+=e.message})
  browser.stderr.on('data',b=>{said+=b})
  const port=await until('browser',()=>/ws:\/\/127\.0\.0\.1:(\d+)/.exec(said)?.[1])
  const tab=await until('tab',async()=>(await (await fetch('http://127.0.0.1:'+port+'/json/list')).json()).find(t=>t.type==='page'))
  const socket=new WebSocket(tab.webSocketDebuggerUrl),answers=new Map(),errors=[]
  await new Promise((ok,no)=>{socket.onopen=ok;socket.onerror=()=>no(Error('no connection to the browser'))})
  socket.onmessage=({data})=>{
    const m=JSON.parse(data)
    if(m.method==='Runtime.exceptionThrown')errors.push(m.params.exceptionDetails.exception?.description||m.params.exceptionDetails.text)
    answers.get(m.id)?.(m.result)
  }
  const ask=(method,params)=>new Promise(ok=>{answers.set(++n,ok);socket.send(JSON.stringify({id:n,method,params}))})
  const look=async expression=>(await ask('Runtime.evaluate',{expression,returnByValue:true}))?.result?.value
  await ask('Runtime.enable')
  await ask('Page.navigate',{url:url.href})
  const list=()=>look(`document.querySelector('[data-slot="sidebar.workspaces"]')?.innerText||''`)
  try{await until('this computer\'s workspace on its own page',async()=>(await list()).includes(title),20)}
  catch(e){throw Error(e.message+'\nshown: '+JSON.stringify(await list())+'\nerrors: '+errors.join('\n'))}
  assert.equal(await look('typeof window.__dslink'),'object','sessions of other devices can join this page')
  assert.deepEqual(errors,[])
  socket.close()
  console.log('the page shows the workspaces of this computer')
}
try{
  execFileSync('dsh',['plugin','--profile','web','add',shell?`"${resolve('.')}"`:resolve('.')],{env,shell,stdio:'inherit'})
  let url,cookie
  async function boot(){
    let out=''
    child=spawn('dsh',['web','--no-open','--host','127.0.0.1','--port','0'],{env,shell,cwd:dir})
    for(const s of [child.stdout,child.stderr])s.on('data',b=>{out+=b})
    url=new URL(await until('DSH start',()=>/http:\/\/127\S+/.exec(out)?.[0]))
    const login=await fetch(url,{redirect:'manual'})
    cookie=login.headers.getSetCookie().map(c=>c.split(';')[0]).join('; ')
  }
  await boot()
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
    // What the owner decided is still so after closing DSH and opening it again.
    await api({op:'allow',allow:['phone']})
    assert.equal((await api({op:'start'})).sharing,true)
    assert.equal((await api({op:'rename',name:'Smoke 电脑'})).issue,undefined)
    const over=new Promise(ok=>child.on('exit',ok))
    quit(child)
    await over
    await boot()
    const kept=await api({op:'settings'})
    assert.deepEqual([kept.sharing,kept.allow,kept.called,kept.lan.name,kept.pub],[true,['phone'],'Smoke 电脑','Smoke 电脑',saved.pub])
    assert.equal((await api({op:'stop'})).sharing,false)
    console.log('sharing and the name of this computer outlast a restart')
    mkdirSync(join(dir,'smoke project'))
    const made=await fetch(url.origin+'/api/workspace/create',{method:'POST',headers:{cookie,origin:url.origin,'content-type':'application/json'},
      body:JSON.stringify({type:'client-request',rpcId:'smoke',method:'workspace/create',payload:{args:{request:{path:join(dir,'smoke project')}}}})})
    assert.equal((await made.json()).result.ok,true)
    await page(url,'smoke project')
  }else{
    const {pub}=await api({op:'configure',address})
    await until('waiting for registration',async()=>(await api({op:'settings'})).error==='等待服务端登记公钥')
    console.log(execFileSync('sudo',['dslink','register',pub,'smoke-test'],{encoding:'utf8'}).trim())
    const s=await until('connection',async()=>{const s=await api({op:'settings'});return s.self&&s.hosts.length&&s},15)
    assert.match(s.self,/^[0-9a-f]{8}-/,'the server gives out ids')
    assert.equal(s.called,'smoke-test')
    assert(s.hosts.every(d=>!/^[0-9a-f]{8}-/.test(d.name)),'and names for people')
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
  for(const p of [browser,child])quit(p)
  await sleep(1000)
  try{rmSync(dir,{recursive:true,force:true,maxRetries:5,retryDelay:500})}catch{}
}
process.exit()
