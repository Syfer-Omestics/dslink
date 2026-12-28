import {configure,publicInfo,sshArgs,update} from './pair.js'
import {validAllow} from '../server/wire.js'
import {uploadRoute} from './upload.js'
import {readFileSync} from 'node:fs'
import {homedir,hostname} from 'node:os'
import {dirname,join} from 'node:path'
import {CHANGES,catalogRows,folderOf,sessionChanges} from './catalog.js'
import {cloud} from './cloud.js'
import {createLan} from './lan.js'
import {createLink} from './link.js'
import {loadIdentity,safetyCode} from './identity.js'
import {createNative,dshVersion} from './native.js'
import {PREVIEW,LIMITS,previewHost,previewSettings,previewViewer,validPort} from './preview.js'
import {validKey} from '../server/relay.js'
export const name='dslink'
const versions={dsh:dshVersion(),dslink:JSON.parse(readFileSync(new URL('../package.json',import.meta.url),'utf8')).version}
export const inject=['connection','connection.authentication','webServer','workspaceRegistry','sessionController']
export function apply(ctx){
  const configFile=process.env.DSH_LINK_CONFIG || join(homedir(),'.dsh-link','config.json')
  const dir=dirname(configFile),peers=new Map()
  let link,lan,problem='',lanProblem='',config,busy=false,disposed=false
  // Development pages of other devices, and of this one for them. See preview.js.
  const previews=previewSettings(join(dir,'preview.json'))
  const shows=previewHost({settings:previews,nameOf:v=>link.visitorName(v),
    ports:async()=>[ctx.webServer.port,...await link.ports(),...views.ports()],
    async hasSession(id){return (await ctx.sessionController.list({},AbortSignal.timeout(10000))).items.some(s=>s.sessionId===id)}})
  const views=previewViewer({hold:to=>link.hold(to),about:to=>link.about(to),homeOf:id=>native.homeOf(id),enabled:()=>previews.read().open})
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
    link=createLink({me,localPort:()=>ctx.webServer.port,onLeave:leave,preview:shows.incoming,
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
  ctx.effect(()=>()=>{disposed=true;views.stop();shows.close();link?.close();for(const id of peers.keys())leave(id)},'DSLINK: connections')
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
  const preview=()=>{
    const {rules,...now}=previews.read(),callers=link.callers(),{requests,visitors}=shows.status(),of=id=>callers.find(d=>d.id===id)
    const coded=x=>({...x,code:safetyCode(x.device)})
    return {...now,callers,visitors:visitors.map(coded),requests:requests.map(coded),mine:views.states(),
      rules:rules.map(r=>({...coded(r),name:of(r.device)?.name||'未知设备 '+r.device.slice(0,8)}))}
  }
  const status=()=>({...link.status(),...versions,problem,lan:lan?lan.status():{error:lanProblem},preview:preview()})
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
    },
    // What the owner of this computer decides about its development pages.
    'preview.settings':async({serve,open})=>{
      await previews.change(()=>({...typeof serve==='boolean'&&{serve},...typeof open==='boolean'&&{open}}))
      shows.check()
    },
    async 'preview.allow'({device,port}){
      if(!link.callers().some(d=>d.id===device))throw Error('请选择已配对或已授权的设备')
      if(!validPort(port))throw Error('端口应为 1024 到 65535 之间的数字')
      if([ctx.webServer.port,...await link.ports()].includes(port))throw Error('这是 DSH 或 DSLINK 自己的端口，不能预览')
      await previews.change(({rules})=>({rules:[...rules.filter(r=>r.device!==device||r.port!==port),{device,port,until:Date.now()+LIMITS.rule}]}))
    },
    async 'preview.disallow'({device,port}){
      if(!validKey(device))throw Error('invalid')
      await previews.change(({rules})=>({rules:rules.filter(r=>r.device!==device||r.port!==port)}))
      shows.check()
    },
    'preview.decide'({id,allow}){if(!shows.decide(id,allow))throw Error('这个申请已失效，没有开放端口。需要时请对方重新申请。')},
    'preview.revoke':({id})=>shows.revoke(typeof id==='string'?id:undefined)
  }
  // What a preview tab of this computer asks for.
  const viewing={
    'preview.open':(body,parent)=>views.open(body,parent),
    'preview.status':body=>views.status(body),
    'preview.entry':body=>views.entry(body),
    'preview.close':body=>{views.close(body);return {}}
  }
  // The addresses this DSH's own page can have. Only those may hold a page of another device.
  const ownPage=parent=>['http://127.0.0.1:'+ctx.webServer.port,'http://localhost:'+ctx.webServer.port,'dsh-app://app'].includes(parent)
  ctx.effect(()=>ctx.connection.fetch.register({
    path:'/api/dsh-link',methods:['POST'],requestBody:'buffered',
    async fetch(req){
      if(req.headers.get('x-link-action')!=='1')return new Response(null,{status:403})
      try {
        const body=await req.json(),{op,to,parent,address}=body
        if(req.headers.has('x-dsh-link')){
          if(op!=='catalog'&&op!=='sessions')return Response.json({remote:true,...op==='about'&&{...versions,capabilities:[PREVIEW,CHANGES]}})
          const {items}=await ctx.sessionController.list({},req.signal)
          if(op==='sessions')return Response.json(sessionChanges(items,body.known))
          const registry=ctx.workspaceRegistry
          return Response.json({workspaces:catalogRows(registry.list(),registry.archivedSessionIds,items,w=>folderOf(registry,w))})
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
        if(op==='sessions')
          try{return Response.json(await link.sessions(to,body.known))}
          catch{return Response.json({problem:'读取失败'})} // the page asks for the whole list instead
        if(op==='peer')
          try{return Response.json(await link.about(to))}
          catch(e){return Response.json({problem:e.code&&/[\u4e00-\u9fff]/.test(e.message)?e.message:'暂时无法连接'})}
        if(op==='own'){native.own(to,body.sessions);return Response.json({})}
        if(op==='embed'){
          if(!ownPage(parent))return new Response(null,{status:403})
          return Response.json({url:await link.open(to,parent)},private_)
        }
        if(op==='open')return Response.json({url:await link.open(to)},private_)
        if(Object.hasOwn(viewing,op)){
          if(!ownPage(parent))return new Response(null,{status:403})
          try{return Response.json(await viewing[op](body,parent),private_)}
          catch(e){return Response.json({problem:e.code==='preview'?e.message:'操作失败，请重试'},private_)}
        }
        let issue
        if(Object.hasOwn(actions,op)&&(lan||!op.startsWith('lan-')))
          try{await actions[op](body)}catch(e){issue=/[\u4e00-\u9fff]/.test(e.message)?e.message:'操作失败，请重试'}
        return Response.json({...status(),issue},private_)
      }catch{return Response.json({error:'连接已变化，请刷新后重试'})}
    }
  }),'DSLINK: owner actions')
}
