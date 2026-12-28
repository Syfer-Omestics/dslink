import {execFileSync} from 'node:child_process'
import {mkdirSync,readFileSync} from 'node:fs'
import {hostname,userInfo} from 'node:os'
import {dirname} from 'node:path'
import {safetyCode,validDevice} from './identity.js'
import {save} from './pair.js'
import {deviceName} from './roster.js'
import {isPlainObject} from './text.js'
/* What this computer is called, and what other devices call themselves. Devices tell each other inside their own
   encrypted connection. What a server says about names only counts for a device that has not been met yet. A name is
   a label and may repeat. Permissions belong to the id a device is registered under, which never changes, and to
   its key. */
const KNOWN=256
/* The name without a choice: the computer and who uses it. Two accounts of one computer are two devices, and many
   computers leave the factory with the same name. */
export function usualName({env=process.env,platform=process.platform,host=hostname(),user=userInfo,run=execFileSync}={}){
  if(env.DSH_LINK_NAME)return env.DSH_LINK_NAME
  let device=host.replace(/\.(local|lan|home)$/i,''),who=''
  // The name in System Settings. The host name of a Mac may change with the network it is in.
  if(platform==='darwin')try{device=run('/usr/sbin/scutil',['--get','ComputerName'],{encoding:'utf8',timeout:2000,stdio:['ignore','pipe','ignore']}).trim()||device}catch{}
  try{who=user().username}catch{who=env.USER||env.USERNAME}
  who=[...clean(who)].slice(0,16).join('')
  return who?[...deviceName(device)].slice(0,39-[...who].length).join('').trim()+'-'+who:deviceName(device)
}
export const clean=value=>typeof value==='string'&&value.trim()?deviceName(value):''
export function nameBook(file,usual){
  let chosen='',known={},queue=Promise.resolve()
  usual=deviceName(usual)
  // Losing this file only costs labels, so a damaged one is replaced with the next change.
  try{
    const saved=JSON.parse(readFileSync(file,'utf8'))
    chosen=clean(saved.name)
    known=Object.fromEntries(Object.entries(isPlainObject(saved.known)?saved.known:{}).filter(([id,n])=>validDevice(id)&&clean(n)).map(([id,n])=>[id,clean(n)]).slice(-KNOWN))
  }catch{}
  function write(){
    const run=queue.then(()=>{
      mkdirSync(dirname(file),{recursive:true,mode:0o700})
      return save(file,{...chosen&&{name:chosen},known})
    })
    queue=run.catch(()=>{})
    return run
  }
  return {
    usual,
    own:()=>chosen||usual,
    chosen:()=>chosen,
    of:id=>Object.hasOwn(known,id)?known[id]:undefined,
    // An empty name brings back the usual one.
    async rename(value){
      const before=chosen
      chosen=clean(value)
      try{await write()}catch(e){chosen=before;throw e}
      return chosen||usual
    },
    learn(id,value){
      const name=clean(value)
      if(!validDevice(id)||name===(known[id]||''))return false
      const {[id]:_,...rest}=known
      known=Object.fromEntries([...Object.entries(rest),...name?[[id,name]]:[]].slice(-KNOWN))
      write().catch(()=>{})
      return true
    },
    settled:()=>queue
  }
}
/* The name to register on a server. Since 0.8 a server tells devices apart by ids of its own and takes any name. One
   from before wants letters and digits only, and no name twice, hence the start of this computer's code at the end.
   Nothing if no letter or digit is left of the name. */
export function serverName(names,id){
  for(const name of names){
    const plain=name.normalize('NFKD').replace(/[\p{M}'’]/gu,'').replace(/[^A-Za-z0-9_-]+/g,'-').replace(/-{2,}/g,'-').slice(0,35).replace(/^[-_]+|[-_]+$/g,'')
    if(plain)return plain+'-'+safetyCode(id).slice(0,4)
  }
}
// Whether a person gave this registered name, or it was made up here. A server from before 0.8 has no other id.
export const madeUp=(name,id)=>/^dslink-[0-9a-f]{12}$/.test(name)||name.endsWith('-'+safetyCode(id).slice(0,4))
