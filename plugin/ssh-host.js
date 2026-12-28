import {randomBytes} from 'node:crypto'
import {createReadStream,mkdirSync,readFileSync} from 'node:fs'
import {join} from 'node:path'
import {ask as askDevice,readAbout,readCatalog} from './catalog.js'
import {safetyCode,validDevice} from './identity.js'
import {streamTo} from './link.js'
import {save} from './pair.js'
import {createPackages} from './ssh-package.js'
import {DISCARD,MANAGE,OFFER,RECEIVE,UNPACK,ask,bridge,probe} from './ssh-remote.js'
import {execute,forgetHostKey,hostKey,hostStore,identities,inspectHost,problem,showTarget,sshArguments,sshTarget,trustHostKey} from './ssh-config.js'
import {dialTunnel} from './tunnel.js'
import {isPlainObject} from './text.js'
/* Linux hosts this computer can sign in to over SSH. Three things are kept apart: whose SSH service this is (the
   host key a person checked), which DSH answers behind it (the instance), and which device that is (its own key,
   proved in the tunnel). A change of any of them stops the connection until a person looks again. Nothing is
   installed, started or signed in to without an action of the user. */
const PLAN=600000,KEPT=20,LEAVE='ssh.leave',IMPACT='ssh.impact'
// Only a broken network heals by itself. Everything else needs a person.
const PASSING=new Set(['SSH_OFFLINE']),IDENTITY=new Set(['HOST_KEY_CHANGED','PEER_CHANGED'])
const token=()=>randomBytes(8).toString('hex')
const sleep=ms=>new Promise(ok=>setTimeout(ok,ms).unref())
export const plain=e=>e?.ssh?{code:e.code,message:e.message,...e.polluted&&{polluted:true}}:{code:'FAILED',message:'操作失败，请重试'}
const order=v=>String(v).split(/[.+-]/).slice(0,3).map(Number)
export function newer(a,b){const x=order(a),y=order(b);for(let i=0;i<3;i++)if(x[i]!==y[i])return x[i]>y[i];return false}
export const SYSTEMS=['ubuntu 22.04','ubuntu 24.04']

export function createSsh({dir,me,name='',version,changed=()=>{},home,run,tools=execute,packages=createPackages({dir,version}),delays=[1,2,4,8,16,30]}){
  const store=hostStore(dir),pausedFile=join(dir,'paused.json')
  const links=new Map(),pending=new Map(),plans=new Map(),operations=new Map()
  let paused=new Map(),closed=false
  try{paused=new Map(JSON.parse(readFileSync(pausedFile,'utf8')).devices.filter(d=>validDevice(d?.id)&&typeof d.name==='string').map(d=>[d.id,d.name]))}catch{}
  const savePaused=()=>{mkdirSync(dir,{recursive:true,mode:0o700});return save(pausedFile,{schema:1,devices:[...paused].map(([id,name])=>({id,name}))})}
  const must=id=>{const h=store.get(id);if(!h)throw problem('CONFIG','这台 SSH 主机已被移除');return h}
  const state=id=>{if(!links.has(id))links.set(id,{state:'off',attempt:0});return links.get(id)}
  const on=()=>{if(!store.read().settings.enabled)throw problem('DISABLED','SSH 主机接入已在设置中停用')}
  const fresh=(map,id)=>{const x=map.get(id);if(!x||Date.now()>x.until)return;return x}
  const keep=(map,x,life=PLAN)=>{const id=token();for(const [k,v] of map)if(Date.now()>v.until||map.size>=KEPT)map.delete(k);map.set(id,{...x,id,until:Date.now()+life});return map.get(id)}

  // ---- connections
  const argsFor=host=>sshArguments(dir,host,{run:tools,home})
  async function open(host,signal){
    on()
    if(host.mode==='removed')throw problem('BRIDGE_UNAVAILABLE','这台主机上的托管实例已卸载。需要时请重新安装')
    if(!host.instanceId||!host.deviceId)throw problem('BRIDGE_UNAVAILABLE','还没有完成接入，请先检查环境')
    const moved=()=>problem('PEER_CHANGED','这台主机上的 DSLINK 设备身份与登记的不同，已停止。请重新检查环境并核对')
    const {channel,device,exited}=await bridge(await argsFor(host),host.instanceId,{run,signal})
    const stop=()=>channel.destroy()
    signal.addEventListener('abort',stop,{once:true})
    try{
      if(device!==host.deviceId)throw moved()
      const session=await dialTunnel(channel,me,actual=>{if(actual!==host.deviceId)throw moved()})
      signal.throwIfAborted()
      return {session,exited}
    }catch(e){
      channel.destroy()
      signal.throwIfAborted()
      if(e.ssh)throw e
      if(e.code==='refused')throw problem('DEVICE_DENIED','远端还没有允许这台设备接入')
      const end=await Promise.race([exited,sleep(1000)])
      throw end instanceof Error?end:problem('SSH_OFFLINE','与这台主机的连接已断开')
    }finally{signal.removeEventListener('abort',stop)}
  }
  // One attempt at a time for each host, whoever asks for it.
  function connect(id){
    const c=state(id)
    if(c.promise)return c.promise
    if(c.session)return Promise.resolve(c.session)
    clearTimeout(c.timer)
    const abort=c.abort=new AbortController()
    Object.assign(c,{wanted:true,state:'connecting',retryAt:undefined})
    c.promise=(async()=>{
      try{
        const {session,exited}=await open(must(id),abort.signal)
        Object.assign(c,{session,state:'on',error:undefined,attempt:0,since:Date.now()})
        session.on('close',async()=>{
          if(c.session!==session)return
          c.session=undefined
          c.state='connecting'
          changed()
          const end=await Promise.race([exited,sleep(1000)])
          if(!c.session&&!c.promise&&c.wanted)failed(id,end instanceof Error?end:problem('SSH_OFFLINE','与这台主机的连接已断开'))
        })
        return session
      }catch(e){
        if(!abort.signal.aborted)failed(id,e)
        throw e
      }finally{c.promise=undefined;changed()}
    })()
    c.promise.catch(()=>{})
    changed()
    return c.promise
  }
  function failed(id,e){
    const c=state(id)
    c.error=plain(e)
    if(closed||!c.wanted||!store.get(id))c.state='off'
    else if(PASSING.has(e.code)){
      const wait=delays[Math.min(c.attempt++,delays.length-1)]*1000*(1+Math.random()*.2)
      c.state='waiting';c.retryAt=Date.now()+wait
      c.timer=setTimeout(()=>connect(id),wait).unref()
    }else{c.state='attention';c.wanted=false}
    changed()
  }
  function disconnect(id){
    const c=state(id),{session}=c
    clearTimeout(c.timer)
    Object.assign(c,{wanted:false,state:'off',error:undefined,session:undefined,retryAt:undefined,attempt:0})
    c.abort?.abort(problem('CANCELLED','已取消'))
    session?.destroy()
    changed()
  }
  async function resume(device){if(paused.delete(device)){await savePaused();changed()}}
  async function pause(device,label){
    paused.set(device,label||'设备 '+safetyCode(device).slice(0,9))
    await savePaused()
    for(const h of store.read().hosts)if(h.deviceId===device)disconnect(h.id)
    changed()
  }
  const dialer=session=>id=>(_,done)=>done(null,streamTo(session,id))
  // Whether the whole way works: the versions and the list of projects come from the device itself.
  async function check(id){
    const dial=dialer(await connect(id)),[about]=await Promise.all([readAbout(dial),readCatalog(dial)])
    return about
  }

  // ---- host keys
  async function inspect({hostId,...where}){
    on()
    const entry=hostId?must(hostId):store.find(sshTarget(where)),target=entry?.target||sshTarget(where)
    const r=await inspectHost(target,{dir,id:entry?.id,home,run:tools})
    const {id}=keep(pending,{target,hostId:entry?.id,state:r.state,found:r.found})
    return {pendingId:id,hostId:entry?.id,target:showTarget(target),state:r.state,source:r.source,type:r.found.type,fingerprint:r.found.fingerprint,previous:r.previous,revoked:r.revoked}
  }
  async function trust({pendingId,fingerprint,label,replace}){
    const p=fresh(pending,pendingId)
    if(!p)throw problem('EXPIRED','核对已过期，请重新读取主机指纹')
    // Whole lines of `ssh-keygen -l` are welcome too.
    const given=/SHA256:[A-Za-z0-9+/]{43}/.exec(String(fingerprint||''))?.[0]
    if(given!==p.found.fingerprint)throw problem('FINGERPRINT','指纹不一致，没有保存。请确认复制完整；如果确实不同，请不要连接这台主机')
    if(p.state==='changed'&&replace!==true)throw problem('HOST_KEY_CHANGED','主机身份已变化。需要先确认替换旧指纹')
    let id=p.hostId&&store.get(p.hostId)?.id
    if(id)disconnect(id)
    else id=await store.add(p.target,label)
    await trustHostKey(dir,id,p.found)
    pending.delete(pendingId)
    changed()
    return {hostId:id}
  }

  // ---- looking at a host and saying what would be done
  const same=(a,b)=>['os','arch','distro','user','uid','home'].every(k=>a[k]===b[k])
  async function choicesFor(host,r){
    const list=[]
    for(const x of r.running)list.push({mode:'reuse',managed:x.managed,instanceId:x.instance,deviceId:x.device,code:safetyCode(x.device),name:x.name,dsh:x.dsh,dslink:x.dslink,available:true})
    const own=r.managed.find(m=>m.instance===host.instanceId)||r.managed.find(m=>r.running.some(x=>x.instance===m.instance))||r.managed[0]
    const alive=own&&r.running.some(x=>x.instance===own.instance)
    const c={mode:'managed',instanceId:own?.instance||token(),action:!own?'install':own.state==='removed'?'reinstall':own.version===version?alive?'current':'start':'upgrade',
      from:own?.version,version,name:own?.name,available:false}
    if(c.action==='current')return list
    list.push(c)
    const lacks=[
      !store.read().settings.install&&'自动安装已在设置中停用',
      r.busy&&'另一次安装或更新正在进行',
      r.link&&'~/.local/share/dslink 是符号链接，为避免写到别处已停止',
      r.os!=='Linux'&&'目标不是 Linux',
      r.os==='Linux'&&!SYSTEMS.includes(r.distro)&&'自动安装目前只支持 Ubuntu 22.04 和 24.04，这台是 '+(r.distro||'未知系统'),
      !['x64','arm64'].includes(r.arch)&&'不支持的架构 '+r.arch,
      r.uid===0&&'请使用普通账户，不要用 root 接入',
      !r.writable&&'家目录不可写',
      r.noexec&&'家目录所在分区禁止运行程序',
      r.missing.length&&'缺少命令 '+r.missing.join('、'),
      !(r.runtime&&r.manager)&&'没有可用的用户级 systemd 服务管理器',
      own?.version&&own.state!=='removed'&&newer(own.version,version)&&'远端是更新的版本 '+own.version+'，请先升级本机的 DSLINK'
    ].filter(Boolean)
    if(lacks.length){c.why=lacks;c.code=r.busy?'INSTALL_BUSY':'HOST_UNSUPPORTED';return list}
    try{
      const p=c.action==='start'?undefined:await packages.describe()
      const pack=p?.packages['linux-'+r.arch]
      if(p){
        Object.assign(c,{dsh:p.dsh,node:p.node,size:pack?.size,bytes:pack?.bytes})
        const need=pack?pack.size+pack.bytes+200e6:0
        if(!pack)c.why=['没有适用于这种架构的安装包']
        else if(r.free<need)c.why=['空间不足：需要约 '+Math.ceil(need/1e6)+' MB，可用 '+Math.floor(r.free/1e6)+' MB']
        else if(own&&own.data!==undefined&&own.data!==p.data)c.why=['这个版本会改变会话数据的格式，暂不支持自动升级']
      }else c.dsh=own.dsh
      if(c.why)c.code='HOST_UNSUPPORTED'
      else c.available=true
    }catch(e){const x=plain(e);c.why=[x.message];c.code=x.code}
    const base='~/.local/share/dslink/'
    Object.assign(c,{lasting:r.linger,service:'dslink-'+c.instanceId+'.service',
      places:[base+'instances/'+c.instanceId+'/','~/.config/systemd/user/dslink-'+c.instanceId+'.service','$XDG_RUNTIME_DIR/dslink/'+c.instanceId+'/',...c.action==='start'?[]:[base+'staging/、'+base+'packages/（完成后清除）']]})
    return list
  }
  async function look({hostId,identity}){
    on()
    const host={...must(hostId)}
    if(identity!==undefined)host.identityRef=identity
    const r=await probe(await argsFor(host),{run,timeout:45000})
    if(identity!==undefined&&identity!==must(hostId).identityRef)await store.edit(hostId,{identityRef:identity})
    const choices=await choicesFor(host,r),plan=keep(plans,{hostId,identityRef:host.identityRef,report:r,choices})
    const row=(label,ok,text)=>({label,ok,text})
    changed()
    return {planId:plan.id,until:plan.until,hostId,target:showTarget(host.target),busy:r.busy,choices,device:{name,code:safetyCode(me.id)},report:[
      row('系统',r.os==='Linux'?SYSTEMS.includes(r.distro)?true:undefined:false,(r.distro||r.os)+' · '+r.arch),
      row('账户',r.uid!==0,r.user+(r.uid===0?'（root）':'')+' · '+r.home),
      row('家目录',r.writable&&!r.noexec,(r.writable?'可写':'不可写')+(r.noexec?' · 禁止运行程序':'')+' · 可用 '+(r.free/1e9).toFixed(1)+' GB'),
      row('依赖',!r.missing.length,r.missing.length?'缺少 '+r.missing.join('、'):'系统命令齐全，Node 与 DSH 由安装包自带'),
      row('用户级服务',r.runtime&&r.manager,r.runtime&&r.manager?'可用':'不可用'),
      row('登出后继续运行',r.linger?true:undefined,r.linger?'已启用驻留':'未启用。账户的所有登录结束后，系统会停止它的服务'),
      row('已有实例',r.running.length?true:undefined,r.running.length?r.running.length+' 个可以接入':r.managed.length?'有未运行的托管实例':r.dsh?'有正在运行的 DSH，但它没有开启 SSH 接入':'没有')
    ]}
  }

  // ---- longer work. One thing at a time for each host, and a second click joins the first.
  function operate(hostId,kind,job){
    const running=[...operations.values()].find(o=>o.hostId===hostId&&o.state==='running')
    if(running)return {operationId:running.id}
    const o={id:token(),hostId,kind,state:'running',stage:'recheck',cancellable:true,at:Date.now(),abort:new AbortController()}
    operations.set(o.id,o)
    for(const [id,x] of operations)if(operations.size>KEPT&&x.state!=='running')operations.delete(id)
    const at=(stage,more)=>{o.stage=stage;o.progress=undefined;Object.assign(o,more);changed()}
    job(o.abort.signal,at,o).then(result=>Object.assign(o,{state:'done',result}),e=>Object.assign(o,o.abort.signal.aborted?{state:'cancelled'}:{state:'failed',error:plain(e)}))
      .finally(()=>{o.cancellable=false;o.progress=undefined;changed()})
    changed()
    return {operationId:o.id}
  }
  async function recheck(plan,signal){
    const host={...must(plan.hostId),identityRef:plan.identityRef},args=await argsFor(host)
    const r=await probe(args,{run,signal,timeout:45000})
    if(!same(r,plan.report))throw problem('PLAN_CHANGED','这台主机的情况在检查之后有变化，请重新检查')
    return {args,r}
  }
  async function apply({planId,mode,instanceId,version:wanted}){
    on()
    const plan=fresh(plans,planId)
    if(!plan)throw problem('EXPIRED','检查结果已过期，请重新检查')
    const choice=plan.choices.find(c=>c.mode===mode&&c.instanceId===instanceId)
    if(!choice?.available||mode==='managed'&&wanted!==choice.version)throw problem('PLAN_CHANGED','所选方式已不可用，请重新检查')
    const device=choice.deviceId
    return operate(plan.hostId,choice.action||'reuse',mode==='reuse'?async(signal,at)=>{
      const {r}=await recheck(plan,signal)
      if(!r.running.some(x=>x.instance===instanceId&&x.device===device))throw problem('PLAN_CHANGED','所选实例已不在运行，请重新检查')
      return attach(plan.hostId,{mode:choice.managed?'managed':'reuse',instanceId,deviceId:device},at)
    }:(signal,at,o)=>install(plan,choice,signal,at,o))
  }
  async function attach(hostId,fields,at){
    const {deviceId}=fields
    at('verify')
    disconnect(hostId)
    await store.edit(hostId,fields)
    await resume(deviceId)
    const about=await check(hostId)
    await store.edit(hostId,{granted:true})
    return {deviceId,dsh:about.dsh}
  }
  // The name of this computer's own unfinished upload.
  const part=me.id.slice(0,12)
  async function install(plan,choice,signal,at,o){
    const {hostId}=plan,before=must(hostId),{args,r}=await recheck(plan,signal)
    if(r.busy)throw problem('INSTALL_BUSY','另一次安装或更新正在进行，请稍后再试')
    const own=r.managed.find(m=>m.instance===choice.instanceId)
    if((own?.version||undefined)!==choice.from||own&&choice.action==='install')throw problem('PLAN_CHANGED','远端的安装在检查之后有变化，请重新检查')
    let script=MANAGE,values=[choice.instanceId],p
    // What the user gave up is taken away. What the network cut off is continued at the next attempt.
    const clear=async()=>{if(signal.aborted&&p)await ask(args,DISCARD,[p.sha256,part],{run,timeout:15000}).catch(()=>{})}
    if(choice.action!=='start'){
      at('package')
      p=await packages.obtain(r.arch,{signal,progress:(done,total)=>{o.progress={done,total}}})
      try{await upload(args,p,signal,at,o)}catch(e){await clear();throw e}
      at('unpack')
      script=UNPACK;values=[p.sha256,token(),p.files,p.bytes]
    }else at('switch',{cancellable:false})
    let answer,failure,checked
    const say=(stdin,m)=>stdin.write(JSON.stringify(m)+'\n')
    const line=(text,stdin)=>{
      let m
      try{m=JSON.parse(text)}catch{return}
      if(!isPlainObject(m))return
      if(typeof m.stage==='string'&&/^[a-z]{1,20}$/.test(m.stage))at(m.stage,m.stage==='switch'?{cancellable:false}:{})
      if(m.done)answer=m
      if(m.error&&!answer)answer={error:String(m.error).slice(0,40)}
      // The new version runs. It stays only if this computer can really reach it.
      if(m.verify&&!checked){
        checked=true
        if(!validDevice(m.verify)||choice.from&&before.instanceId===choice.instanceId&&before.deviceId&&before.deviceId!==m.verify){
          failure=problem('PEER_CHANGED','安装后的设备身份与登记的不同，已恢复原状');return say(stdin,{op:'rollback'})
        }
        attach(hostId,{mode:'managed',instanceId:choice.instanceId,deviceId:m.verify},at).then(()=>say(stdin,{op:'commit'}),e=>{failure=e;say(stdin,{op:'rollback'})})
      }
    }
    // An interruption after the switch began is settled by the host itself: it goes back unless it hears a yes.
    const running=ask(args,script,values,{run,timeout:900000,line,ready:stdin=>{
        signal.addEventListener('abort',()=>{if(o.cancellable)stdin.end()},{once:true})
        say(stdin,{op:choice.action==='start'?'start':'install',instance:choice.instanceId,device:me.id,deviceName:name,from:choice.from||null,...p&&{version:p.version,dsh:p.dsh,node:p.node,data:p.data,digest:p.sha256}})
      }})
    const back=async()=>{
      disconnect(hostId)
      const h=store.get(hostId)
      if(h)await store.edit(hostId,{mode:before.mode,instanceId:before.instanceId,deviceId:before.deviceId,granted:before.granted})
    }
    try{await running}catch(e){failure??=e;if(checked)await back();throw failure}
    await clear()
    signal.throwIfAborted()
    if(answer?.done&&!failure)return {deviceId:must(hostId).deviceId}
    if(checked)await back()
    throw failure||trouble(answer?.error)
  }
  const trouble=code=>({
    busy:problem('INSTALL_BUSY','另一次安装或更新正在进行，请稍后再试'),
    corrupt:problem('PACKAGE_UNVERIFIED','传到远端的安装包校验不符，已停止'),
    archive:problem('PACKAGE_UNVERIFIED','安装包的内容不符合要求，已停止'),
    space:problem('HOST_UNSUPPORTED','远端空间不足，已清除本次暂存'),
    refused:problem('HOST_UNSUPPORTED','远端的 DSLINK 目录不安全（符号链接或权限不符），已停止'),
    changed:problem('PLAN_CHANGED','远端的安装在检查之后有变化，请重新检查'),
    absent:problem('BRIDGE_UNAVAILABLE','远端没有找到这个托管实例，请重新检查环境'),
    preflight:problem('HOST_UNSUPPORTED','新版本在这台主机上无法启动，没有切换'),
    start:problem('BRIDGE_UNAVAILABLE','新版本启动失败，已恢复原来的状态'),
    rollback:problem('BRIDGE_UNAVAILABLE','更新失败，恢复旧版本也没有成功。两个版本和原数据都已保留，服务已停止，请在主机上处理')
  }[code]||problem('BRIDGE_UNAVAILABLE','远端没有完成操作，请重新检查环境'))
  async function upload(args,p,signal,at,o){
    at('upload')
    for(let tries=0;;tries++){
      const {lines:[said]}=await ask(args,OFFER,[p.sha256,p.size,part],{run,signal,timeout:120000})
      if(said==='have')return
      const from=/^at (\d+)$/.exec(said||'')?.[1]
      if(from===undefined)throw trouble('refused')
      const start=Number(from),body=createReadStream(p.path,{start})
      let sent=start
      body.on('data',b=>{sent+=b.length;o.progress={done:sent,total:p.size}})
      try{
        const {lines:[end]}=await ask(args,RECEIVE,[p.sha256,p.size,part,start],{run,signal,body,timeout:3600000})
        if(end==='have')return
        if(end==='full')throw trouble('space')
        if(end==='corrupt'&&tries)throw trouble('corrupt')
      }catch(e){
        if(e.code!=='SSH_OFFLINE'||tries>=3)throw e
        await sleep(delays[Math.min(tries,delays.length-1)]*1000)
      }
      if(tries>=5)throw problem('SSH_OFFLINE','上传多次中断，请稍后重试。已上传的部分会保留')
    }
  }

  // ---- stopping and removing a managed instance
  async function manage(op,{hostId,planId}){
    on()
    const host=must(hostId)
    if(host.mode!=='managed')throw problem('CONFIG','这个实例由主机持有者自己运行，DSLINK 不能停止或卸载它')
    if(!planId){
      const session=state(hostId).session
      const seen=session&&await askDevice(dialer(session),IMPACT).catch(()=>{})
      const text=x=>(Array.isArray(x)?x:[]).filter(s=>typeof s==='string').slice(0,20)
      const {id}=keep(plans,{hostId,op},300000),base='~/.local/share/dslink/instances/'+host.instanceId+'/'
      return {planId:id,op,known:!!seen,sessions:text(seen?.sessions),devices:text(seen?.devices),
        removes:op==='uninstall'?['~/.config/systemd/user/dslink-'+host.instanceId+'.service',base+'releases/',base+'current']:[],
        keeps:op==='uninstall'?[base+'data/（会话、设备身份与设置）','你的项目目录']:['程序与全部数据']}
    }
    const plan=fresh(plans,planId)
    if(!plan||plan.op!==op||plan.hostId!==hostId)throw problem('EXPIRED','确认已过期，请重新操作')
    plans.delete(planId)
    return operate(hostId,op,async(signal,at)=>{
      at(op,{cancellable:false})
      const args=await argsFor(host)
      disconnect(hostId)
      const {lines}=await ask(args,MANAGE,[host.instanceId],{run,timeout:120000,ready:stdin=>stdin.write(JSON.stringify({op,instance:host.instanceId})+'\n')})
      const last=lines.map(l=>{try{return JSON.parse(l)}catch{}}).filter(isPlainObject).at(-1)
      if(!last?.done)throw trouble(last?.error)
      // A removed instance forgets who may come in. Installing it again asks anew.
      if(op==='uninstall')await store.edit(hostId,{mode:'removed',granted:undefined,autoConnect:false})
      return {}
    })
  }
  async function revoke({hostId}){
    on()
    const host=must(hostId)
    let answer
    try{answer=await askDevice(dialer(await connect(hostId)),LEAVE)}
    catch(e){
      if(e.code==='DEVICE_DENIED'){await store.edit(hostId,{granted:undefined});disconnect(hostId);return {revoked:true}}
      throw problem('NOT_REVOKED','尚未撤销：现在联系不上远端。可以稍后重试，或在那台主机上运行下面的命令')
    }
    if(answer.revoked!==true)throw problem('NOT_REVOKED','尚未撤销：远端没有确认')
    await store.edit(hostId,{granted:undefined,autoConnect:false})
    // Another way to the same device must not take its place unasked.
    await pause(host.deviceId,host.label)
    return {revoked:true}
  }
  async function forget({hostId}){
    const host=must(hostId)
    disconnect(hostId)
    for(const o of operations.values())if(o.hostId===hostId&&o.state==='running')throw problem('INSTALL_BUSY','这台主机上还有操作在进行')
    await store.change(s=>({...s,hosts:s.hosts.filter(h=>h.id!==hostId),
      left:host.granted?[{id:hostId,deviceId:host.deviceId,instanceId:host.instanceId,label:host.label,target:showTarget(host.target)},...s.left].slice(0,20):s.left}))
    forgetHostKey(dir,hostId)
    links.delete(hostId)
    changed()
    return {}
  }

  const actions={
    'ssh.identities':async()=>({identities:(await identities({run:tools,home})).map(({ref,name,type,source,ready})=>({ref,name,type,source,ready}))}),
    'ssh.inspect':inspect,'ssh.trust':trust,'ssh.probe':look,'ssh.apply':apply,
    async 'ssh.connect'({hostId}){const h=must(hostId);on();if(h.deviceId)await resume(h.deviceId);state(hostId).attempt=0;await connect(hostId).then(()=>h.granted?undefined:store.edit(hostId,{granted:true}));return {}},
    'ssh.disconnect'({hostId}){must(hostId);disconnect(hostId);return {}},
    'ssh.revoke':revoke,'ssh.forget':forget,
    'ssh.stop':body=>manage('stop',body),'ssh.uninstall':body=>manage('uninstall',body),
    'ssh.status':({operationId})=>({operation:view(operations.get(operationId))}),
    'ssh.cancel'({operationId}){
      const o=operations.get(operationId)
      if(o?.state==='running'&&!o.cancellable)throw problem('TOO_LATE','已经开始切换，会先完成或恢复原状')
      if(o?.state==='running')o.abort.abort(problem('CANCELLED','已取消'))
      return {operation:view(o)}
    },
    async 'ssh.option'({hostId,autoConnect,sshOnly,label}){
      must(hostId)
      await store.edit(hostId,{...typeof autoConnect==='boolean'&&{autoConnect},...typeof sshOnly==='boolean'&&{sshOnly:sshOnly||undefined},...typeof label==='string'&&store.label(label)&&{label:store.label(label)}})
      changed()
      return {}
    },
    async 'ssh.settings'({enabled,install}){
      await store.change(s=>({...s,settings:{...s.settings,...typeof enabled==='boolean'&&{enabled},...typeof install==='boolean'&&{install}}}))
      if(!store.read().settings.enabled)for(const h of store.read().hosts)disconnect(h.id)
      changed()
      return {}
    },
    async 'ssh.dismiss'({hostId}){await store.change(s=>({...s,left:s.left.filter(x=>x.id!==hostId)}));return {}},
    async 'device.stop'({deviceId,name}){if(!validDevice(deviceId))throw problem('CONFIG','请选择设备');await pause(deviceId,store.label(name));return {}},
    async 'device.resume'({deviceId}){await resume(deviceId);return {}}
  }
  const view=o=>o&&{id:o.id,hostId:o.hostId,kind:o.kind,state:o.state,stage:o.stage,progress:o.progress,cancellable:o.cancellable,error:o.error,result:o.result}
  for(const h of store.read().hosts)if(h.autoConnect&&h.instanceId&&h.deviceId&&!paused.has(h.deviceId)&&store.read().settings.enabled)connect(h.id)
  return {
    actions,
    rename(next){name=next},
    // Only connections that stand, each with the tunnel that proved which device it is.
    routes(){
      return store.read().hosts.flatMap(h=>{
        const session=links.get(h.id)?.session
        return session&&!session.destroyed?[{key:'ssh|'+h.id,kind:'ssh',id:h.deviceId,name:h.label,rank:.5,session}]:[]
      })
    },
    label:device=>store.read().hosts.find(h=>h.deviceId===device)?.label,
    /* A device the user stopped has no way in at all, and one whose SSH host shows another identity has none either
       until somebody has looked. A host kept to SSH never moves to another way by itself. */
    permits(device,kind){
      if(paused.has(device))return false
      const {hosts,settings}=store.read()
      if(settings.enabled)for(const h of hosts)if(h.deviceId===device){
        const c=links.get(h.id)
        if(c?.state==='attention'&&IDENTITY.has(c.error?.code))return false
        if(h.sshOnly&&kind!=='ssh')return false
      }
      return true
    },
    status(){
      const {hosts,settings,left}=store.read(),busy=[...operations.values()]
      const command=(instance,code)=>'sh "$XDG_RUNTIME_DIR/dslink/'+instance+'/run" '+code
      return {
        ...settings,problem:store.broken(),
        paused:[...paused].map(([id,name])=>({id,name,code:safetyCode(id)})),
        left:left.map(x=>({...x,command:command(x.instanceId,'remove '+safetyCode(me.id))})),
        hosts:hosts.map(h=>{
          const c=links.get(h.id),o=busy.findLast(x=>x.hostId===h.id)
          return {id:h.id,label:h.label,target:showTarget(h.target),mode:h.mode,instanceId:h.instanceId,deviceId:h.deviceId,code:h.deviceId?safetyCode(h.deviceId):undefined,
            autoConnect:h.autoConnect===true,sshOnly:h.sshOnly===true,granted:h.granted===true,identity:h.identityRef,fingerprint:hostKey(dir,h.id)?.fingerprint,
            state:c?.state||'off',error:c?.error,retryAt:c?.retryAt,paused:paused.has(h.deviceId),
            allow:h.instanceId&&command(h.instanceId,'allow '+safetyCode(me.id)),remove:h.instanceId&&command(h.instanceId,'remove '+safetyCode(me.id)),
            operation:o&&view(o)}
        })
      }
    },
    close(){
      closed=true
      for(const o of operations.values())if(o.state==='running'&&o.cancellable)o.abort.abort(problem('CANCELLED','已取消'))
      for(const id of links.keys())disconnect(id)
    }
  }
}
export {LEAVE,IMPACT}
