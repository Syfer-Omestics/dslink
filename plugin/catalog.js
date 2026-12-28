import {cleanLine,isPlainObject,truncateChars} from './text.js'
const label=(x,fallback)=>typeof x==='string'&&cleanLine(x)?truncateChars(cleanLine(x),160):fallback
import http from 'node:http'
import {createHash,randomBytes} from 'node:crypto'

// The folder new sessions of a workspace start in. Since DSH 0.4 it is kept apart from the workspace.
export const folderOf=(registry,w)=>w.path??registry.environments.mainDirectory(w.defaultEnvironmentId)
// Only return sidebar metadata. No model credentials, conversations, file contents or config.
export function catalogRows(workspaces, archived, items, folder=w=>w.path) {
  const hidden=new Set(archived)
  const byId=new Map(items.filter(s=>!s.parentSessionId && !hidden.has(s.sessionId))
    .map(s=>[s.sessionId,{id:s.sessionId,title:label(s.projections?.values?.title,s.blank?'新会话':'未命名会话'),
      time:s.updatedAt,running:s.running,blank:s.blank}]))
  return workspaces.map(w=>({
    id:w.id,title:label(w.title,'未命名项目'),path:folder(w),
    sessions:[...w.sessionIds].map(id=>byId.get(id)).filter(Boolean).sort((a,b)=>b.time-a.time)
  }))
}

// Tells other devices that this one can answer with changes only.
export const CHANGES='sessions.changes.v1'
// What another device does not have yet. `known` is what it was told before: {session id: stamp}.
export function sessionChanges(items,known){
  const seen=isPlainObject(known)?known:{},stamps={},now=new Set(items.map(s=>s.sessionId))
  const changed=items.filter(s=>{
    const stamp=createHash('sha256').update(JSON.stringify(s)).digest('base64url').slice(0,16)
    if(Object.hasOwn(seen,s.sessionId)&&seen[s.sessionId]===stamp)return false
    stamps[s.sessionId]=stamp
    return true
  })
  return {items:changed,stamps,gone:Object.keys(seen).filter(id=>!now.has(id))}
}

// Same encrypted, fixed-destination tunnel as the Web client, without opening a browser.
export function ask(dial,op,fields,signal) {
  const id=randomBytes(16).toString('hex')
  return new Promise((resolve,reject)=>{
    const req=http.request({path:'/api/dsh-link',method:'POST',headers:{
      host:'127.0.0.1',connection:'close','content-type':'application/json','x-link-action':'1','x-dsh-link':id
    },createConnection:dial(id),signal:signal?AbortSignal.any([signal,AbortSignal.timeout(12000)]):AbortSignal.timeout(12000)},res=>{
      let size=0
      const chunks=[]
      res.on('error',reject).on('data',b=>{
        size+=b.length
        if(size>4*1024*1024)res.destroy(Error('answer too large'))
        else chunks.push(b)
      }).on('end',()=>{
        try{
          const data=JSON.parse(Buffer.concat(chunks))
          if(!isPlainObject(data))throw Error('incompatible')
          resolve(data)
        }catch(e){reject(e)}
      })
    })
    req.on('error',reject)
    req.end(JSON.stringify({...fields,op}))
  })
}
export async function readCatalog(dial) {
  const {workspaces}=await ask(dial,'catalog')
  if(!Array.isArray(workspaces)||!workspaces.every(w=>isPlainObject(w)&&typeof w.id==='string'&&Array.isArray(w.sessions)))throw Error('incompatible')
  return workspaces
}
export async function readSessions(dial,known,page) {
  const {items,stamps,gone,more}=await ask(dial,'sessions',{known,page})
  if(!Array.isArray(items)||!isPlainObject(stamps)||!Array.isArray(gone)||!items.every(s=>typeof s?.sessionId==='string'))throw Error('incompatible')
  return {items,stamps,gone,...page&&{more:!!more}}
}
// Which versions the other device runs, and what else it understands. DSLINK before 0.6 does not say.
export async function readAbout(dial) {
  const about=await ask(dial,'about'),version=x=>typeof x==='string'&&x.length<60?cleanLine(x):undefined
  const capabilities=(Array.isArray(about.capabilities)?about.capabilities:[]).filter(x=>typeof x==='string'&&x.length<60).slice(0,50)
  return {dsh:version(about.dsh),dslink:version(about.dslink),capabilities,...isPlainObject(about.metrics)&&{metrics:about.metrics}}
}

// The ids already displayed are the cursor. Timestamps may move while a page
// is open, so a numeric offset would skip (or duplicate) rows after edits.
export const PAGES='sessions.pages.v1'
export function sessionPage(items,known,page,registry){
  const seen=isPlainObject(known)?known:{}
  const size=Number.isInteger(page?.size)?Math.max(1,Math.min(page.size,50)):20
  const pinned=new Set(registry.pinnedSessionIds),archived=new Set(registry.archivedSessionIds)
  const focus=new Set([page?.focus].flat())
  const priority=s=>focus.has(s.sessionId)?0:s.parentSessionId?6:archived.has(s.sessionId)?5:
    pinned.has(s.sessionId)?1:s.running?2:s.blank?4:3
  const ordered=[...items].sort((a,b)=>priority(a)-priority(b)||b.updatedAt-a.updatedAt||a.sessionId.localeCompare(b.sessionId))
  const existing=new Set(items.map(s=>s.sessionId))
  const missing=ordered.filter(s=>!Object.hasOwn(seen,s.sessionId))
  const project=page?.workspace&&registry.list().find(w=>w.id===page.workspace)
  const scope=project&&new Set(project.sessionIds)
  const added=page?.next?(scope?missing.filter(s=>scope.has(s.sessionId)):missing).slice(0,size):
    ordered.slice(0,size).filter(s=>!Object.hasOwn(seen,s.sessionId))
  const rows=page?.next?added:[...added,...items.filter(s=>Object.hasOwn(seen,s.sessionId))]
  const changes=sessionChanges(rows,seen)
  changes.gone=Object.keys(seen).filter(id=>!existing.has(id))
  changes.more=missing.length>added.length
  return changes
}
