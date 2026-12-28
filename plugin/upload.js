import {join,extname,resolve} from 'node:path'
import {randomUUID} from 'node:crypto'
import {link,open,realpath,unlink} from 'node:fs/promises'
import {folderOf} from './catalog.js'
import {utf8Bytes,cleanLine} from './text.js'
const LIMIT=8*1024*1024

// One user-selected leaf, never a caller-supplied destination directory.
export function leaf(name){
  if(!name || name.startsWith('.') || name.endsWith('.') || cleanLine(name)!==name.replace(/ +/g,' ') ||
    name!==name.trim() || utf8Bytes(name)>225 || /[<>:"/\\|?*\x00-\x1f\x7f]/u.test(name) ||
    /^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\.|$)/i.test(name))throw Error('invalid name')
  return name
}
export async function storeFile(root,name,body,signal,stillAllowed){
  leaf(name)
  const directory=await realpath(root)
  if(resolve(directory)!==resolve(root))throw Error('workspace moved')
  const tmp=join(directory,'.link-'+randomUUID()+'.part')
  const fd=await open(tmp,'wx',0o600)
  try{
    let total=0
    try{
      for await(const b of body){
        signal.throwIfAborted()
        total+=b.length
        if(total>LIMIT)throw Error('size')
        await fd.writeFile(b)
      }
    }finally{await fd.close()}
    const ext=extname(name),stem=name.slice(0,name.length-ext.length)
    for(let i=0;i<=999;i++){
      const candidate=i?stem+' ('+i+')'+ext:name
      signal.throwIfAborted()
      if(!stillAllowed())throw Error('revoked')
      try{
        await link(tmp,join(directory,candidate))
        return {name:candidate,size:total}
      }catch(e){if(e.code!=='EEXIST')throw e}
    }
    throw Error('too many duplicates')
  }finally{await unlink(tmp).catch(()=>{})}
}
// relay is read per request: saving DSLINK settings replaces the connection.
export function uploadRoute(ctx,relay){
  return {
    path:'/api/dsh-link-upload',methods:['POST'],requestBody:'streaming',
    async fetch(req){
      const id=req.headers.get('x-dsh-link'),workspace=req.headers.get('x-workspace-id')
      const folder=()=>{const all=ctx.workspaceRegistry,w=all.list().find(w=>w.id===workspace);return w&&folderOf(all,w)}
      const root=folder()
      const allowed=()=>!!id&&!!relay()?.source(id)&&!!root&&folder()===root
      if(!allowed()||req.headers.get('x-link-action')!=='1')return new Response(null,{status:403})
      if(Number(req.headers.get('content-length'))>LIMIT)return new Response(null,{status:413})
      try{
        const name=decodeURIComponent(req.headers.get('x-file-name')||'')
        const saved=await storeFile(root,name,req.body||[],req.signal,allowed)
        return Response.json(saved)
      }catch{return Response.json({error:'无法写入项目，请检查文件名、大小及目录权限。'},{status:400})}
    }
  }
}
