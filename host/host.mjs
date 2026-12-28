/* Installs, starts, stops and removes one DSLINK instance of one ordinary account. It is part of the package it
   installs and runs on the target, started over ssh by plugin/ssh-host.js. It reads one line of JSON, answers in
   lines of JSON, and touches nothing outside ~/.local/share/dslink, the unit file of its instance and the
   runtime folder of its instance. Projects, other DSH installations and system settings are never changed.

   A switch to another version only counts once the computer that asked has reached the new one and says so. If that
   word does not come, for whatever reason, everything goes back to how it was. Until then nobody else is let into
   the new version, and after a while nobody at all: what is done in it would be lost. */
import {spawn} from 'node:child_process'
import {randomBytes} from 'node:crypto'
import {chmodSync,existsSync,lstatSync,mkdirSync,readFileSync,readdirSync,readlinkSync,realpathSync,renameSync,rmSync,statfsSync,symlinkSync,unlinkSync,writeFileSync} from 'node:fs'
import {connect} from 'node:net'
import {homedir,userInfo} from 'node:os'
import {dirname,join,relative} from 'node:path'
import {fileURLToPath} from 'node:url'

const wait=ms=>new Promise(ok=>setTimeout(ok,ms))
export const stopWith=code=>Object.assign(Error(code),{reason:code})
const json=file=>{try{return JSON.parse(readFileSync(file,'utf8'))}catch{}}
function put(file,text){
  const tmp=file+'.'+randomBytes(4).toString('hex')
  writeFileSync(tmp,typeof text==='string'?text:JSON.stringify(text)+'\n',{mode:0o600,flag:'wx'})
  renameSync(tmp,file)
}
// Our own folders, made private, and never somebody's link to another place.
function folder(path){
  mkdirSync(path,{recursive:true,mode:0o700})
  const s=lstatSync(path)
  if(!s.isDirectory()||s.uid!==process.getuid())throw stopWith('refused')
  chmodSync(path,0o700)
  return path
}
function execute(file,args,{env,cwd,timeout=120000}={}){
  return new Promise(resolve=>{
    const child=spawn(file,args,{env,cwd,stdio:['ignore','pipe','pipe']}),timer=setTimeout(()=>child.kill('SIGKILL'),timeout)
    let out='',err=''
    child.stdout.on('data',b=>{out+=b});child.stderr.on('data',b=>{err+=b})
    child.on('error',()=>{}).on('close',code=>{clearTimeout(timer);resolve({ok:code===0,out,err})})
  })
}
async function erase(path){
  if(isLink(path))return unlinkSync(path)
  if(!existsSync(path))return
  await execute('chmod',['-R','u+w',path])
  rmSync(path,{recursive:true,force:true})
}
const isLink=path=>{try{return lstatSync(path).isSymbolicLink()}catch{return false}}
const alive=pid=>{try{process.kill(pid,0);return true}catch(e){return e.code==='EPERM'}}

// ---- the service manager of the account
export function systemd(id,{home=homedir(),runtime}={}){
  const name='dslink-'+id+'.service',place=join(home,'.config','systemd','user'),file=join(place,name)
  const env={HOME:home,PATH:'/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin',XDG_RUNTIME_DIR:runtime,LC_ALL:'C'}
  const ctl=(...args)=>execute('systemctl',['--user',...args],{env,timeout:60000})
  return {
    file,read:()=>{try{return readFileSync(file,'utf8')}catch{}},
    async write(text){mkdirSync(place,{recursive:true,mode:0o700});put(file,text);await ctl('daemon-reload')},
    async remove(){rmSync(file,{force:true});await ctl('daemon-reload');await ctl('reset-failed',name)},
    async start(){await ctl('reset-failed',name);await ctl('enable',name);if(!(await ctl('start',name)).ok)throw stopWith('start')},
    // Only done when nothing of it runs any more, so two versions never write the same sessions.
    async stop(){
      if(!existsSync(file))return
      await ctl('disable',name);await ctl('stop',name)
      for(let i=0;i<100;i++){
        const {out}=await ctl('show',name,'-p','ActiveState','-p','MainPID')
        if(/ActiveState=(?:inactive|failed)/.test(out)&&/MainPID=0/.test(out))return
        await wait(200)
      }
      throw stopWith('busy')
    }
  }
}
const inUnit=s=>'"'+s.replaceAll('\\','\\\\').replaceAll('"','\\"').replaceAll('%','%%')+'"'
export function unitText({id,root,home}){
  const program=join(root,'current'),data=join(root,'data')
  const set={DSH_HOME:join(data,'dsh'),DSH_LINK_CONFIG:join(data,'link','config.json'),NARB_NATIVE_CACHE_DIR:join(root,'cache'),DSLINK_MANAGED:id,
    PATH:['/usr/local/bin','/usr/bin','/bin','/usr/local/sbin','/usr/sbin','/sbin',join(home,'.local','bin'),join(program,'bin')].join(':')}
  return `[Unit]
Description=DSLINK workspace ${id}
StartLimitIntervalSec=120
StartLimitBurst=5
[Service]
WorkingDirectory=${home.replaceAll('%','%%')}
${Object.entries(set).map(([k,v])=>'Environment='+inUnit(k+'='+v)).join('\n')}
UnsetEnvironment=NODE_OPTIONS NODE_PATH DSH_LINK_NAME DSH_LINK_LAN_PORT DSLINK_RUNTIME_DIR
ExecStart=${[join(program,'node','bin','node'),join(program,'app','node_modules','@deepseek-ai','dsh','lib','bin.js'),'web','--no-open','--host','127.0.0.1','--port','0'].map(x=>inUnit(x).replaceAll('$',()=>'$$')).join(' ')}
# The first line on standard output carries a login token, so it never reaches the journal.
StandardOutput=null
StandardError=journal
Restart=on-failure
RestartSec=5
UMask=0077
[Install]
WantedBy=default.target
`
}

/* here   the unpacked package this program belongs to
   io     {next(): the next line as an object, undefined once the other side is gone; say(object); gone()} */
export function createHost({here,io,home=homedir(),runtime=process.env.XDG_RUNTIME_DIR||'/run/user/'+process.getuid(),base=join(home,'.local','share','dslink'),service=systemd,patience=45000,word=20000,node}){
  const release=json(join(here,'release.json'))||{}
  const at=stage=>{io.say({stage});try{put(join(base,'lock','info'),{stage,at:Date.now()})}catch{}}
  const paths=id=>{
    if(!/^[0-9a-f]{16}$/.test(id))throw stopWith('refused')
    const root=join(base,'instances',id)
    return {id,root,releases:join(root,'releases'),current:join(root,'current'),data:join(root,'data'),dsh:join(root,'data','dsh'),link:join(root,'data','link'),
      state:join(root,'state'),record:join(root,'state','install.json'),pending:join(root,'state','pending.json'),live:join(runtime,'dslink',id)}
  }

  // One change at a time for the whole account. A lock whose owner is gone does not count.
  async function locked(work){
    folder(base)
    const lock=join(base,'lock')
    for(let tries=0;;tries++){
      try{mkdirSync(lock,{mode:0o700});break}catch(e){
        if(e.code!=='EEXIST')throw e
        const pid=Number(json(join(lock,'pid'))||0)
        if(tries>3||pid&&alive(pid))throw stopWith('busy')
        if(!pid)await wait(500)
        else rmSync(lock,{recursive:true,force:true})
        if(tries===3)rmSync(lock,{recursive:true,force:true})
      }
    }
    try{
      put(join(lock,'pid'),String(process.pid))
      // What an earlier attempt left behind when the machine went down. Anything younger may still be at work.
      const staging=join(base,'staging')
      for(const f of existsSync(staging)?readdirSync(staging):[])if(join(staging,f)!==here&&Date.now()-lstatSync(join(staging,f)).mtimeMs>3600000)await erase(join(staging,f))
      // A first installation that never came to an end has no record, so nobody would find it again.
      const all=join(base,'instances')
      for(const id of existsSync(all)?readdirSync(all):[])if(/^[0-9a-f]{16}$/.test(id)&&!json(paths(id).record)&&json(paths(id).pending))await restore(paths(id),service(id,{home,runtime}))
      return await work()
    }
    finally{rmSync(lock,{recursive:true,force:true})}
  }
  function dsh(program,args,{data,link,cache,more},options){
    const env={HOME:home,USER:userInfo().username,LOGNAME:userInfo().username,LANG:'C.UTF-8',XDG_RUNTIME_DIR:runtime,PATH:'/usr/local/bin:/usr/bin:/bin:'+join(program,'bin'),
      DSH_HOME:data,DSH_LINK_CONFIG:join(link,'config.json'),NARB_NATIVE_CACHE_DIR:cache,
      // The package manager keeps notes of its own. They belong with the instance, not in the home folder.
      XDG_CACHE_HOME:cache,XDG_STATE_HOME:cache,XDG_DATA_HOME:cache,XDG_CONFIG_HOME:cache,...more}
    const argv=[node||join(program,'node','bin','node'),join(program,'app','node_modules','@deepseek-ai','dsh','lib','bin.js'),...args]
    return options?.keep?spawn(argv[0],argv.slice(1),{env,cwd:options.cwd,stdio:'ignore'}):execute(argv[0],argv.slice(1),{env,cwd:options?.cwd||home})
  }
  // Without network: the plugin comes from the package and has no dependencies.
  async function addPlugin(program,where,plugin){
    const profile=join(where.data,'profiles','web'),manifest=join(profile,'package.json'),settings=join(profile,'pnpm-workspace.yaml')
    if(json(manifest)?.dependencies?.['dsh-dslink'])return
    // One store for good, inside the instance. DSH itself uses it too when the user adds more plugins later, and the
    // package manager refuses to go on with another one. The other lines are what DSH writes when there is no file.
    if(!existsSync(settings)){
      mkdirSync(profile,{recursive:true,mode:0o700})
      const at=f=>JSON.stringify(join(where.cache,'pnpm',f))
      put(settings,'packages:\n  - .\n\nnodeLinker: hoisted\nautoInstallPeers: false\nstoreDir: '+at('store')+'\ncacheDir: '+at('cache')+'\nstateDir: '+at('state')+'\n')
    }
    const r=await dsh(program,['plugin','--profile','web','add',plugin],where)
    if(!r.ok||!json(manifest)?.dependencies?.['dsh-dslink'])throw stopWith('preflight')
  }
  const hello=path=>new Promise(resolve=>{
    let text=''
    const s=connect(path),end=v=>{clearTimeout(timer);s.destroy();resolve(v)},timer=setTimeout(end,3000)
    s.on('error',()=>end()).on('data',b=>{text+=b;const m=/^DSLINK-BRIDGE\/1 ([0-9a-f]{16}) ([0-9a-f]{40})\n/.exec(text);if(m)end({instance:m[1],device:m[2]})})
  })
  // Up means: this instance answers on its own socket, with exactly the version that was meant to run.
  async function healthy(live,instance,want,still=()=>true,time=patience){
    for(const until=Date.now()+time;Date.now()<until;await wait(250)){
      const seen=json(join(live,'instance.json'))
      if(seen?.instance===instance&&(!want.version||seen.dslink===want.version)&&(!want.dsh||seen.dsh===want.dsh)){
        const answer=await hello(join(live,'bridge.sock'))
        if(answer?.instance===instance&&answer.device===seen.device)return answer.device
      }
      if(!still())return
    }
  }
  const access=link=>join(link,'ssh-access.json')
  function admit(p,m,trial){
    folder(p.root);folder(p.data);folder(p.link)
    const old=json(access(p.link))
    put(access(p.link),{schema:1,instance:p.id,enabled:true,devices:{...old?.instance===p.id?old.devices:{},[m.device]:{name:String(m.deviceName||'').slice(0,40)||'未命名设备',at:Date.now()}},...trial&&{trial:{device:m.device,until:Date.now()+patience+word+15000}}})
  }

  // Runs the new version once with empty data of its own. The sessions of the instance are not opened by it.
  async function preflight(){
    const trial=join(here,'trial'),id=randomBytes(8).toString('hex'),live=join(runtime,'dslink',id)
    const where={data:folder(join(folder(trial),'dsh')),link:folder(join(trial,'link')),cache:folder(join(trial,'cache')),more:{DSLINK_MANAGED:id,DSLINK_HIDDEN:'1'}}
    put(access(where.link),{schema:1,instance:id,enabled:true,devices:{}})
    let child
    try{
      await addPlugin(here,where,join(here,'package'))
      child=dsh(here,['web','--no-open','--host','127.0.0.1','--port','0'],where,{keep:true,cwd:trial})
      child.on('error',()=>{})
      if(!await healthy(live,id,release,()=>child.exitCode===null&&!child.signalCode&&!io.gone()))throw stopWith(io.gone()?'cancelled':'preflight')
    }finally{
      if(child?.pid&&child.exitCode===null&&!child.signalCode){
        const over=new Promise(ok=>child.on('exit',ok))
        child.kill()
        await Promise.race([over,wait(8000).then(()=>child.kill('SIGKILL'))])
      }
      rmSync(live,{recursive:true,force:true})
      await erase(trial)
    }
  }

  // ---- switching, and going back
  function point(p,target){
    const tmp=p.current+'.'+randomBytes(4).toString('hex')
    symlinkSync(target,tmp)
    renameSync(tmp,p.current)
  }
  async function restore(p,svc){
    const was=json(p.pending)
    if(!was)return true
    await svc.stop()
    rmSync(p.live,{recursive:true,force:true})
    if(was.backup&&existsSync(join(p.state,was.backup))){
      const failed=join(p.state,'failed-data')
      await erase(failed)
      if(existsSync(p.data))renameSync(p.data,failed)
      renameSync(join(p.state,was.backup),p.data)
      await erase(failed)
    }
    if(was.current)point(p,was.current);else await erase(p.current)
    if(was.unit)await svc.write(was.unit);else await svc.remove()
    if(was.added&&was.added!==was.current)await erase(join(p.root,was.added))
    if(was.first){rmSync(p.pending,{force:true});await erase(p.root);return true}
    let fine=true
    if(was.running){
      try{await svc.start();fine=!!await healthy(p.live,p.id,was.record||{})}catch{fine=false}
      // Two versions and the data stay for a person to look at. Nothing keeps restarting.
      if(!fine){await svc.stop().catch(()=>{});return false}
    }
    rmSync(p.pending,{force:true})
    return true
  }
  // A switch that was cut off by a crash or a power failure goes back before anything else happens.
  async function recover(p,svc){
    if(json(p.pending)&&!await restore(p,svc))throw stopWith('rollback')
  }
  async function spaceFor(p){
    const {out}=await execute('du',['-sk',p.data]),kb=Number(out.split('\t')[0])||0,s=statfsSync(p.root)
    if(kb*1024+100e6>s.bavail*s.bsize)throw stopWith('space')
  }
  // Starts what is in place, and waits for the word of the computer that asked.
  async function prove(p,svc,want){
    at('start')
    try{await svc.start()}catch{throw stopWith('start')}
    const device=await healthy(p.live,p.id,want)
    if(!device)throw stopWith('start')
    io.say({verify:device})
    // The open connection keeps this program alive meanwhile, not the clock.
    if((await Promise.race([io.next(),new Promise(ok=>setTimeout(ok,word).unref())]))?.op!=='commit')throw stopWith('start')
    return device
  }
  // Opens the new version to everybody it knows. Should this not arrive, it closes, and the next start opens it.
  async function settle(p){
    for(let i=0;i<5;i++){
      const said=await new Promise(resolve=>{
        let text=''
        const s=connect(join(p.live,'control.sock')),end=()=>{clearTimeout(timer);s.destroy();resolve(text)},timer=setTimeout(end,3000)
        s.on('error',end).on('end',end).on('data',b=>{text+=b}).write('{"op":"settled"}\n')
      })
      if(said.includes('"devices"'))return
      await wait(300)
    }
  }
  async function install(m){
    if(!/^[0-9a-f]{40}$/.test(m.device)||!/^[0-9a-f]{64}$/.test(m.digest)||['version','dsh','node','data'].some(k=>release[k]!==m[k]))throw stopWith('archive')
    const p=paths(m.instance),svc=service(m.instance,{home,runtime})
    folder(base);folder(join(base,'instances'))
    if(isLink(p.root))throw stopWith('refused')
    await recover(p,svc)
    const record=json(p.record),known=!!record
    if((record?.version||null)!==(m.from||null))throw stopWith('changed')
    if(record?.data!==undefined&&record.data!==release.data)throw stopWith('changed')
    if(io.gone())throw stopWith('cancelled')
    at('preflight')
    await preflight()
    if(io.gone())throw stopWith('cancelled')
    if(existsSync(p.data))await spaceFor(p)
    if(io.gone())throw stopWith('cancelled')

    at('switch')
    folder(p.root);folder(p.state);folder(p.releases)
    const name=release.version+'-'+m.digest.slice(0,8),old=isLink(p.current)?readlinkSync(p.current):undefined
    let target=join('releases',name)
    if(old===target)target+='-'+randomBytes(2).toString('hex')
    const running=!!old&&!!await hello(join(p.live,'bridge.sock'))
    put(p.pending,{current:old,added:target,unit:svc.read(),running,record,first:!known})
    try{
      if(existsSync(join(p.root,target)))await erase(join(p.root,target))
      renameSync(here,join(p.root,target))
      await execute('chmod',['-R','a-w',join(p.root,target)])
      await svc.stop()
      if(existsSync(p.data)){
        const backup='backup-'+randomBytes(4).toString('hex')
        const r=await execute('cp',['-a',p.data,join(p.state,backup)],{timeout:600000})
        if(!r.ok){await erase(join(p.state,backup));throw stopWith('space')}
        put(p.pending,{...json(p.pending),backup})
      }
      admit(p,m,true);folder(p.dsh);folder(join(p.root,'cache'))
      point(p,target)
      await addPlugin(p.current,{data:p.dsh,link:p.link,cache:join(p.root,'cache')},join(p.current,'package'))
      await svc.write(unitText({id:p.id,root:p.root,home}))
      rmSync(p.live,{recursive:true,force:true})
      const device=await prove(p,svc,release)
      at('commit')
      put(p.record,{schema:1,instance:p.id,device,name:userInfo().username,version:release.version,dsh:release.dsh,node:release.node,data:release.data,digest:m.digest,state:'healthy',at:Date.now()})
      const {backup}=json(p.pending)||{}
      rmSync(p.pending,{force:true})
      await settle(p)
      if(backup)await erase(join(p.state,backup))
      // The version before this one stays, in case somebody needs it by hand.
      for(const f of readdirSync(p.releases))if(![target,old].includes(join('releases',f)))await erase(join(p.releases,f))
      for(const f of readdirSync(join(base,'packages')))if(f.endsWith('.tar.gz'))rmSync(join(base,'packages',f),{force:true})
    }catch(e){
      if(!await restore(p,svc).catch(()=>false))throw stopWith('rollback')
      throw e
    }
  }
  async function start(m){
    const p=paths(m.instance),svc=service(m.instance,{home,runtime})
    if(!/^[0-9a-f]{40}$/.test(m.device))throw stopWith('refused')
    await recover(p,svc)
    const record=json(p.record)
    if(!record?.version||record.version!==m.from)throw stopWith('changed')
    at('switch')
    const before=existsSync(access(p.link))?readFileSync(access(p.link),'utf8'):undefined
    try{
      await svc.stop()
      admit(p,m)
      await svc.write(unitText({id:p.id,root:p.root,home}))
      await prove(p,svc,record)
      put(p.record,{...record,state:'healthy'})
    }catch(e){
      await svc.stop().catch(()=>{})
      if(before)put(access(p.link),before)
      throw e
    }
  }
  async function stop(m){
    const p=paths(m.instance),svc=service(m.instance,{home,runtime})
    await recover(p,svc)
    const record=json(p.record)
    if(!record)throw stopWith('absent')
    await svc.stop()
    put(p.record,{...record,state:'stopped'})
  }
  // Takes the program away. Sessions, settings and the identity stay, but nobody is let in any more.
  async function uninstall(m){
    const p=paths(m.instance),svc=service(m.instance,{home,runtime})
    await recover(p,svc)
    const record=json(p.record)
    if(!record)throw stopWith('absent')
    await svc.stop()
    const old=json(access(p.link))
    if(old)put(access(p.link),{...old,devices:{}})
    await svc.remove()
    const {version,dsh:_,node:__,digest,...rest}=record
    put(p.record,{...rest,state:'removed'})
    rmSync(p.live,{recursive:true,force:true})
    await erase(p.current)
    await erase(p.releases);await erase(join(p.root,'cache'))
  }
  return {
    async run(){
      const staged=existsSync(join(base,'staging'))&&here.startsWith(realpathSync(join(base,'staging'))+'/')
      let digest
      try{
        const m=await io.next()
        if(!m)throw stopWith('cancelled')
        if(/^[0-9a-f]{64}$/.test(m.digest))digest=m.digest
        const work={install,start,stop,uninstall}[m.op]
        if(!work||m.op==='install'&&!staged)throw stopWith('refused')
        await locked(()=>work(m))
        io.say({done:true})
        return true
      }catch(e){
        // A package that does not work here is of no use. One that was cut off is, for the next attempt.
        if(digest&&!io.gone())rmSync(join(base,'packages',digest+'.tar.gz'),{force:true})
        io.say({error:e.reason||'failed'})
        return false
      }
      finally{if(staged)await erase(here)}
    }
  }
}
export function lines(input,output){
  const waiting=[],ready=[]
  let text='',ended=false
  const give=v=>{const w=waiting.shift();if(w)w(v);else ready.push(v)}
  const end=()=>{ended=true;while(waiting.length)waiting.shift()()}
  output.on('error',()=>{})
  input.setEncoding('utf8').on('data',s=>{
    text+=s
    if(text.length>65536)return input.destroy()
    for(let i;(i=text.indexOf('\n'))>=0;){let v;try{v=JSON.parse(text.slice(0,i))}catch{v={}};text=text.slice(i+1);give(v)}
  }).on('end',end).on('close',end).on('error',end)
  return {gone:()=>ended,say:m=>{output.write(JSON.stringify(m)+'\n')},
    next:()=>ready.length?Promise.resolve(ready.shift()):ended?Promise.resolve():new Promise(ok=>waiting.push(ok))}
}
if(process.argv[1]&&realpathSync(process.argv[1])===fileURLToPath(import.meta.url)){
  process.umask(0o077)
  // The connection may go at any time. What was begun is still brought to an end.
  process.on('SIGHUP',()=>{})
  const ok=await createHost({here:dirname(dirname(fileURLToPath(import.meta.url))),io:lines(process.stdin,process.stdout)}).run()
  process.exit(ok?0:1)
}
