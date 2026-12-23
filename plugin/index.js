import {configure,publicInfo,saveAllow,sshArgs} from './pair.js'
import {validAllow} from './wire.js'
import {uploadRoute} from './upload.js'
import {readFileSync} from 'node:fs'
import {homedir} from 'node:os'
import {join} from 'node:path'
import {catalogRows} from './catalog.js'
import {relay} from './link.js'
export const name='dslink'
export const inject=['connection','connection.authentication','webServer','workspaceRegistry','sessionController']
export function apply(ctx){
  const configFile=process.env.DSH_LINK_CONFIG || join(homedir(),'.dsh-link','config.json')
  const peers=new Map()
  let link,problem='',config,busy=false,disposed=false
  function leave(source) {
    const peer=peers.get(source)
    peers.delete(source)
    peer?.dispose().catch(()=>{})
  }
  const read=()=>JSON.parse(readFileSync(configFile,'utf8'))
  function start(next){
    const args=next.address?sshArgs(configFile,next):undefined
    link?.close()
    for(const id of peers.keys())leave(id)
    config=next
    link=relay({...next,args},()=>ctx.webServer.port,leave)
    problem=''
  }
  try {
    start(read())
  } catch(e) {problem=e.code==='ENOENT'?'前往设置 → DSLINK 配置连接':'无法读取连接设置，请检查配置文件'}
  ctx.effect(()=>{
    const timer=setInterval(()=>{if(config?.share)try{link?.updateAllow(read().allow)}catch{}},5000)
    return ()=>clearInterval(timer)
  },'DSLINK: reload device permissions')
  ctx.effect(()=>()=>{disposed=true;link?.close();for(const id of peers.keys())leave(id)},'DSLINK: SSH')
  ctx.effect(()=>ctx.connection.fetch.register(uploadRoute(ctx,()=>link)),'DSLINK: upload to workspace')
  ctx.connection.authentication.register({
    authenticate({headers}) {
      const id=headers instanceof Headers?headers.get('x-dsh-link'):headers['x-dsh-link']
      const source=id && link?.source(id)
      if(!source)return
      if(!peers.has(source))peers.set(source,ctx.connection.createPeer({principal:{kind:'owner'}}))
      return peers.get(source)
    }
  })
  ctx.effect(()=>ctx.connection.fetch.register({
    path:'/api/dsh-link',methods:['POST'],requestBody:'buffered',
    async fetch(req){
      if(req.headers.get('x-link-action')!=='1')return new Response(null,{status:403})
      try {
        const {op,to,parent,address,allow}=await req.json()
        if(req.headers.has('x-dsh-link')){
          if(op!=='catalog')return Response.json({remote:true})
          const {items}=await ctx.sessionController.list({},req.signal)
          const registry=ctx.workspaceRegistry
          return Response.json({workspaces:catalogRows(registry.list(),registry.archivedSessionIds,items)})
        }
        if(op==='configure'||op==='settings'){
          const result=(issue)=>Response.json({...publicInfo(configFile,config),...(link?.status()||{}),issue},{headers:{'cache-control':'no-store'}})
          if(op==='configure'){
            if(busy)return result('正在保存')
            busy=true
            try{
              const next=await configure(configFile,address,config)
              if(!disposed)start(next)
            }catch(e){return result(e.code?'配置保存失败，请检查文件权限':e.message)}
            finally{busy=false}
          }
          return result()
        }
        if(!link)return Response.json({error:problem})
        if(op==='catalog')return Response.json({workspaces:await link.catalog(to)})
        if(op==='embed'){
          const local='http://127.0.0.1:'+ctx.webServer.port
          if(parent!==local && parent!=='http://localhost:'+ctx.webServer.port && parent!=='dsh-app://app')return new Response(null,{status:403})
          return Response.json({url:await link.open(to,parent)},{headers:{'cache-control':'no-store'}})
        }
        if(op==='open')return Response.json({url:await link.open(to)},{headers:{'cache-control':'no-store'}})
        if(op==='allow'){
          if(!validAllow(allow))throw Error('invalid allowlist')
          config=await saveAllow(configFile,allow)
          link.updateAllow(allow)
        }
        if(op==='close')link.forget(to)
        if(op==='start'||op==='stop')link.share(op==='start')
        return Response.json(link.status())
      }catch{return Response.json({error:'连接已变化，请刷新后重试'})}
    }
  }),'DSLINK: owner actions')
}
