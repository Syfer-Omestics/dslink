import {cleanLine,isPlainObject,truncateChars} from './text.js'
const label=(x,fallback)=>typeof x==='string'&&cleanLine(x)?truncateChars(cleanLine(x),160):fallback
import http from 'node:http'
import {randomBytes} from 'node:crypto'

// Only return sidebar metadata. No model credentials, conversations, file contents or config.
export function catalogRows(workspaces, archived, items) {
  const hidden=new Set(archived)
  const byId=new Map(items.filter(s=>!s.parentSessionId && !hidden.has(s.sessionId))
    .map(s=>[s.sessionId,{id:s.sessionId,title:label(s.projections?.values?.title,s.blank?'新会话':'未命名会话'),
      time:s.updatedAt,running:s.running,blank:s.blank}]))
  return workspaces.map(w=>({
    id:w.id,title:label(w.title,'未命名项目'),path:w.path,
    sessions:[...w.sessionIds].map(id=>byId.get(id)).filter(Boolean).sort((a,b)=>b.time-a.time)
  }))
}

// Same encrypted, fixed-destination tunnel as the Web client, without opening a browser.
function ask(dial,op) {
  const id=randomBytes(16).toString('hex')
  return new Promise((resolve,reject)=>{
    const req=http.request({path:'/api/dsh-link',method:'POST',headers:{
      host:'127.0.0.1',connection:'close','content-type':'application/json','x-link-action':'1','x-dsh-link':id
    },createConnection:dial(id),signal:AbortSignal.timeout(12000)},res=>{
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
    req.end(JSON.stringify({op}))
  })
}
export async function readCatalog(dial) {
  const {workspaces}=await ask(dial,'catalog')
  if(!Array.isArray(workspaces)||!workspaces.every(w=>isPlainObject(w)&&typeof w.id==='string'&&Array.isArray(w.sessions)))throw Error('incompatible')
  return workspaces
}
// Which versions the other device runs, and what else it understands. DSLINK before 0.6 does not say.
export async function readAbout(dial) {
  const about=await ask(dial,'about'),version=x=>typeof x==='string'&&x.length<60?cleanLine(x):undefined
  const capabilities=(Array.isArray(about.capabilities)?about.capabilities:[]).filter(x=>typeof x==='string'&&x.length<60).slice(0,50)
  return {dsh:version(about.dsh),dslink:version(about.dslink),capabilities}
}
