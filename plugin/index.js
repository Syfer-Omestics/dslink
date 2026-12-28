import {configure,publicInfo,sshArgs,update,save} from './pair.js'
import {validAllow} from '../server/wire.js'
import {uploadRoute} from './upload.js'
import {readFileSync} from 'node:fs'
import {homedir} from 'node:os'
import {dirname,join} from 'node:path'
import {ask,CHANGES,PAGES,sessionPage,catalogRows,folderOf,sessionChanges} from './catalog.js'
import {BROWSER,browserHost} from './browser.js'
import {HISTORY,compareHistory} from './history.js'
import {cloud} from './cloud.js'
import {createLan} from './lan.js'
import {createLink} from './link.js'
import {loadIdentity,safetyCode} from './identity.js'
import {nameBook,serverName,usualName} from './names.js'
import {createNative,dshVersion} from './native.js'
import {PREVIEW,LIMITS,previewHost,previewSettings,previewViewer,validPort} from './preview.js'
import {validKey} from '../server/relay.js'
import {createAccess} from './ssh-access.js'
import {createSsh,IMPACT,LEAVE,plain} from './ssh-host.js'
export const name='dslink'
const versions={dsh:dshVersion(),dslink:JSON.parse(readFileSync(new URL('../package.json',import.meta.url),'utf8')).version}
export const inject=['connection','connection.authentication','webServer','workspaceRegistry','sessionController']
export function apply(ctx){
  const configFile=process.env.DSH_LINK_CONFIG || join(homedir(),'.dsh-link','config.json')
  const dir=dirname(configFile),peers=new Map()
  let link,lan,ssh,access,names,me,problem='',lanProblem='',config,busy=false,disposed=false
  /* Set in the service that DSLINK itself installed on a host (host/host.mjs). Such an instance is reached over SSH
     only: it looks for nobody, serves no local network and connects to no server. */
  const managed=process.env.DSLINK_MANAGED
  // Development pages of other devices, and of this one for them. See preview.js.
  const displayFile=join(dir,'display.json')
  const display=value=>Object.fromEntries(['activity','usage','context'].map(key=>[key,value?.[key]!==false]))
  let metrics=display()
  try{metrics=display(JSON.parse(readFileSync(displayFile,'utf8')))}catch{}
  async function setMetrics(value){
    const next=display(value)
    await save(displayFile,next)
    metrics=next
  }
  const browsers=browserHost()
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
    me=loadIdentity(dir)
    names=nameBook(join(dir,'names.json'),usualName())
    link=createLink({me,names,localPort:()=>ctx.webServer.port,onLeave:leave,preview:shows.incoming,
      savePins(pins){config={...config,pins};update(configFile,{pins}).catch(()=>{})}})
    const name=names.own()
    ssh=managed?undefined:createSsh({dir,me,name,version:versions.dslink,changed:()=>link.changed()})
    access=createAccess({dir,me,name,versions,managed:!!managed,hidden:!!process.env.DSLINK_HIDDEN,incoming:link.incoming('ssh'),changed:()=>link.changed(),
      async preview(device,port){
        if(device){await actions['preview.allow']({device,port});return actions['preview.settings']({serve:true})}
        await previews.change(()=>({serve:false,rules:[]}))
        shows.check()
      }})
    link.useSsh(ssh,access)
    if(!managed)try{
      lan=createLan({dir,me,name,
        port:Number(process.env.DSH_LINK_LAN_PORT)||undefined,changed:()=>link.changed(),incoming:link.incoming('lan')})
      link.useLan(lan)
    }catch{lanProblem='无法读取局域网设置，请检查 '+join(dir,'lan.json')}
    if(!managed)try{start(read())}
    catch(e){problem=e.code==='ENOENT'?'前往设置 → DSLINK 配置连接':'无法读取连接设置，请检查配置文件'}
  }catch{problem=lanProblem='无法读取或创建设备密钥，请检查 '+dir}
  ctx.effect(()=>{
    const timer=setInterval(()=>{if(config?.share)try{link?.updateAllow(read().allow)}catch{}},5000)
    return ()=>clearInterval(timer)
  },'DSLINK: reload device permissions')
  ctx.effect(()=>()=>{disposed=true;browsers.close();views.stop();shows.close();link?.close();for(const id of peers.keys())leave(id)},'DSLINK: connections')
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
  const status=()=>({...link.status(),...versions,
    // What this computer is called without a choice, and the name to register it under on a server.
    usual:names.usual,register:serverName([names.own(),names.usual],me.id),metrics,problem,lan:managed?undefined:lan?lan.status():{error:lanProblem},ssh:ssh?.status(),access:access?.status(),preview:preview()})
  const actions={
    metrics:({metrics})=>setMetrics(metrics),
    // Who may come into this DSH over SSH.
    'access.enable':({on})=>access.enable(on===true),
    async 'access.allow'({device,name}){
      if(!access.status().asking.some(d=>d.id===device))throw Error('这个申请已失效，请让对方重新连接')
      await access.allow(device,name)
    },
    'access.remove':({device})=>access.remove(device),
    'lan-serve':({on})=>lan.serve(on===true),
    'lan-find':()=>lan.find(),
    'lan-code':()=>lan.newCode(),
    'lan-join':({to,code})=>lan.join(to,code),
    'lan-remove':({to})=>lan.remove(to),
    'lan-leave':()=>lan.leave(),
    trust:({to,code})=>link.trust(to,code),
    close:({to})=>link.forget(to),
    async rename({name}){
      let next
      try{next=await names.rename(name)}catch{throw Error('名称未能保存，请检查 '+dir+' 的写入权限')}
      lan?.rename(next);ssh?.rename(next);access?.rename(next);link.renamed()
    },
    // Sharing lasts over a restart. It begins once that is written down, and ends at once in any case.
    async start(){
      try{await update(configFile,{share:true})}catch{throw Error('共享设置未能保存，没有开启。请检查 '+configFile+' 的写入权限')}
      config={...config,share:true}
      link.share(true)
    },
    async stop(){
      link.share(false)
      config={...config,share:false}
      try{await update(configFile,{share:false})}catch{throw Error('已停止共享，但设置未能保存，重启后会再次开启。请检查 '+configFile+' 的写入权限')}
    },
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
          const visitor=link?.visitor(req.headers.get('x-dsh-link'))
          if(!visitor)return new Response(null,{status:403})
          if(op==='browser')return Response.json(await browsers.run(visitor,body.request))
          if(op==='settings'||op==='metrics'){
            if(op==='metrics')await setMetrics(body.metrics)
            return Response.json({remote:true,metrics})
          }
          if(op==='history')return Response.json(await compareHistory(ctx.sessionController,body.range,req.signal))
          // A device may give up its own way in over SSH, and only its own. The answer still gets through.
          if(op===LEAVE){
            await access.remove(visitor.id,300)
            return Response.json({revoked:!access.trusts(visitor.id)})
          }
          if(op===IMPACT){
            const {items}=await ctx.sessionController.list({},req.signal)
            return Response.json({devices:link.status().active.filter(n=>n!==link.visitorName(visitor)),sessions:catalogRows([{id:'',path:'',sessionIds:new Set(items.filter(s=>s.running).map(s=>s.sessionId))}],[],items)[0].sessions.map(s=>s.title)})
          }
          if(op!=='catalog'&&op!=='sessions')return Response.json({remote:true,...op==='about'&&{...versions,metrics,capabilities:[PREVIEW,CHANGES,HISTORY,PAGES,BROWSER]}})
          const {items}=await ctx.sessionController.list({},req.signal)
          if(op==='sessions')return Response.json(body.page?sessionPage(items,body.known,body.page,ctx.workspaceRegistry):sessionChanges(items,body.known))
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
        if(op==='browser'){
          if(!ownPage(parent)||!validKey(to)||native.homeOf(body.sessionId)!==to)return new Response(null,{status:403})
          return Response.json(await ask(link.connector(to),op,{request:body.request},req.signal),private_)
        }
        if(op==='history')return Response.json(await ask(link.connector(to),op,{range:body.range},req.signal),private_)
        if(op==='catalog')
          try{return Response.json({workspaces:await link.catalog(to)})}
          catch(e){return Response.json({problem:e.code&&/[\u4e00-\u9fff]/.test(e.message)?e.message:'读取失败，请检查插件版本'})}
        if(op==='sessions')
          try{return Response.json(await link.sessions(to,body.known,body.page))}
          catch{return Response.json({problem:'读取失败'})}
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
        if(ssh&&Object.hasOwn(ssh.actions,op)){
          if(!ownPage(parent))return new Response(null,{status:403})
          let result,failed
          try{result=await ssh.actions[op](body)}catch(e){failed=plain(e)}
          return Response.json({...status(),result,failed},private_)
        }
        let issue
        if(Object.hasOwn(actions,op)&&(lan||!op.startsWith('lan-')))
          try{await actions[op](body)}catch(e){issue=/[\u4e00-\u9fff]/.test(e.message)?e.message:'操作失败，请重试'}
        return Response.json({...status(),issue},private_)
      }catch{return Response.json({error:'连接已变化，请刷新后重试'})}
    }
  }),'DSLINK: owner actions')
}
