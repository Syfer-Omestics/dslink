import {createServer,connect} from 'node:net'
import {randomBytes} from 'node:crypto'
import {chmodSync,existsSync,lstatSync,mkdirSync,readFileSync,readdirSync,renameSync,rmSync,writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {safetyCode,validDevice} from './identity.js'
import {save} from './pair.js'
import {deviceName} from './roster.js'
import {isPlainObject} from './text.js'
/* The other end of an SSH connection: lets devices that signed in to this account over SSH reach this DSH, if its
   owner said so for each of them. The way in is a socket in the account's private runtime folder. No port is opened
   and nothing here ever connects to another device. */
export const PROTOCOL=1
const LIMIT=16,WAITING=8
const program=fileURLToPath(new URL('./ssh-bridge.mjs',import.meta.url))
const uid=process.getuid?.()
// A folder of this account that nobody else can enter.
function own(path,create){
  if(create)mkdirSync(path,{recursive:true,mode:0o700})
  const s=lstatSync(path)
  if(!s.isDirectory()||s.uid!==uid)throw Error('not private')
  if(s.mode&0o077){if(!create)throw Error('not private');chmodSync(path,0o700)}
  return path
}
export function runtimeFolder(env=process.env){
  if(process.platform!=='linux'&&!env.DSLINK_RUNTIME_DIR)return
  try{return own(env.DSLINK_RUNTIME_DIR||env.XDG_RUNTIME_DIR||'/run/user/'+uid)}catch{}
}

export function createAccess({dir,me,name,versions={},runtime,managed=false,hidden=false,incoming,changed=()=>{},preview}){
  const file=join(dir,'ssh-access.json'),asking=new Map(),sockets=new Set(),held=new Set()
  let state={schema:1,instance:randomBytes(8).toString('hex'),enabled:false,devices:{}},broken='',notice='',servers=[],folder,queue=Promise.resolve(),closed=false,tried=false
  name=deviceName(name)
  try{
    const saved=JSON.parse(readFileSync(file,'utf8'))
    if(saved?.schema!==1||!/^[0-9a-f]{16}$/.test(saved.instance)||!isPlainObject(saved.devices)||!Object.keys(saved.devices).every(validDevice))throw Error('invalid')
    state={schema:1,instance:saved.instance,enabled:saved.enabled===true,
      devices:Object.fromEntries(Object.entries(saved.devices).map(([id,d])=>[id,{name:deviceName(d?.name),at:Number(d?.at)||0}])),
      ...saved.trial&&{trial:{device:String(saved.trial.device),until:Number(saved.trial.until)||0}}}
  }catch(e){if(e.code!=='ENOENT')broken='无法读取 SSH 接入设置，请检查 '+file}
  // Written before it counts, so a permission that was taken back never returns with a restart.
  function change(edit){
    const run=queue.then(async()=>{
      if(broken)throw Error(broken)
      const next={...state,...edit(state)}
      mkdirSync(dir,{recursive:true,mode:0o700})
      await save(file,next)
      state=next
    })
    queue=run.catch(()=>{})
    return run
  }
  const trusts=id=>state.enabled&&Object.hasOwn(state.devices,id)
  /* A version that host.mjs has just switched to may still be taken back, with everything done in it. Until it is
     settled the computer that installs it gets one connection, to see whether it works. All others wait. Without a
     word in time nobody gets in any more, so no work is ever done in a version that is about to go. */
  const overdue=()=>!!state.trial&&Date.now()>state.trial.until
  function authorize(id){
    if(trusts(id)){
      asking.delete(id)
      if(!state.trial||id===state.trial.device&&!tried&&(tried=true))return true
      return new Promise(ok=>held.add(()=>ok(trusts(id))))
    }
    // Somebody with a login here knocked. The owner sees the code and decides.
    if(state.enabled&&validDevice(id)){
      asking.delete(id);asking.set(id,Date.now())
      if(asking.size>WAITING)asking.delete(asking.keys().next().value)
      changed()
    }
    return false
  }
  async function allow(id,label){
    if(!validDevice(id)||id===me.id)throw Error('请选择正在申请接入的设备')
    await change(s=>({devices:{...s.devices,[id]:{name:deviceName(label||'设备 '+safetyCode(id).slice(0,9)),at:Date.now()}}}))
    asking.delete(id);changed()
  }
  // From here on nothing new is let in. What is open ends with `changed`, after `ms` if an answer is still on its way.
  async function remove(id,ms=0){
    if(!Object.hasOwn(state.devices,id))return
    await change(s=>{const devices={...s.devices};delete devices[id];return {devices}})
    if(ms)setTimeout(changed,ms)
    else changed()
  }

  // ---- the sockets
  const track=socket=>{
    sockets.add(socket)
    socket.on('error',()=>{}).on('close',()=>sockets.delete(socket))
  }
  function enter(socket){
    if(sockets.size>=LIMIT)return socket.destroy()
    track(socket)
    // Says who answers. The other side compares this, and then the keys themselves.
    socket.write('DSLINK-BRIDGE/1 '+state.instance+' '+me.id+'\n',()=>{if(!socket.destroyed)incoming('ssh',socket)})
  }
  // For the owner of this account on its own command line. See ssh-bridge.mjs.
  function local(socket){
    track(socket)
    let text=''
    socket.setTimeout(10000,()=>socket.destroy()).setEncoding('utf8').on('data',async s=>{
      text+=s
      if(text.length>1000)return socket.destroy()
      if(!text.includes('\n'))return
      socket.pause()
      let answer
      try{
        const {op,code,port}=JSON.parse(text),plain=String(code||'').toUpperCase().replace(/[^A-Z0-9]/g,'')
        const match=ids=>plain.length>=8?ids.filter(id=>safetyCode(id).replaceAll('-','').startsWith(plain)):[]
        const one=(ids,none)=>{const m=match(ids);if(m.length!==1)throw Error(none);return m[0]}
        if(op==='allow')await allow(one([...asking.keys()],'没有这个验证码的申请。请先在那台电脑上点「连接」，再核对验证码'))
        else if(op==='remove')await remove(one(Object.keys(state.devices),'没有这个验证码的设备'))
        else if(op==='settled'){
          await change(()=>({trial:undefined}))
          for(const enter of held)enter()
          held.clear()
        }
        // On a host without a screen nobody can answer a request for a development page, so it is allowed ahead.
        else if(op==='preview'){
          if(!preview)throw Error('这个实例不支持开发预览')
          await preview(code==='off'?undefined:one(Object.keys(state.devices),'没有这个验证码的设备'),Number(port))
        }
        const s=status()
        answer={devices:s.devices,asking:s.asking}
      }catch(e){answer={error:/[\u4e00-\u9fff]/.test(e.message)?e.message:'操作失败'}}
      socket.end(JSON.stringify(answer)+'\n')
    })
  }
  const answers=path=>new Promise(resolve=>{
    const s=connect(path)
    s.on('connect',()=>{s.destroy();resolve(true)}).on('error',()=>resolve(false))
  })
  const quote=s=>"'"+s.replaceAll("'","'\\''")+"'"
  function listen(path,handler){
    return new Promise((resolve,reject)=>{
      const server=createServer(handler)
      server.on('error',reject).listen(path,()=>{chmodSync(path,0o600);resolve(server)})
    })
  }
  const put=(f,text)=>{writeFileSync(join(folder,f+'.new'),text,{mode:0o600});renameSync(join(folder,f+'.new'),join(folder,f))}
  const describe=()=>put('instance.json',JSON.stringify({protocol:PROTOCOL,instance:state.instance,device:me.id,name,...versions,managed,...hidden&&{hidden}}))
  let turning=Promise.resolve()
  // Brings the sockets in line with the setting.
  const turn=()=>turning=turning.then(async()=>{
    if(closed||!state.enabled||broken||overdue()){
      stop()
      // Also what a crash left there, so that nobody takes it for running.
      const left=overdue()&&place()&&join(place(),'dslink',state.instance)
      if(left&&!await answers(join(left,'bridge.sock')))rmSync(left,{recursive:true,force:true})
      return
    }
    // The system empties this folder when the account signs out completely, and makes a new one at the next login.
    if(servers.length&&existsSync(join(folder,'bridge.sock')))return
    stop()
    notice=''
    const runtime=place()
    if(!runtime){notice='这台电脑没有账户私有的运行目录（XDG_RUNTIME_DIR），不能通过 SSH 接入';return}
    try{
      own(join(runtime,'dslink'),true)
      const home=own(join(runtime,'dslink',state.instance),true),socket=join(home,'bridge.sock')
      if(await answers(socket)){notice='另一个正在运行的 DSH 使用了同一份设置，SSH 接入由它提供';return}
      for(const f of readdirSync(home))rmSync(join(home,f),{force:true,recursive:true})
      folder=home
      put('run','#!/bin/sh\nELECTRON_RUN_AS_NODE=1 exec '+[process.execPath,program,home].map(quote).join(' ')+' "$@"\n')
      describe()
      servers=[await listen(join(home,'control.sock'),local),await listen(socket,enter)]
      if(closed||!state.enabled)stop()
    }catch{stop();notice='无法开启 SSH 接入，请检查运行目录的权限：'+runtime}
    changed()
  }).catch(()=>{})
  const place=()=>runtime||runtimeFolder()
  const timer=setInterval(()=>{if(state.enabled)turn()},5000).unref()
  function stop(){
    for(const s of servers)s.close()
    servers=[]
    for(const s of sockets)s.destroy()
    held.clear()
    if(folder)try{rmSync(folder,{recursive:true,force:true})}catch{}
    folder=undefined
  }
  turn()
  function status(){
    const row=(id,more)=>({id,code:safetyCode(id),...more})
    return {
      supported:!!place(),enabled:state.enabled,running:servers.length>0,managed,instance:state.instance,notice:broken||notice,
      devices:Object.entries(state.devices).map(([id,d])=>row(id,d)),
      asking:[...asking].map(([id,at])=>row(id,{at})),
      command:folder?'sh '+quote(join(folder,'run')):undefined
    }
  }
  return {
    trusts,authorize,allow,remove,status,ready:()=>turning,
    name:id=>state.devices[id]?.name,
    // Shown to whoever looks for a DSH on this computer over SSH.
    rename(next){name=deviceName(next);if(folder)try{describe()}catch{}},
    async enable(on){
      await change(()=>({enabled:on===true}))
      if(!on)asking.clear()
      changed()
      await turn()
    },
    close(){closed=true;clearInterval(timer);stop()}
  }
}
