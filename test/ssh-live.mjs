/* A real host, a real package and the account's real systemd, as a person would use them: look, install, work,
   stop, start, remove and install again. Used by CI, and by hand against a throwaway machine:
     DIST=… SSH_HOME=… node test/ssh-live.mjs user@host:port [step …]
   DIST      a folder with the output of host/build.mjs
   SSH_HOME  a folder with .ssh/id_ed25519 that may sign in there
   STATE     where this computer keeps its side, so that single steps can follow each other
   LAG       milliseconds each way to the host, as over a longer distance. Goes through a small relay on this computer
   The build record is the one thing not checked here: a package made on the spot has none. */
import {createReadStream,existsSync,mkdirSync,mkdtempSync,readFileSync,writeFileSync} from 'node:fs'
import http,{createServer} from 'node:http'
import net from 'node:net'
import {once} from 'node:events'
import {execFileSync} from 'node:child_process'
import {randomBytes} from 'node:crypto'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {Readable} from 'node:stream'
import assert from 'node:assert/strict'
import {loadIdentity} from '../plugin/identity.js'
import {createLink} from '../plugin/link.js'
import {createSsh} from '../plugin/ssh-host.js'
import {createPackages} from '../plugin/ssh-package.js'
const [,,address,...steps]=process.argv,[,user,host,port]=/^(.+)@(.+):(\d+)$/.exec(address)
const {DIST,SSH_HOME,LAG}=process.env,dir=process.env.STATE||mkdtempSync(join(tmpdir(),'dslink-live-'))
const version=JSON.parse(readFileSync(join(DIST,'dslink-host.json'),'utf8')).version
const fetcher=async url=>{const f=join(DIST,url.split('/').at(-1));return existsSync(f)?new Response(Readable.toWeb(createReadStream(f))):new Response('',{status:404})}
const wait=ms=>new Promise(r=>setTimeout(r,ms)),t0=Date.now(),say=(...x)=>console.log(((Date.now()-t0)/1000).toFixed(1).padStart(6),...x)
mkdirSync(dir,{recursive:true})
/* The network in between. Down means that nothing gets through and nothing is said about it, in both directions, for
   open and for new connections, and what was sent arrives late or, after `cut`, not at all. */
const road={down:false,all:new Set(),cut(){for(const s of road.all)s.destroy()}}
async function between(){
  const lag=Number(LAG)||0,file=join(dir,'road'),pass=(a,b)=>{
    const late=[]
    const go=()=>{while(!road.down&&late.length&&late[0].at<=Date.now()){const x=late.shift();x.b?b.write(x.b):b.end()}if(late.length||!a.destroyed)timer=setTimeout(go,road.down?20:late.length?Math.max(1,late[0].at-Date.now()):2)}
    let timer=setTimeout(go,2)
    a.on('data',x=>late.push({at:Date.now()+lag,b:x})).on('end',()=>late.push({at:Date.now()+lag})).on('error',()=>{}).on('close',()=>{road.all.delete(a);if(!late.length){clearTimeout(timer);b.destroy()}})
    road.all.add(a)
  }
  const server=net.createServer({allowHalfOpen:true},async a=>{
    a.on('error',()=>{})
    if(road.down&&road.refuse)return a.destroy()
    while(road.down&&!a.destroyed)await wait(50)
    if(a.destroyed)return
    const b=net.connect({port:Number(port),host,allowHalfOpen:true})
    b.on('error',()=>a.destroy())
    pass(a,b);pass(b,a)
  })
  server.listen(existsSync(file)?Number(readFileSync(file,'utf8')):0,'127.0.0.1').unref();await once(server,'listening')
  writeFileSync(file,String(server.address().port))
  return {host:'127.0.0.1',port:String(server.address().port)}
}
const near=LAG===undefined?{host,port}:await between()
const me=loadIdentity(dir),web=createServer((q,s)=>s.end());web.listen(0,'127.0.0.1');await once(web,'listening')
const link=createLink({me,localPort:()=>web.address().port})
const ssh=createSsh({dir,me,name:'live-test',version,home:SSH_HOME,changed:()=>link.changed(),packages:createPackages({dir,version,fetcher,verify:async()=>{}})})
link.useSsh(ssh)
const run=(op,b={})=>ssh.actions[op](b),row=()=>ssh.status().hosts[0]
// Looks at the host from the outside, with the plain ssh of this computer.
export const shell=c=>execFileSync('ssh',['-F','none','-T','-o','BatchMode=yes','-o','IdentityAgent=none','-o','StrictHostKeyChecking=no','-o','UserKnownHostsFile=/dev/null','-o','LogLevel=ERROR','-i',join(SSH_HOME,'.ssh/id_ed25519'),'-p',port,'-l',user,'--',host,c],{encoding:'utf8',stdio:['ignore','pipe','pipe']}).trim()
async function finish({operationId},during=()=>{}){
  const began=Date.now()
  let last=began,stage
  for(;;await wait(40)){
    const {operation:o}=await run('ssh.status',{operationId})
    if(o.stage!==stage){if(stage)say('  '+stage,((Date.now()-last)/1000).toFixed(1)+'s');stage=o.stage;last=Date.now()}
    await during(o)
    if(o.state!=='running'){say('  '+stage,((Date.now()-last)/1000).toFixed(1)+'s →',o.state,o.error?o.error.code+' '+o.error.message:'',((Date.now()-began)/1000).toFixed(1)+'s in all');return o}
  }
}
async function look(){
  if(!row()){
    const seen=await run('ssh.inspect',{...near,user})
    await run('ssh.trust',{pendingId:seen.pendingId,fingerprint:seen.fingerprint,label:'live'})
  }
  return run('ssh.probe',{hostId:row().id,identity:'file:id_ed25519'})
}
async function install(expect,during){
  const plan=await look(),c=plan.choices.find(x=>x.mode==='managed')
  if(!c?.available)throw Error('not available: '+JSON.stringify(c||plan.choices))
  say('plan',c.action,c.from||'','→',c.version)
  if(expect)assert.equal(c.action,expect)
  return finish(await run('ssh.apply',{planId:plan.planId,mode:'managed',instanceId:c.instanceId,version:c.version}),during)
}
const need=o=>{assert.equal(o.state,'done',JSON.stringify(o.error));return o}
// One request of DSH's own page, to the DSH on the host.
const rpc=(method,args)=>new Promise((resolve,reject)=>{
  const id=randomBytes(16).toString('hex'),body=JSON.stringify({type:'client-request',rpcId:'live',method,payload:{args}})
  const q=http.request({path:'/api/'+method,method:'POST',createConnection:link.connector(row().deviceId)(id),headers:{host:'127.0.0.1',connection:'close','x-dsh-link':id,'content-type':'application/json','content-length':body.length}},r=>{
    let t='';r.setEncoding('utf8').on('data',s=>{t+=s}).on('end',()=>{try{const {result}=JSON.parse(t);result.ok?resolve(result.value):reject(Error(method+' '+JSON.stringify(result.error)))}catch{reject(Error(method+' '+r.statusCode+' '+t.slice(0,200)))}})
  })
  q.on('error',reject).end(body)
})
const note=join(dir,'mark.json')
const all={
  async look(){const p=await look();for(const r of p.report)say(r.ok===true?'✓':r.ok===false?'✗':'·',r.label,r.text);say(JSON.stringify(p.choices,null,1))},
  async install(){need(await install('install'));say('device',row().code,'dsh',(await link.about(row().deviceId)).dsh)},
  async upgrade(){need(await install('upgrade'))},
  async fails(){const o=await install();assert.equal(o.state,'failed');await wait(500);await run('ssh.connect',{hostId:row().id});say('still there',(await link.about(row().deviceId)).dslink)},
  async work(){say('projects',JSON.stringify(await link.catalog(row().deviceId)).slice(0,300));say(shell('systemctl --user --no-pager show dslink-'+row().instanceId+' -p ActiveState -p NRestarts -p MemoryCurrent | tr "\\n" " "'))},
  async connect(){const at=Date.now();await run('ssh.connect',{hostId:row().id});await link.catalog(row().deviceId);say('connected in',Date.now()-at,'ms')},
  async again(){const p=await look();assert.deepEqual(p.choices.map(c=>[c.mode,c.managed]),[['reuse',true]]);say('nothing to install')},
  async stop(){const p=await run('ssh.stop',{hostId:row().id});say('affected',p.sessions.length,'sessions, others:',p.devices.join()||'none');need(await finish(await run('ssh.stop',{hostId:row().id,planId:p.planId})))},
  async start(){need(await install('start'))},
  async uninstall(){const p=await run('ssh.uninstall',{hostId:row().id});say('removes',p.removes.join(' '),'keeps',p.keeps.join(' '));need(await finish(await run('ssh.uninstall',{hostId:row().id,planId:p.planId})))},
  async reinstall(){const before=row()?.deviceId;need(await install('reinstall'));if(before)assert.equal(row().deviceId,before,'the same device as before')},
  // Something of the user's, to be found again later.
  async mark(){
    const path=shell('mkdir -p "$HOME/my project" && echo "$HOME/my project"'),{workspace}=await rpc('workspace/create',{request:{path}})
    const {sessionId}=await rpc('session/create',{request:{workspaceId:workspace.workspaceId}})
    writeFileSync(note,JSON.stringify({workspace:workspace.workspaceId,sessionId,path,device:row().deviceId}));say('made a session in',path)
  },
  async marked(){
    const m=JSON.parse(readFileSync(note,'utf8')),list=(await rpc('session/list',{_request:{}})).items.map(s=>s.sessionId)
    const w=(await link.catalog(row().deviceId)).find(w=>w.id===m.workspace)
    assert(list.includes(m.sessionId),'the session is still there');assert.equal(w?.path,m.path);assert.equal(row().deviceId,m.device);say('same device, project and session')
  },
  async versions(){say('runs',(await link.about(row().deviceId)).dslink,'on disk:',shell('ls ~/.local/share/dslink/instances/*/releases ~/.local/share/dslink/instances/*/state ~/.local/share/dslink/staging ~/.local/share/dslink/packages | tr "\\n" " "'))},
  // How long it takes from the click until the first project of the host can be used, with many sessions there.
  async sessions(){
    const {workspace}=await rpc('workspace/create',{request:{path:shell('echo "$HOME/my project"')}}),have=(await rpc('session/list',{_request:{}})).items.length
    for(let i=have;i<100;i++)await rpc('session/create',{request:{workspaceId:workspace.workspaceId}})
    say((await rpc('session/list',{_request:{}})).items.length,'sessions on the host')
  },
  async speed(){
    const times=[]
    for(let i=0;i<20;i++){
      await run('ssh.disconnect',{hostId:row().id});await wait(200)
      const at=performance.now()
      await run('ssh.connect',{hostId:row().id});assert((await link.catalog(row().deviceId)).length);await rpc('session/list',{_request:{}})
      times.push(performance.now()-at)
    }
    times.sort((a,b)=>a-b);say('connect to usable, 20 times: median',Math.round(times[9]),'ms, P95',Math.round(times[18]),'ms, most',Math.round(times[19]),'ms')
  },
  // Ten seconds without a network: the connection survives it, or is lost while nothing answers, or every attempt fails.
  async outage(){
    assert(LAG!==undefined,'needs LAG')
    for(const mode of ['kept','lost','refused']){
      const before=shell('pgrep -u "$(id -u)" -fc "[d]sh/lib/bin.js web"')
      road.down=true;road.refuse=mode==='refused';if(mode!=='kept')road.cut()
      await wait(10000);road.down=false
      const at=performance.now()
      for(;;await wait(50))try{if(await Promise.race([rpc('session/list',{_request:{}}),wait(1500).then(()=>{throw Error('late')})]))break}catch{}
      say('connection '+mode+':','sessions visible',Math.round(performance.now()-at),'ms after the network came back, state',row().state)
      assert.equal(shell('pgrep -u "$(id -u)" -fc "[d]sh/lib/bin.js web"'),before)
    }
  },
  // The owner of the account takes the permission back on the host itself, and gives it again.
  async denied(){
    const {remove,allow,deviceId}=row(),there=c=>shell('export XDG_RUNTIME_DIR="${XDG_RUNTIME_DIR:-/run/user/$(id -u)}"; '+c)
    there(remove)
    const at=performance.now()
    while(row().state==='on'){assert(performance.now()-at<5000,'still connected');await wait(5)}
    say('the connection ended',Math.round(performance.now()-at),'ms after the command returned')
    await run('ssh.disconnect',{hostId:row().id})
    await run('ssh.connect',{hostId:row().id}).then(()=>assert.fail('let in'),e=>assert.equal(e.code,'DEVICE_DENIED'))
    there(allow);await run('ssh.connect',{hostId:row().id});await link.catalog(deviceId);say('allowed again')
  },
  async files(){console.log(shell('cd ~/.local/share/dslink 2>/dev/null && ls -la . instances/* instances/*/state instances/*/data packages staging 2>/dev/null; ls -la ~/.config/systemd/user; ls -laR $XDG_RUNTIME_DIR/dslink'))}
}
try{for(const s of steps.length?steps:['look','install','work','again','connect','stop','start','uninstall','reinstall','uninstall']){
  say('—',s)
  const [what,stage]=s.split(':')
  // cut: this computer is switched off at that moment. cancel: the user changes their mind.
  if(what==='cut')await install(undefined,o=>{if(o.stage===stage){say('cut at',stage);process.kill(process.pid,'SIGKILL')}})
  else if(what==='cancel'){
    let asked
    const o=await install(undefined,async o=>{if(!asked&&o.stage===stage){asked=true;say('cancel at',stage);try{await run('ssh.cancel',{operationId:o.id})}catch(e){say(e.code,e.message)}}})
    say('ended as',o.state)
  }else await all[s]()
}}
catch(e){say('FAILED',e.stack);process.exitCode=1}
link.close();web.close()
setTimeout(()=>process.exit(),500)
