import {configure,publicInfo,sshArgs,update} from './pair.js'
import {validAllow} from '../server/wire.js'
import {uploadRoute} from './upload.js'
import {readFileSync} from 'node:fs'
import {homedir,hostname} from 'node:os'
import {dirname,join} from 'node:path'
import {catalogRows} from './catalog.js'
import {cloud} from './cloud.js'
import {createLan} from './lan.js'
import {createLink} from './link.js'
import {loadIdentity} from './identity.js'
import {createNative,dshVersion} from './native.js'
export const name='dslink'
const versions={dsh:dshVersion(),dslink:JSON.parse(readFileSync(new URL('../package.json',import.meta.url),'utf8')).version}
export const inject=['connection','connection.authentication','webServer','workspaceRegistry','sessionController']
export function apply(ctx){
  const configFile=process.env.DSH_LINK_CONFIG || join(homedir(),'.dsh-link','config.json')
  const dir=dirname(configFile),peers=new Map()
  let link,lan,problem='',lanProblem='',config,busy=false,disposed=false
  function leave(source) {
    const peer=peers.get(source)
    peers.delete(source)
    peer?.dispose().catch(()=>{})
  }
  const read=()=>JSON.parse(readFileSync(configFile,'utf8'))
  function start(next){
    const args=next.address?sshArgs(configFile,next):undefined
    link.useCloud(hooks=>cloud({...next,args},hooks),next)
    config=next
    problem=''
  }
  try{
    const me=loadIdentity(dir)
    link=createLink({me,localPort:()=>ctx.webServer.port,onLeave:leave,
      savePins(pins){config={...config,pins};update(configFile,{pins}).catch(()=>{})}})
    try{
      lan=createLan({dir,me,name:process.env.DSH_LINK_NAME||hostname().replace(/\.(local|lan|home)$/i,''),
        port:Number(process.env.DSH_LINK_LAN_PORT)||undefined,changed:()=>link.changed(),incoming:link.incoming('lan')})
      link.useLan(lan)
    }catch{lanProblem='无法读取局域网设置，请检查 '+join(dir,'lan.json')}
    try{start(read())}
    catch(e){problem=e.code==='ENOENT'?'前往设置 → DSLINK 配置连接':'无法读取连接设置，请检查配置文件'}
  }catch{problem=lanProblem='无法读取或创建设备密钥，请检查 '+dir}
  ctx.effect(()=>{
    const timer=setInterval(()=>{if(config?.share)try{link?.updateAllow(read().allow)}catch{}},5000)
    return ()=>clearInterval(timer)
  },'DSLINK: reload device permissions')
  ctx.effect(()=>()=>{disposed=true;link?.close();for(const id of peers.keys())leave(id)},'DSLINK: connections')
  ctx.effect(()=>ctx.connection.fetch.register(uploadRoute(ctx,()=>link)),'DSLINK: upload to workspace')
  const native=createNative({connector:to=>link?link.connector(to):()=>(_,done)=>{done(Error('offline'))}})
  native.mount(ctx)
  ctx.connection.authentication.register({
    authenticate({headers}) {
      const id=headers instanceof Headers?headers.get('x-dsh-link'):headers['x-dsh-link']
      const source=id && link?.source(id)
      if(!source)return
      if(!peers.has(source))peers.set(source,ctx.connection.createPeer({principal:{kind:'owner'}}))
      return peers.get(source)
    }
  })
  const status=()=>({...link.status(),...versions,problem,lan:lan?lan.status():{error:lanProblem}})
  const actions={
    'lan-serve':({on})=>lan.serve(on===true),
    'lan-find':()=>lan.find(),
    'lan-code':()=>lan.newCode(),
    'lan-join':({to,code})=>lan.join(to,code),
    'lan-remove':({to})=>lan.remove(to),
    'lan-leave':()=>lan.leave(),
    trust:({to,code})=>link.trust(to,code),
    close:({to})=>link.forget(to),
    start:()=>link.share(true),
    stop:()=>link.share(false),
    async allow({allow}){
      if(!validAllow(allow))throw Error('invalid allowlist')
      config=await update(configFile,{allow})
      link.updateAllow(allow)
    }
  }
  ctx.effect(()=>ctx.connection.fetch.register({
    path:'/api/dsh-link',methods:['POST'],requestBody:'buffered',
    async fetch(req){
      if(req.headers.get('x-link-action')!=='1')return new Response(null,{status:403})
      try {
        const body=await req.json(),{op,to,parent,address}=body
        if(req.headers.has('x-dsh-link')){
          if(op!=='catalog')return Response.json({remote:true,...op==='about'&&versions})
          const {items}=await ctx.sessionController.list({},req.signal)
          const registry=ctx.workspaceRegistry
          return Response.json({workspaces:catalogRows(registry.list(),registry.archivedSessionIds,items)})
        }
        const private_={headers:{'cache-control':'no-store'}}
        if(!link)return Response.json({error:problem})
        if(op==='configure'||op==='settings'){
          const result=(issue)=>Response.json({...status(),...publicInfo(configFile,config),issue},private_)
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
        if(op==='catalog')
          try{return Response.json({workspaces:await link.catalog(to)})}
          catch(e){return Response.json({problem:e.code&&/[\u4e00-\u9fff]/.test(e.message)?e.message:'读取失败，请检查插件版本'})}
        if(op==='peer')
          try{return Response.json(await link.about(to))}
          catch(e){return Response.json({problem:e.code&&/[\u4e00-\u9fff]/.test(e.message)?e.message:'暂时无法连接'})}
        if(op==='own'){native.own(to,body.sessions);return Response.json({})}
        if(op==='embed'){
          const local='http://127.0.0.1:'+ctx.webServer.port
          if(parent!==local && parent!=='http://localhost:'+ctx.webServer.port && parent!=='dsh-app://app')return new Response(null,{status:403})
          return Response.json({url:await link.open(to,parent)},private_)
        }
        if(op==='open')return Response.json({url:await link.open(to)},private_)
        let issue
        if(Object.hasOwn(actions,op)&&(lan||!op.startsWith('lan-')))
          try{await actions[op](body)}catch(e){issue=/[\u4e00-\u9fff]/.test(e.message)?e.message:'操作失败，请重试'}
        return Response.json({...status(),issue},private_)
      }catch{return Response.json({error:'连接已变化，请刷新后重试'})}
    }
  }),'DSLINK: owner actions')
}
