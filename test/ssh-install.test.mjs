// The installer of a managed host against a small stand-in for DSH, and a service manager that is only a child process.
// The real package on a real Linux with its real systemd is test/ssh-live.mjs.
import test,{describe} from 'node:test'
import assert from 'node:assert/strict'
import {execFileSync,spawn} from 'node:child_process'
import {randomBytes} from 'node:crypto'
import {chmodSync,existsSync,mkdirSync,mkdtempSync,readFileSync,readdirSync,readlinkSync,realpathSync,rmSync,statSync,symlinkSync,unlinkSync,writeFileSync} from 'node:fs'
import {connect} from 'node:net'
import {join} from 'node:path'
import {pathToFileURL} from 'node:url'
import {createHost,unitText} from '../host/host.mjs'
import {loadIdentity} from '../plugin/identity.js'
import {dialTunnel} from '../plugin/tunnel.js'
import {until} from './devices.mjs'
const repo=pathToFileURL(join(import.meta.dirname,'..')+'/').href
const json=f=>JSON.parse(readFileSync(f,'utf8'))
/* What stands in for DSH: `plugin add` notes the plugin, `web` serves the real way in of DSLINK and keeps one file of
   sessions. A word in the release says how it misbehaves. */
const DSH=`import {appendFileSync,existsSync,mkdirSync,readFileSync,writeFileSync} from 'node:fs'
import {createServer} from 'node:http'
import {dirname,join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {loadIdentity} from '${repo}plugin/identity.js'
import {createLink} from '${repo}plugin/link.js'
import {createAccess} from '${repo}plugin/ssh-access.js'
const [,,what]=process.argv,{DSH_HOME,DSH_LINK_CONFIG,DSLINK_HIDDEN,XDG_RUNTIME_DIR}=process.env
const release=JSON.parse(readFileSync(join(dirname(fileURLToPath(import.meta.url)),'../../../../../release.json'),'utf8'))
if(what==='plugin'){
  mkdirSync(join(DSH_HOME,'profiles/web'),{recursive:true})
  writeFileSync(join(DSH_HOME,'profiles/web/package.json'),'{"dependencies":{"dsh-dslink":"1"}}')
}else{
  if(release.fault==='never'||release.fault==='later'&&!DSLINK_HIDDEN)process.exit(1)
  appendFileSync(join(DSH_HOME,'sessions'),release.version+'\\n')
  const dir=dirname(DSH_LINK_CONFIG),me=loadIdentity(dir),web=createServer((q,s)=>s.end('ok')).listen(0,'127.0.0.1')
  const link=createLink({me,localPort:()=>web.address().port})
  link.useSsh(undefined,createAccess({dir,me,name:'host',versions:{dsh:release.dsh,dslink:release.version},runtime:XDG_RUNTIME_DIR,managed:true,hidden:!!DSLINK_HIDDEN,incoming:link.incoming('ssh'),changed:()=>link.changed()}))
}`
function machine(t){
  const dir=realpathSync(mkdtempSync('/tmp/dsl-')),home=join(dir,'home'),runtime=join(dir,'run'),base=join(home,'.local/share/dslink')
  for(const d of [dir,home,runtime])mkdirSync(d,{recursive:true,mode:0o700})
  const running=new Map(),units=join(dir,'units')
  mkdirSync(units)
  const service=id=>{
    const file=join(units,id)
    return {
      file,read:()=>existsSync(file)?readFileSync(file,'utf8'):undefined,
      async write(text){writeFileSync(file,text)},
      async remove(){rmSync(file,{force:true})},
      async start(){
        const env={PATH:process.env.PATH,HOME:home,XDG_RUNTIME_DIR:runtime}
        for(const [,k,v] of readFileSync(file,'utf8').matchAll(/^Environment="(\w+)=(.*)"$/gm))env[k]=v
        running.set(id,spawn(process.execPath,[join(base,'instances',id,'current/app/node_modules/@deepseek-ai/dsh/lib/bin.js'),'web'],{env,stdio:'ignore'}))
      },
      async stop(){
        const c=running.get(id);running.delete(id)
        if(c&&c.exitCode===null&&c.signalCode===null)await new Promise(ok=>{c.on('exit',ok);c.kill('SIGKILL')})
      }
    }
  }
  t.after(async()=>{for(const id of [...running.keys()])await service(id).stop();execFileSync('chmod',['-R','u+w',dir]);rmSync(dir,{recursive:true,force:true})})
  const me=loadIdentity(join(dir,'laptop'))
  const m={dir,home,runtime,base,running,service,me,id:'a1b2c3d4e5f60718'}
  // Unpacks a package, as the connection does before it hands over.
  m.unpack=(version,more={})=>{
    const release={version,dsh:'0.3.0-rc.5',node:'24.24.0',data:3,...more},here=join(base,'staging',randomBytes(4).toString('hex')),lib=join(here,'app/node_modules/@deepseek-ai/dsh/lib')
    mkdirSync(lib,{recursive:true,mode:0o700});mkdirSync(join(here,'package'))
    writeFileSync(join(lib,'bin.js'),DSH);writeFileSync(join(lib,'../package.json'),'{"type":"module"}');writeFileSync(join(here,'release.json'),JSON.stringify(release))
    const digest=(Buffer.from(version).toString('hex')+'0'.repeat(64)).slice(0,64)
    mkdirSync(join(base,'packages'),{recursive:true});writeFileSync(join(base,'packages',digest+'.tar.gz'),'')
    return {here,release,digest}
  }
  /* One conversation. `word` is what this computer says when the new version asks to be looked at: 'commit' after it
     has really been reached, 'gone' when the connection breaks, or a function. */
  m.talk=async(here,ask,{word='commit',cut,wait=20000,...options}={})=>{
    const said=[],queue=[ask]
    let waiting,gone=false
    const push=v=>{if(waiting){waiting(v);waiting=undefined}else queue.push(v)}
    const leave=()=>{gone=true;push(undefined)}
    const io={gone:()=>gone,next:()=>queue.length?Promise.resolve(queue.shift()):gone?Promise.resolve():new Promise(ok=>{waiting=ok}),
      say(x){
        said.push(x)
        if(x.stage&&x.stage===cut)leave()
        if(x.verify)(async()=>{
          if(word==='gone')return leave()
          if(typeof word==='function')return word(x.verify,push)
          const s=await m.enter(me,x.verify);push({op:word});m.held=s
        })().catch(()=>push({op:'rollback'}))
      }}
    const ok=await createHost({here,io,home,runtime,base,service,node:process.execPath,patience:8000,word:wait,...options}).run()
    m.held?.destroy();m.held=undefined
    return {ok,said,error:said.find(x=>x.error)?.error,stages:said.map(x=>x.stage).filter(Boolean)}
  }
  m.install=(version,from,{more,ask,...options}={})=>{
    const {here,release,digest}=m.unpack(version,more)
    return m.talk(here,{op:'install',instance:m.id,device:me.id,deviceName:'laptop',from:from||null,version,dsh:release.dsh,node:release.node,data:release.data,digest,...ask},options)
  }
  m.manage=(op,more)=>m.talk(join(base,'instances',m.id,'current'),{op,instance:m.id,...more})
  m.root=join(base,'instances',m.id)
  m.live=()=>json(join(runtime,'dslink',m.id,'instance.json'))
  // A device at the door: the program behind an ssh connection only passes bytes.
  m.enter=async(who,device)=>{
    const s=connect(join(runtime,'dslink',m.id,'bridge.sock'))
    await new Promise((ok,no)=>{let head='';s.on('error',no).on('readable',function read(){let b;while(!head.endsWith('\n')&&(b=s.read(1)))head+=b;if(head.endsWith('\n')){s.off('readable',read);ok()}})})
    return dialTunnel(s,who,id=>assert.equal(id,device))
  }
  m.works=async device=>{const s=await m.enter(me,device);s.destroy()}
  m.sessions=()=>readFileSync(join(m.root,'data/dsh/sessions'),'utf8').trim().split('\n')
  return m
}
const done=r=>assert.deepEqual([r.ok,r.error],[true,undefined])
const clean=m=>{
  assert.deepEqual(readdirSync(join(m.base,'staging')),[],'nothing of the attempt is left')
  assert(!existsSync(join(m.base,'lock')))
  assert.deepEqual(readdirSync(join(m.root,'state')),['install.json'])
}

describe('managed installation',{skip:process.platform==='win32'&&'the target is a Unix host',concurrency:4},()=>{
test('install, stop, start, uninstall and install again keep one identity and all sessions',async t=>{
  const m=machine(t),r=await m.install('0.8.0')
  assert.deepEqual([r.ok,r.error,r.stages],[true,undefined,['preflight','switch','start','commit']])
  clean(m)
  const {device,...record}=json(join(m.root,'state/install.json'))
  assert.deepEqual([record.version,record.state,record.instance],['0.8.0','healthy',m.id])
  await m.works(device)
  assert.deepEqual(readdirSync(join(m.base,'packages')),[],'the archive is not kept')
  for(const d of ['','data','data/link','data/dsh','state','releases'])assert.equal(statSync(join(m.root,d)).mode&0o777,0o700,d)
  assert.deepEqual(json(join(m.root,'data/link/ssh-access.json')).trial,undefined,'open to its devices for good')
  done(await m.manage('stop'))
  assert.equal(json(join(m.root,'state/install.json')).state,'stopped')
  assert.equal(m.running.size,0)
  done(await m.manage('start',{device:m.me.id,from:'0.8.0'}))
  await m.works(device)
  done(await m.manage('uninstall'))
  assert.deepEqual([existsSync(join(m.root,'releases')),existsSync(join(m.root,'current')),m.service(m.id).read(),existsSync(join(m.runtime,'dslink',m.id))],[false,false,undefined,false])
  assert.deepEqual(json(join(m.root,'data/link/ssh-access.json')).devices,{},'nobody is let in by what is left')
  done(await m.install('0.8.0'))
  await m.works(device)
  assert.deepEqual(m.sessions(),['0.8.0','0.8.0','0.8.0'])
})
test('an update keeps the version before it, and one that fails leaves everything as it was',async t=>{
  const m=machine(t)
  await m.install('0.8.0')
  const {device}=json(join(m.root,'state/install.json')),before=readFileSync(join(m.root,'state/install.json'),'utf8')
  for(const [what,options,error,stages] of [
    ['does not start at all',{more:{fault:'never'}},'preflight',['preflight']],
    ['does not start with the real data',{more:{fault:'later'},patience:1500},'start',['preflight','switch','start']],
    ['is not reached',{word:(_,say)=>say({op:'rollback'})},'start',['preflight','switch','start']],
    ['the connection breaks',{word:'gone'},'start',['preflight','switch','start']],
    ['no word comes',{word:()=>{},wait:300},'start',['preflight','switch','start']],
    ['given up in time',{cut:'preflight'},'cancelled',['preflight']],
    ['another version is there than the plan says',{ask:{from:'0.7.9'}},'changed',[]],
    ['the format of the sessions differs',{more:{data:4}},'changed',[]],
    ['the package says something else',{ask:{dsh:'0.0.1'}},'archive',[]]
  ]){
    const r=await m.install('0.8.1','0.8.0',options)
    assert.deepEqual([r.ok,r.error,r.stages],[false,error,stages],what)
    clean(m)
    assert.equal(readFileSync(join(m.root,'state/install.json'),'utf8'),before,what)
    assert.equal(m.live().dslink,'0.8.0',what)
    await m.works(device)
    assert.deepEqual(readdirSync(join(m.root,'releases')).length,1,what)
    assert(m.sessions().every(v=>v==='0.8.0'),what+': nothing the other version wrote is left')
  }
  done(await m.install('0.8.1','0.8.0'))
  assert.equal(m.live().dslink,'0.8.1')
  await m.works(device)
  assert.equal(m.sessions().at(-1),'0.8.1')
  done(await m.install('0.8.2','0.8.1'))
  assert.deepEqual(readdirSync(join(m.root,'releases')).map(f=>f.split('-')[0]).sort(),['0.8.1','0.8.2'])
  assert.match(readlinkSync(join(m.root,'current')),/^releases\/0\.8\.2-/)
})
test('until a version is settled only the computer that installs it gets in, and later nobody',async t=>{
  const m=machine(t),other=loadIdentity(join(m.dir,'other'))
  await m.install('0.8.0')
  const {device}=json(join(m.root,'state/install.json')),file=join(m.root,'data/link/ssh-access.json')
  await m.service(m.id).stop()
  writeFileSync(file,JSON.stringify({...json(file),devices:{...json(file).devices,[other.id]:{name:'other',at:1}}}))
  await m.service(m.id).start()
  let second,mine,state=''
  const r=await m.install('0.8.1','0.8.0',{async word(id,say){
    second=m.enter(other,device).then(s=>{state='in';return s})
    mine=await m.enter(m.me,device)
    await new Promise(ok=>setTimeout(ok,400))
    assert.equal(state,'','the other device waits')
    say({op:'commit'})
  }})
  done(r)
  const s=await second
  assert.equal(state,'in','and comes in once the version is settled')
  s.destroy();mine.destroy()

  // The machine goes down in the middle. The new version comes up with it, but its time is over.
  let reached
  m.install('0.8.2','0.8.1',{word:()=>reached=true,wait:1e9})
  await until('the switch',()=>reached)
  await m.service(m.id).stop()
  const trial=json(file)
  assert.equal(trial.trial.device,m.me.id)
  writeFileSync(file,JSON.stringify({...trial,trial:{...trial.trial,until:Date.now()-1}}))
  writeFileSync(join(m.base,'lock/pid'),'999999')
  await m.service(m.id).start()
  await new Promise(ok=>setTimeout(ok,1000))
  assert(!existsSync(join(m.runtime,'dslink',m.id,'bridge.sock')),'no way in')
  // The next thing anybody does puts the old version back first.
  done(await m.manage('start',{device:m.me.id,from:'0.8.1'}))
  assert.equal(m.live().dslink,'0.8.1')
  await m.works(device)
  assert(!m.sessions().includes('0.8.2'))
  assert.deepEqual(readdirSync(join(m.root,'state')),['install.json'])
})
test('a first installation that never ended is taken away, and one at work is left alone',async t=>{
  const m=machine(t)
  let reached
  m.install('0.8.0',undefined,{word:()=>reached=true,wait:1e9})
  await until('the switch',()=>reached)
  assert.equal((await m.install('0.8.0')).error,'busy')
  const first=m.root
  writeFileSync(join(m.base,'lock/pid'),'999999')
  m.id='00112233445566ff';m.root=join(m.base,'instances',m.id)
  done(await m.install('0.8.0'))
  assert.deepEqual([existsSync(first),m.running.size],[false,1])
})
test('links and foreign programs are refused',async t=>{
  const m=machine(t),elsewhere=join(m.dir,'elsewhere')
  mkdirSync(elsewhere);mkdirSync(join(m.base,'instances'),{recursive:true});symlinkSync(elsewhere,m.root)
  assert.equal((await m.install('0.8.0')).error,'refused')
  assert.deepEqual(readdirSync(elsewhere),[])
  unlinkSync(m.root)
  for(const instance of ['../../../x','A1B2C3D4E5F60718','',undefined])assert.equal((await m.install('0.8.0',undefined,{ask:{instance}})).error,'refused')
  assert.equal((await m.install('0.8.0',undefined,{ask:{op:'erase'}})).error,'refused')
  // Only a package that was unpacked for this may install itself.
  const {here,digest,release}=m.unpack('0.8.0'),away=join(m.dir,'away')
  execFileSync('mv',[here,away])
  assert.equal((await m.talk(away,{op:'install',instance:m.id,device:m.me.id,from:null,...release,digest})).error,'refused')
  assert(existsSync(away))
})
test('the unit file passes odd folders on letter for letter',()=>{
  const text=unitText({id:'a1b2c3d4e5f60718',root:'/home/a "b" $c 100%/x',home:'/home/a "b" $c 100%'})
  assert.match(text,/^WorkingDirectory=\/home\/a "b" \$c 100%%$/m)
  assert.match(text,/^Environment="DSH_HOME=\/home\/a \\"b\\" \$c 100%%\/x\/data\/dsh"$/m)
  assert.match(text,/^ExecStart="\/home\/a \\"b\\" \$\$c 100%%\/x\/current\/node\/bin\/node"/m)
})
})
