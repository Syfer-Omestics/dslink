/* DSLINK's native data layer. DSH's own page shows the sessions of other devices as if they were local.
   Every call and stream of the page passes connection.rpc, so it is wrapped once, here: whatever names a
   session or workspace of another device goes to that device, everything else stays local, and the few
   streams that describe all sessions at once are merged.
   This speaks DSH's internal protocol, so only devices whose DSH is known to speak the same one are
   handled this way. All others keep the separate window. */
window.__ModuleLoader__.load({id:'dsh-dslink',factory:require=>{
  const parentOrigin=location.protocol==='dsh-app:'?'dsh-app://app':location.origin
  async function api(op='status',fields,signal){
    const r=await fetch('api/dsh-link',{signal,method:'POST',headers:{'content-type':'application/json','x-link-action':'1'},body:JSON.stringify({op,...fields,parent:parentOrigin})})
    if(!r.ok)throw Error('HTTP '+r.status)
    return r.json()
  }
  // One reading of DSLINK's status for everything on this page.
  const status=(()=>{
    let last={},timer,serial=0
    const readers=new Set()
    function set(s){last=s;serial++;for(const f of [...readers])f()}
    async function read(){
      clearTimeout(timer)
      const n=serial
      let s
      try{s=await api()}catch{s={error:'未连接本机插件'}}
      if(n===serial&&readers.size)set(s) // unless an action has already brought something newer
      if(readers.size)timer=setTimeout(read,document.hidden?10000:2500)
    }
    return {get:()=>last,set,subscribe(f){readers.add(f);if(readers.size===1)read();return ()=>{readers.delete(f);if(!readers.size)clearTimeout(timer)}}}
  })()
  // DSH recognises stream failures by this mark: "carrier" is retried, "remote" is an answer.
  const failure=(kind,message,extra)=>Object.assign(Error(message),{dshRemoteStreamFailure:{kind,...extra}})
  const lost=()=>failure('carrier','DSLINK: connection lost')
  const sleep=(ms,signal)=>new Promise(ok=>{const t=setTimeout(ok,ms);signal?.addEventListener('abort',()=>{clearTimeout(t);ok()},{once:true})})
  // Lets the page draw. Unlike a timer it is not slowed down in a background tab.
  const breathe=()=>new Promise(ok=>{const c=new MessageChannel();c.port1.onmessage=()=>{c.port1.close();ok()};c.port2.postMessage(0)})
  const abortable=(promise,signal)=>new Promise((ok,no)=>{promise.then(ok,no);signal.addEventListener('abort',()=>no(signal.reason),{once:true})})
  function queue(){
    const items=[]
    let wake,error,ended=false
    return {
      push(v){items.push(v);wake?.()},fail(e){error??=e;wake?.()},end(){ended=true;wake?.()},
      waiting:()=>items.length,
      async next(){
        for(;;){
          if(items.length)return {value:items.shift()}
          if(error)throw error
          if(ended)return {done:true}
          await new Promise(ok=>{wake=ok})
        }
      }
    }
  }
  const sessionIds=/session-[0-9a-z-]{20,80}/g

  /* One WebSocket, many streams, in DSH's own framing. With `pause` it never gives up: streams wait for the
     next connection, and pause(n) decides when attempt n may start. */
  function mux(dial,{pause,seen,live}={}){
    const streams=new Map()
    let socket,opening,count=0,closed=false
    function drop(s){
      if(socket===s){socket=undefined;live?.(false)}
      for(const [id,x] of streams)if(x.s===s){streams.delete(id);x.q.fail(lost())}
    }
    const attempt=()=>new Promise((ok,no)=>{
      const s=dial()
      s.addEventListener('open',()=>{
        if(closed)return s.close()
        socket=s;live?.(true);ok(s)
      },{once:true})
      s.addEventListener('close',()=>{drop(s);no(lost())},{once:true})
      s.addEventListener('message',e=>{
        const m=JSON.parse(e.data),q=streams.get(m.streamId)?.q
        if(!q)return
        seen?.(e.data)
        if(m.type==='item')return q.push(m.value)
        streams.delete(m.streamId)
        if(m.type==='end')q.end()
        else q.fail(failure('remote',m.error.message,{code:m.error.code,details:m.error.details}))
      })
    })
    async function persist(){
      for(let n=0;!closed;n++){
        await pause(n)
        if(!closed)try{return await attempt()}catch{}
      }
      throw lost()
    }
    function connect(){
      if(socket)return Promise.resolve(socket)
      if(closed)return Promise.reject(lost())
      if(!opening){
        opening=(pause?persist():attempt()).finally(()=>{opening=undefined})
        opening.catch(()=>{})
      }
      return opening
    }
    async function* open(endpoint,payload,signal,uplink){
      signal.throwIfAborted()
      const q=queue(),id='dslink-'+(++count),stop=()=>q.fail(signal.reason),up=uplink?.[Symbol.asyncIterator]()
      signal.addEventListener('abort',stop,{once:true})
      let s
      try{
        s=await abortable(connect(),signal)
        if(s!==socket)throw lost()
        streams.set(id,{q,s})
        const send=m=>{if(streams.has(id)&&s.readyState===1)s.send(JSON.stringify({streamId:id,...m}))}
        send({type:'open',endpoint,payload})
        if(up)(async()=>{
          try{
            for(let r;!(r=await up.next()).done;){if(!streams.has(id))return;send({type:'item',value:r.value})}
            send({type:'end'})
          }catch(e){q.fail(e)}
        })()
        for(;;){const r=await q.next();if(r.done)return;yield r.value}
      }finally{
        signal.removeEventListener('abort',stop)
        if(streams.delete(id)&&s?.readyState===1)s.send(JSON.stringify({type:'cancel',streamId:id}))
        // The next connection gets its own input, so the old one must not take a keystroke from it.
        uplink?.close?.()
        Promise.resolve(up?.return?.()).catch(()=>{})
      }
    }
    return {open,
      reset(){const s=socket;if(s){drop(s);s.close()}},
      close(){closed=true;const s=socket;if(s){drop(s);s.close()}}}
  }

  // DSH versions that were compared and tested to speak the same protocol. A version is only equal to itself
  // until it is added here.
  const ALIKE=[['0.3.0-rc.4','0.3.0-rc.5'],['0.4.0-rc.1','0.4.0-rc.2']]
  const alike=(a,b)=>!!a&&(a===b||ALIKE.some(x=>x.includes(a)&&x.includes(b)))

  const blank=()=>({items:[],archived:[],pinned:[]})
  const MERGED=['$events','session/control','workspace/follow','sessionStatus/follow']
  // What another device may announce to this page, and which of its questions reach the user. DSH also has
  // events that run code or change settings in the page. Those stay on their own device.
  const announced=/^(?:api-session\/(?:activity|added|error|removed|status)|agent-preset\/selected|goal\/activation-changed)$/
  const asks=new Set(['approval/request','user-questions/request'])
  // These name no session. They are answered by the device whose session is on screen.
  const catalogs=new Set(['models/catalog','permissionPresets/catalog','agentPresets/list'])
  // What the user does in this app and who is signed in stays on this computer, whichever session it is about.
  const personal=/^(?:productAnalytics|account)\//
  // Text the user wrote is never looked at when deciding where a request goes.
  const prose=new Set(['content','text','line','title','query','data'])

  /* connection   DSH's connection service
     rpcFor(id)   DSH's request client for another device
     api(op,..)   DSLINK on this computer
     status       the latest DSLINK status: {get(),subscribe(fn)}
     screen()     the session of the main view
     page()       whether another page, such as the plugins, is in its place. Those describe this computer
     settings()   whether DSH's settings are open
     editing()    the workspace whose name and folders are being edited in DSH's dialog
     restart()    makes DSH open its own streams again
     store        remembers which device was on screen and how devices are mixed in the sidebar
     loaded(id)   the part of a conversation that DSH has on this page: {entries,hasMore} */
  function createNative({connection,rpcFor,api,status,screen,loaded=()=>undefined,settings=()=>false,editing=()=>undefined,store=new Map(),restart=()=>{},page=()=>false,onBlocked=()=>{},wait=4000,patience=800,away=3000,leave=30000,again=60000,coldAfter=300000}){
    const before=connection.rpc.dslink,home=before?.home||connection.rpc
    const known=new Map(),owner=new Map(),asked=new Map(),watchers=new Set(),trace=[]
    const listeners=Object.fromEntries(MERGED.map(x=>[x,new Set()]))
    const tell=(endpoint,frame)=>{for(const q of listeners[endpoint])q.push(frame)}
    const emit=(event,...args)=>tell('$events',{type:'emit',event,args})
    const note=(...x)=>{trace.push(x);if(trace.length>500)trace.shift()}
    let snapshot=[],closed=false,begun=false,apart=false,shown,kept
    const reached=new Set()
    const prefetchEnabled=()=>store.get('dslink-prefetch')!=='off'
    const mine=blank(),devices=()=>[...known.values()].map(k=>k.d).filter(Boolean)

    // ---- which device owns a session or workspace. This computer's own ids always win, and nobody can take
    // over an id another device already has. An id that was only seen in passing gives way to a real claim.
    const fresh=new Map()
    let sending
    function claim(d,id,sure=true){
      const o=owner.get(id)
      if(o&&(o.d===d||o.sure&&(d||!sure)||!sure)){if(o.d===d)o.sure||=sure;return o.d===d}
      owner.set(id,{d,sure})
      if(d&&id.startsWith('session-')){
        if(!fresh.has(d.id))fresh.set(d.id,new Set())
        fresh.get(d.id).add(id)
        sending??=Promise.resolve().then(introduce)
      }
      return true
    }
    // Attachments and exports only name a session, so this computer has to know where each one lives.
    async function introduce(){
      sending=undefined
      const list=[...fresh]
      fresh.clear()
      await Promise.all(list.map(([to,ids])=>api('own',{to,sessions:[...ids]}).catch(()=>{})))
    }
    const seen=d=>text=>{for(const [id] of text.matchAll(sessionIds))if(!owner.has(id))claim(d,id,false)}
    const of=id=>owner.get(id)?.d
    const viewed=()=>of(screen()),current=()=>page()?undefined:viewed()
    function locate(v,depth=0){
      if(typeof v==='string')return of(v)
      if(v&&typeof v==='object'&&depth<6)for(const [k,x] of Object.entries(v))if(!prose.has(k)){const d=locate(x,depth+1);if(d)return d}
    }

    // ---- order of the workspaces. Every device keeps the order of its own. Only how the devices are mixed
    // is remembered here, as a list of device ids, '' being this computer.
    const slots=()=>{try{const s=JSON.parse(store.get('dslink-order')||'[]');return Array.isArray(s)?s:[]}catch{return []}}
    const keyOf=w=>of(w.workspaceId)?.id||''
    function arranged(){
      const left=new Map([['',[...mine.items]],...devices().map(d=>[d.id,d.items.map(d.view)])]),out=[]
      for(const key of slots()){const w=left.get(key)?.shift();if(w)out.push(w)}
      for(const [key,rest] of left)for(const w of rest){
        const i=out.findLastIndex(x=>keyOf(x)===key)
        out.splice(i<0?out.length:i+1,0,w)
      }
      return out
    }
    const all=()=>[mine,...devices()]
    // Since 0.4 the folders of a workspace are a record of their own, called its environment. An older page is not told.
    const base=()=>({items:arranged(),archivedSessionIds:all().flatMap(d=>d.archived),pinnedSessionIds:all().flatMap(d=>d.pinned),
      ...mine.environments&&{environments:all().flatMap(d=>d.environments||[])}})
    // Sets and orders are always sent whole, so they have to cover every device.
    const whole=type=>type==='order'?{type,workspaceIds:arranged().map(w=>w.workspaceId)}
      :type==='archived'?{type,archivedSessionIds:base().archivedSessionIds}:{type,pinnedSessionIds:base().pinnedSessionIds}
    const redraw=()=>tell('workspace/follow',{type:'replace',value:base()})
    const sorted=(items,ids)=>ids.map(id=>items.find(w=>w.workspaceId===id)).filter(Boolean)
    function keep(o,environment){
      o.environments=[...(o.environments||[]).filter(e=>e.environmentId!==environment.environmentId),environment]
      return {type:'environment',environment}
    }
    // Takes one frame of a device's workspaces into account. Returns what the page should hear.
    function follow(o,f,d){
      const mineOnly=ids=>d?ids.filter(id=>claim(d,id)):(ids.forEach(id=>claim(undefined,id)),ids)
      if(f.type==='baseline'||f.type==='replace'){
        const v=f.value
        for(const w of v.items)mineOnly([w.workspaceId,...w.sessionIds])
        o.items=d?v.items.filter(w=>of(w.workspaceId)===d):v.items
        o.archived=mineOnly(v.archivedSessionIds);o.pinned=mineOnly(v.pinnedSessionIds)
        o.environments=v.environments?.filter(e=>mineOnly([e.environmentId]).length)
        return [{type:d?'replace':f.type,value:base()}]
      }
      if(f.type==='upsert'){
        const w=f.workspace,i=o.items.findIndex(x=>x.workspaceId===w.workspaceId)
        mineOnly(w.sessionIds)
        if(!mineOnly([w.workspaceId]).length)return []
        o.items=i<0?[...o.items,w]:o.items.with(i,w)
        return [{type:'upsert',workspace:d?d.view(w):w},...(i<0?[whole('order')]:[])]
      }
      if(f.type==='remove'){
        if(d&&of(f.workspaceId)!==d)return []
        o.items=o.items.filter(x=>x.workspaceId!==f.workspaceId)
        return [f]
      }
      if(f.type==='environment')return mineOnly([f.environment.environmentId]).length?[keep(o,f.environment)]:[]
      if(f.type==='environmentRemoved'){
        if(d&&of(f.environmentId)!==d)return []
        o.environments=o.environments?.filter(e=>e.environmentId!==f.environmentId)
        return [f]
      }
      if(f.type==='order')o.items=sorted(o.items,f.workspaceIds)
      else if(f.type==='archived')o.archived=mineOnly(f.archivedSessionIds)
      else if(f.type==='pinned')o.pinned=mineOnly(f.pinnedSessionIds)
      else return d?[]:[f]
      return [whole(f.type)]
    }

    // ---- other devices
    function device(k){
      const life=new AbortController(),d={...blank(),id:k.id,name:k.name,sessions:new Map(),stamps:new Map(),projections:new Map(),reads:new Map(),offline:false,rpc:rpcFor(k.id)}
      d.capabilities=k
      let timer,first=true,downAt,cold=false,epoch=0
      d.expired=new Set()
      const parts={}
      d.ready=Promise.all(['list','workspaces'].map(x=>new Promise(ok=>{parts[x]=ok})))
      d.suffix=()=>' · '+d.name
      d.view=w=>({...w,title:(w.title==='default-workspace'?'默认工作区':w.title)+d.suffix()+(d.offline?'（离线）':'')})
      function turn(offline){if(d.offline===offline)return;d.offline=offline;redraw();publish()}
      d.link=mux(()=>connection.openWebSocket('/api/dsh-link.mux?to='+d.id),{
        seen:seen(d),
        live(on){
          clearTimeout(timer)
          note(on?'up':'down',d.name)
          if(life.signal.aborted)return
          if(!on){
            downAt=Date.now()
            timer=setTimeout(turn,away,true)
            return
          }
          if(k.pages&&downAt!==undefined&&Date.now()-downAt>=coldAfter){
            // Keep the offline view until the replacement page is available.
            cold=true;epoch++
            waiting.clear();tails.clear();bytes=0
            d.expired=new Set([...d.sessions.keys()].filter(id=>loaded(id)?.entries?.length))
          }
          downAt=undefined
          turn(false)
        },
        // While it is away there is nothing to try. After a gap it may have come back as another version.
        async pause(n){
          if(n)await sleep(Math.min(n*500,5000),life.signal)
          while(!life.signal.aborted&&!present(d.id))await new Promise(ok=>{const stop=status.subscribe(()=>{stop();ok()});life.signal.addEventListener('abort',ok,{once:true})})
          if(!first&&!life.signal.aborted){
            const p=await api('peer',{to:d.id}).catch(()=>({}))
            if(p.dsh)capabilities(k,p)
            if(p.dsh&&(!alike(p.dsh,status.get().dsh)||able(p)!==k.preview))settle(k,p)
          }
          first=false
        }
      })
      async function watch(endpoint,take,down){
        for(let n=0;!life.signal.aborted;n++){
          const since=Date.now()
          try{for await(const f of d.link.open(endpoint,{args:{}},life.signal))take(f)}
          catch(e){if(!life.signal.aborted)note('watch',d.name,endpoint,String(e.message))}
          down?.()
          if(Date.now()-since>10000)n=0
          await sleep(Math.min(500*2**n,15000),life.signal)
        }
      }
      // Announcements are passed on as they are. A whole list only tells what is new in it.
      function put(s,announce){
        if(!claim(d,s.sessionId))return
        const old=d.sessions.get(s.sessionId)
        d.sessions.set(s.sessionId,s);d.stamps.delete(s.sessionId)
        if(announce||JSON.stringify(old)!==JSON.stringify(s))emit('api-session/added',s)
      }
      // Passive page reads never activate an agent. Keep a bounded set of tail
      // windows for the next click. A follow still verifies them at its own cut.
      const tails=new Map(),waiting=new Set(),pending=new Map()
      let bytes=0
      function discard(id){
        waiting.delete(id)
        const cached=tails.get(id)
        if(cached){bytes-=cached.size;tails.delete(id)}
      }
      function prefetch(){
        while(!life.signal.aborted&&pending.size<2&&waiting.size){
          const id=waiting.values().next().value
          waiting.delete(id)
          if(!prefetchEnabled()||d.offline||!d.sessions.has(id)||loaded(id)?.entries?.length||pending.has(id))continue
          const summary=d.sessions.get(id)
          const address={kind:'session',sessionId:id}
          const request={address,maxMessages:500,turnWindow:{minMessages:50,minTurns:2}}
          const issued=epoch
          const task=d.rpc.call('/api','session/events',{args:{request}},life.signal).then(r=>{
            if(issued!==epoch||life.signal.aborted||!r.ok||!r.value?.records?.length||d.sessions.get(id)!==summary||!prefetchEnabled())return
            const size=JSON.stringify(r.value.records).length*2
            if(size>16*1024*1024)return
            discard(id)
            tails.set(id,{entries:r.value.records,hasMore:r.value.hasMore,size})
            bytes+=size
            while(bytes>32*1024*1024||tails.size>50)discard(tails.keys().next().value)
          }).catch(()=>{}).finally(()=>{pending.delete(id);prefetch()})
          pending.set(id,task)
        }
      }
      d.tail=id=>tails.get(id)
      d.configure=()=>{
        waiting.clear();tails.clear();bytes=0
        if(prefetchEnabled()&&k.pages&&k.history)for(const s of d.sessions.values())if(!s.blank&&!s.parentSessionId)waiting.add(s.sessionId)
        prefetch()
      }
      function gone(id){
        discard(id);d.stamps.delete(id);d.projections.delete(id);d.reads.delete(id)
        if(d.sessions.delete(id))emit('api-session/removed',id)
      }
      async function changes(next,workspace,focus){
        if(!k.changes&&!k.pages)return
        const known=cold?{}:Object.fromEntries([...d.sessions.keys()].map(id=>[id,d.stamps.get(id)||'']))
        const page=k.pages?{size:20,next,workspace,focus:focus||store.get('dslink-last-'+d.id)}:undefined
        const c=await api('sessions',{to:d.id,known,page},life.signal).catch(()=>{})
        if(Array.isArray(c?.items)&&Array.isArray(c.gone))return c
      }
      async function everything(){
        const r=await d.rpc.call('/api','session/list',{args:{_request:{}}},life.signal)
        if(!r.ok)return
        const now=new Set(r.value.items.map(s=>s.sessionId))
        return {items:r.value.items,gone:[...d.sessions.keys()].filter(id=>!now.has(id))}
      }
      let retry,serial=Promise.resolve()
      d.refresh=(next=false,workspace,focus)=>{
        if(next&&(d.paging||!d.more))return serial
        if(next){d.paging=true;publish()}
        const run=async()=>{
          if(life.signal.aborted)return
          const before=new Map(d.sessions),issued=epoch
          const c=await (cold?changes(false,undefined,viewed()===d?screen():undefined):changes(next,workspace,focus))||(!k.pages&&await everything())
          if(life.signal.aborted||issued!==epoch)return
          if(!c)throw lost()
          if(cold){
            cold=false
            const ids=new Set(c.items.map(s=>s.sessionId))
            c.gone=[...before.keys()].filter(id=>!ids.has(id))
          }
          clearTimeout(retry)
          for(const id of c.gone)if(before.get(id)===d.sessions.get(id))gone(id)
          for(const s of c.items){
            const id=s.sessionId
            if(d.sessions.get(id)!==before.get(id))continue
            put(s)
            if(d.sessions.get(id)!==s)continue
            if(c.stamps?.[id])d.stamps.set(id,c.stamps[id])
            if(before.has(id))discard(id)
            if(k.pages&&k.history&&!s.blank&&!s.parentSessionId&&!tails.has(id))waiting.add(id)
          }
          d.more=!!c.more
          d.listError=false
          parts.list()
          prefetch()
        }
        serial=serial.then(run).catch(()=>{
          if(life.signal.aborted)return
          d.listError=true
          if(!next){clearTimeout(retry);retry=setTimeout(()=>d.refresh(),4000)}
        }).finally(()=>{if(next)d.paging=false;if(!life.signal.aborted)publish()})
        return serial
      }
      life.signal.addEventListener('abort',()=>{clearTimeout(retry);waiting.clear();tails.clear()},{once:true})
      function withdraw(){for(const [id,x] of asked)if(x.d===d){asked.delete(id);tell('$events',{type:'cancel',eventId:id})}}
      watch('$events',f=>{
        if(f.type==='ready'){d.client=f.clientId;d.refresh().catch(()=>{});return}
        // The page trusts these frames to be well formed and gives up its whole connection over one that is not.
        if(f.type==='waterfall'){
          if(!asks.has(f.event)||typeof f.eventId!=='string'||asked.has(f.eventId)||typeof f.agentId!=='string'||!f.request||typeof f.request!=='object'||'agent' in f.request||'signal' in f.request||!claim(d,f.agentId,false))return
          const frame={type:'waterfall',event:f.event,eventId:f.eventId,agentId:f.agentId,request:f.request}
          asked.set(f.eventId,{d,frame})
          tell('$events',frame)
        }else if(f.type==='cancel'){
          if(asked.get(f.eventId)?.d===d){asked.delete(f.eventId);tell('$events',{type:'cancel',eventId:f.eventId})}
        }else if(f.type==='emit'&&announced.test(f.event)&&Array.isArray(f.args)){
          const [a,b]=f.args
          if(f.event==='api-session/added')return put(a,true)
          if(locate(f.args)!==d)return
          if(f.event==='api-session/removed')return gone(a)
          const s=d.sessions.get(a)
          if(!s&&k.pages&&f.event==='api-session/status'&&b)d.refresh(false,undefined,a)
          if(s&&f.event==='api-session/status')d.sessions.set(a,{...s,running:b})
          if(s&&f.event==='api-session/activity')d.sessions.set(a,{...s,updatedAt:b})
          if(d.sessions.get(a)!==s){d.stamps.delete(a);discard(a)}
          emit(f.event,...f.args)
        }
      },withdraw)
      watch('workspace/follow',f=>{
        for(const out of follow(d,f,d))tell('workspace/follow',out)
        parts.workspaces()
      })
      watch('session/control',f=>{
        if(f.type==='projection'){
          if(!claim(d,f.sessionId))return
          const p=d.projections.get(f.sessionId)
          d.projections.set(f.sessionId,{asOfSeq:f.seq,values:{...p?.values,...Object.fromEntries(f.changes.map(c=>[c.key,c.val]))}})
          return tell('session/control',f)
        }
        if(f.type!=='baseline')return
        const next=new Map(Object.entries(f.value.projections).filter(([id])=>claim(d,id)))
        for(const [sessionId,p] of next)
          if(JSON.stringify(p)!==JSON.stringify(d.projections.get(sessionId)))
            tell('session/control',{type:'projection',sessionId,seq:p.asOfSeq,changes:Object.entries(p.values).map(([key,val])=>({key,val}))})
        d.projections=next
      })
      watch('sessionStatus/follow',f=>{
        for(const s of f.type==='baseline'?f.items:f.state?[f.state]:[])if(claim(d,s.sessionId)){d.reads.set(s.sessionId,s);tell('sessionStatus/follow',{type:'changed',state:s})}
      })
      d.introduce=()=>{
        const ids=[...owner].filter(([id,o])=>o.d===d&&id.startsWith('session-')).map(([id])=>id)
        if(ids.length)api('own',{to:d.id,sessions:ids}).catch(()=>{})
      }
      d.closed=()=>life.signal.aborted
      d.close=()=>{
        life.abort(Error('DSLINK: device left'))
        clearTimeout(timer);d.link.close();withdraw()
        for(const id of d.sessions.keys())emit('api-session/removed',id)
        for(const [id,o] of owner)if(o.d===d)owner.delete(id)
        parts.list();parts.workspaces()
      }
      return d
    }
    // Whether it can show its development pages here, and whether it can say what changed in its list.
    const able=p=>!!p.capabilities?.includes('preview.http.v1'),lists=p=>!!p.capabilities?.includes('sessions.changes.v1')
    function capabilities(k,p){
      k.browser=!!p.capabilities?.includes('browser.tab.v1')
      k.metrics=p.metrics
      k.changes=lists(p)
      k.pages=!!p.capabilities?.includes('sessions.pages.v1')
      k.history=!!p.capabilities?.includes('history.ranges.v1')
    }
    const present=id=>!!status.get().hosts?.some(h=>h.id===id)
    function publish(){
      snapshot=[...known.values()].map(k=>({id:k.id,name:k.name,via:k.via,mode:k.mode,note:k.note,preview:k.preview===true,browser:k.browser,settings:!!k.metrics,more:k.d?.more,paging:k.d?.paging,listError:k.d?.listError,offline:k.mode==='native'?k.d.offline:!present(k.id)}))
      for(const f of watchers)f()
    }
    function remove(k){
      known.delete(k.id);clearTimeout(k.timer)
      const d=k.d
      k.d=undefined
      if(d){d.close();redraw()}
    }
    // The same protocol on both sides: part of this page. Anything else: a window of its own.
    function settle(k,p){
      if(known.get(k.id)!==k)return
      const own=status.get().dsh
      if(!p.problem){k.preview=able(p);capabilities(k,p)}
      if(p.problem){k.note=p.problem;k.timer=setTimeout(probe,5000,k)}
      else if(alike(p.dsh,own)&&!apart){
        k.note=undefined
        if(k.mode!=='native'){k.mode='native';k.d=device(k);note('native',k.name)}
      }else{
        k.mode='window'
        k.note=apart?'刷新页面后并入上方的工作区':!own?'无法识别本机的 DSH 版本，在单独的窗口中打开':!p.dsh?'对方的 DSLINK 版本较旧，在单独的窗口中打开':'对方的 DSH 是 '+p.dsh+'，本机是 '+own+'，在单独的窗口中打开'
        const d=k.d
        k.d=undefined
        if(d){d.close();redraw()}
        k.timer=setTimeout(probe,again,k)
      }
      publish()
    }
    async function probe(k){
      if(known.get(k.id)!==k)return
      const p=await api('peer',{to:k.id}).catch(()=>({problem:'暂时无法连接'}))
      // Until its first connection a device can be listed under its name instead of its key.
      if(!p.problem&&p.id!==k.id){remove(k);return publish()}
      settle(k,p)
    }
    let looked,remembered=store.get('dslink-screen')
    const first=new Promise(ok=>{looked=ok})
    // DSH reopens the last session as soon as it has a list. If that session lives elsewhere, its device
    // gets a moment to answer first. Otherwise nothing waits.
    const settled=remembered?Promise.race([sleep(wait),first.then(async()=>{
      for(let i=0;i<wait/50&&present(remembered)&&known.get(remembered)?.mode==='checking';i++)await sleep(50)
      await known.get(remembered)?.d?.ready
    })]):Promise.resolve()
    // When it starts, DSH goes to the workspace that was used last. That has to be one of this computer: a task
    // typed there would otherwise run somewhere else. So other devices join after that choice, unless the user
    // was looking at one of their sessions.
    let started=!!remembered||!!connection.generation.getSnapshot()
    const answered=new Set(),begin=()=>{if(!started){started=true;look()}},starting=setTimeout(begin,wait)
    const answer=what=>{answered.add(what);if(answered.size===2)setTimeout(begin,50)}
    function look(){
      const s=status.get()
      if(s.remote||s.hosts)looked()
      if(!started||closed||!s.hosts||s.remote)return
      let moved=false
      for(const h of s.hosts){
        let k=known.get(h.id)
        if(!k){k={id:h.id,mode:'checking'};known.set(h.id,k);moved=true;probe(k)}
        k.since=undefined
        if(k.name!==h.name||k.via!==h.via){
          k.name=h.name;k.via=h.via;moved=true
          if(k.d&&k.d.name!==h.name){k.d.name=h.name;redraw()}
        }
      }
      for(const k of [...known.values()])if(!present(k.id)){
        k.since??=Date.now()
        const removed=k.via==='lan'&&s.lan?.members&&!s.lan.members.some(m=>m.id===k.id)||s.ssh?.paused.some(p=>p.id===k.id)
        // A session on screen stays readable while its device is away.
        if(k.mode!=='native'||removed||Date.now()-k.since>leave&&viewed()!==k.d){remove(k);moved=true}
      }
      if(moved)publish()
    }

    // ---- streams of the page
    const here=mux(()=>connection.openWebSocket('/api/remote.mux'),{seen:seen(undefined)})
    const combine={
      '$events'(f){
        if(f.type==='emit'&&f.event==='api-session/added')claim(undefined,f.args[0].sessionId)
        return [f]
      },
      'workspace/follow':f=>follow(mine,f),
      'session/control'(f){
        if(f.type!=='baseline')return [f]
        Object.keys(f.value.projections).forEach(id=>claim(undefined,id))
        return [{...f,value:{...f.value,projections:Object.assign({},...devices().map(d=>Object.fromEntries(d.projections)),f.value.projections)}}]
      },
      'sessionStatus/follow'(f){
        if(f.type!=='baseline')return [f]
        f.items.forEach(s=>claim(undefined,s.sessionId))
        return [{...f,items:[...f.items,...devices().flatMap(d=>[...d.reads.values()])]}]
      }
    }
    async function* merged(endpoint,payload,signal){
      if(endpoint==='$events'){
        // DSH starts a new round here after losing its host, and does not reuse the old connection.
        if(begun){here.reset();for(const d of devices())d.introduce()}
        begun=true
      }
      const q=queue(),stop=new AbortController()
      ;(async()=>{
        try{
          let opened=false
          for await(const f of here.open(endpoint,payload,AbortSignal.any([signal,stop.signal]))){
            if(!opened&&endpoint==='workspace/follow')await settled
            for(const x of combine[endpoint](f))q.push(x)
            if(opened)continue
            opened=true
            listeners[endpoint].add(q)
            if(endpoint==='workspace/follow')answer('workspaces')
            if(endpoint==='$events')for(const {frame} of asked.values())q.push(frame)
          }
          q.end()
        }catch(e){q.fail(e)}
      })()
      // A device that has just answered brings many frames at once. React gives up after 50 updates without a
      // pause, and frames from the network always have one between them, so they are handed on in small groups.
      let run=0
      try{
        for(;;){
          run=q.waiting()?run+1:0
          if(run&&run%10===0)await breathe()
          const r=await q.next()
          if(r.done)return
          yield r.value
        }
      }finally{listeners[endpoint].delete(q);stop.abort(Error('DSLINK: stream closed'))}
    }
    /* The search of DSH 0.4 and later. Every device searches its own sessions and reports them in batches, best first.
       The scores of different devices cannot be compared, so they take turns. A device that is slow to begin has its
       results added behind, and one that does not finish is left out. */
    async function* searching(endpoint,payload,signal){
      const far=devices().filter(d=>!d.offline),request=payload.args.request
      if(!far.length)return yield* here.open(endpoint,payload,signal)
      const stop=new AbortController(),both=AbortSignal.any([signal,stop.signal]),news=queue()
      const lanes=[undefined,...far].map(d=>({d,items:[]}))
      let early=true,late=false
      const timers=[setTimeout(()=>{early=false;news.push()},patience),setTimeout(()=>{late=true;news.push()},wait)]
      async function run(lane){
        const {d}=lane,seen=request.seen?.filter(id=>of(id)===d)
        try{
          for await(const f of (d?.link||here).open(endpoint,{args:{...payload.args,request:{...request,...seen&&{seen}}}},both)){
            if(f.type==='done'){lane.done=f;break}
            lane.items.push(...d?await listed(d,f.items):f.items)
            lane.begun=true
            news.push()
          }
        }catch(e){lane.error=e}
        lane.over=true
        news.push()
      }
      try{
        lanes.forEach(run)
        for(;;){
          if(!early||lanes.every(l=>l.begun||l.over)){
            const items=[],rounds=Math.max(...lanes.map(l=>l.items.length))
            for(let i=0;i<rounds;i++)for(const l of lanes)if(l.items[i])items.push(l.items[i])
            for(const l of lanes)l.items=[]
            if(items.length)yield {type:'matches',items}
            if(lanes[0].over&&(late||lanes.every(l=>l.over)))break
          }
          await news.next()
        }
        signal.throwIfAborted()
        const done=lanes.map(l=>l.done).filter(Boolean),able=done.filter(f=>f.available)
        if(!done.length)throw lanes[0].error
        if(!able.length)return yield done[0]
        const behind=able.find(f=>!f.complete)
        yield {type:'done',hasMore:able.some(f=>f.hasMore),available:true,complete:!behind,...behind?.progress&&{progress:behind.progress}}
      }finally{timers.forEach(clearTimeout);stop.abort(Error('DSLINK: search ended'))}
    }
    // DSH shows a result only when it has the session in its list, and of another device it may not have all of them yet.
    async function listed(d,items){
      const missing=items.map(x=>x.sessionId).filter(id=>!d.sessions.has(id)&&(of(id)===d||!owner.get(id)?.sure))
      if(d.capabilities.pages&&missing.length){
        let loading
        for(let i=0;i<missing.length;i+=20)loading=d.refresh(false,undefined,missing.slice(i,i+20))
        await Promise.race([loading,sleep(wait)])
      }
      return items.filter(x=>of(x.sessionId)===d)
    }
    function open(channel,endpoint,payload,signal,uplink){
      reached.add(endpoint)
      if(endpoint==='session/searchStream'){note('merged',endpoint);return searching(endpoint,payload,signal)}
      if(Object.hasOwn(listeners,endpoint)){note('merged',endpoint);return merged(endpoint,payload,signal)}
      const d=personal.test(endpoint)?undefined:locate(payload?.args)
      note(d?.name||'local',endpoint,'stream')
      if(d&&endpoint==='session/follow'&&payload.args.request)return conversation(d,endpoint,payload,signal)
      return (d?.link||here).open(endpoint,payload,signal,uplink)
    }

    /* ---- a conversation after a lost connection. DSH asks for its last page again and puts that in the place of
       everything it had, so whoever was reading further up loses the place. Here the device is asked for its last
       message only, then for what is missing before it. DSH gets back what it had, with the new part at the end. */
    const spoken=new Set(['user/message','assistant/message']),MOST=500 // messages, the most DSH hands out at once
    const seqOf=x=>x.event.seq
    const equal=(a,b)=>a===b||!!a&&!!b&&typeof a==='object'&&typeof b==='object'&&Array.isArray(a)===Array.isArray(b)&&
      Object.keys(a).length===Object.keys(b).length&&Object.keys(a).every(x=>Object.hasOwn(b,x)&&equal(a[x],b[x]))
    // Words of a reply that is still being written are not part of the record. What follows a gap is fetched again.
    function held(address){
      const w=loaded(address?.childSessionId||address?.sessionId),records=[]
      for(const x of w?.entries||[]){
        if(x.type!=='event')continue
        if(records.length&&seqOf(x)!==seqOf(records.at(-1))+1)break
        records.push(x)
      }
      return records.length?{records,hasMore:w.hasMore,first:seqOf(records[0]),last:seqOf(records.at(-1))}:undefined
    }
    const tag=async x=>{
      if(!x||!globalThis.crypto?.subtle)return null
      const bytes=new TextEncoder().encode(JSON.stringify(x.event))
      const hash=await crypto.subtle.digest('SHA-256',bytes)
      return Array.from(new Uint8Array(hash),v=>v.toString(16).padStart(2,'0')).join('')
    }
    // The short follow pins the cut and queues live output while history is
    // checked. Never publish a partly repaired snapshot to DSH.
    async function repair(d,frame,address,signal,window){
      const cached=new Map()
      for(const x of window.entries)if(x.type==='event')cached.set(seqOf(x),x)
      const start=seqOf(frame.records[0]),oldest=seqOf(cached.values().next().value)
      if(frame.cursor<oldest)return
      const first=window.hasMore===false?0:Math.min(start,oldest)
      const out=[]
      let changed=0
      for(let at=first;at<start;){
        signal.throwIfAborted()
        const n=Math.min(256,start-at),part=Array.from({length:n},(_,i)=>cached.get(at+i))
        const tags=await Promise.all(part.map(tag))
        const range={address,throughSeq:frame.cursor,first:at,tags}
        let diff=await api('history',{to:d.id,range},signal).catch(()=>{throw lost()})
        if(diff?.first!==at||diff.throughSeq!==frame.cursor||diff.count!==n||!Array.isArray(diff.records)){
          // A large individual event can exceed the control channel's byte limit.
          // Use DSH's normal page transport for just that interval.
          const r=await d.rpc.call('/api','session/events',{args:{request:{address,throughSeq:frame.cursor,beforeSeq:at+n,maxMessages:n}}},signal).catch(()=>{throw lost()})
          if(!r.ok||r.value?.cursor!==frame.cursor)return
          diff={records:r.value.records.slice(-n)}
          if(diff.records.length!==n)return
        }
        for(const x of diff.records){
          const i=seqOf(x)-at
          if(x.type!=='event'||!Number.isInteger(i)||i<0||i>=n)return
          part[i]=x;changed++
        }
        if(part.some((x,i)=>!x||seqOf(x)!==at+i))return
        out.push(...part)
        at+=n
      }
      if(frame.records.some((x,i)=>seqOf(x)!==start+i)||seqOf(frame.records.at(-1))!==frame.cursor)return
      const now=loaded(address.childSessionId||address.sessionId)
      if(now&&now!==window&&now.entries!==window.entries){
        const earliest=now.entries.find(x=>x.type==='event')
        if(earliest&&seqOf(earliest)<first)return repair(d,frame,address,signal,now)
      }
      note('repaired',d.name,changed,first,frame.cursor)
      return {...frame,records:out.concat(frame.records),hasMore:first>0}
    }
    // Legacy peers have no comparison endpoint. Returns nothing when the two do not fit together or too much is missing. Then the last page has to do.
    async function complete(d,frame,address,signal){
      const have=held(address),id=address.childSessionId||address.sessionId
      let records=frame.records
      const window=have?loaded(id):d.tail(id)
      if(d.capabilities.history&&window?.entries.some(x=>x.type==='event')&&records?.length)
        return repair(d,frame,address,signal,window)
      if(!have||!records?.length||frame.cursor<have.last)return
      const share=Math.max(.05,have.records.filter(x=>spoken.has(x.event.type)).length/have.records.length)
      for(let asked=0;seqOf(records[0])>have.last;){
        const beforeSeq=seqOf(records[0]),maxMessages=asked+1+Math.ceil((beforeSeq-have.last)*share)
        if((asked+=maxMessages)>MOST)return
        const r=await d.rpc.call('/api','session/events',{args:{request:{address,throughSeq:frame.cursor,beforeSeq,maxMessages}}},signal).catch(()=>{throw lost()})
        if(!r.ok||!r.value.records.length)return
        records=[...r.value.records,...records]
      }
      // A device that crashed may have lost its last events and written others under the same numbers.
      for(const x of records)if(seqOf(x)<=have.last&&seqOf(x)>=have.first&&!equal(x.event,have.records[seqOf(x)-have.first].event))return
      const now=held(address) // an older page may have arrived in the meantime
      if(now?.last!==have.last)return
      const news=records.filter(x=>seqOf(x)>have.last)
      note('resumed',d.name,news.length)
      return {...frame,records:[...now.records,...news],hasMore:now.hasMore}
    }
    async function* conversation(d,endpoint,payload,signal){
      const request=payload.args.request,id=request.address.childSessionId||request.address.sessionId
      if(d.capabilities.pages&&!d.sessions.has(id))d.refresh(false,undefined,id)
      const brief={args:{...payload.args,request:{...request,maxMessages:1,turnWindow:undefined}}}
      for(let n=1,plain=false;;){
        const short=!plain&&!d.expired.has(id)&&!!(held(request.address)||d.capabilities.history&&d.tail(id))
        let begun=false
        try{
          for await(const f of d.link.open(endpoint,short?brief:payload,signal)){
            if(!begun&&d.expired.has(id)){if(short)break;d.expired.delete(id)}
            const out=begun||!short?f:f.type==='snapshot'&&await complete(d,f,request.address,signal)
            if(!out)break
            begun=true
            yield out
          }
          if(begun||!short)return
          plain=true
        }catch(e){
          // DSH gives up on a conversation that fails twice before it has begun. On a poor line that happens easily.
          if(begun||signal.aborted||d.closed()||e.dshRemoteStreamFailure?.kind!=='carrier')throw e
          plain||=n>2
          await sleep(Math.min(250*n++,5000),signal)
        }
      }
    }

    // ---- requests of the page
    let subject=current
    const refused=d=>({ok:false,error:{code:'gateway/bad-request',message:'文件在 '+d.name+' 上，不能用本机的应用打开',details:{}}})
    // The device a new automation would need: by its session, or by a workspace path only that device has.
    function elsewhere(args){
      const path=JSON.stringify(args).match(/"cwd":("(?:[^"\\]|\\.)*")/)?.[1],cwd=path&&JSON.parse(path)
      return locate(args)||cwd&&!mine.items.some(w=>w.path===cwd)&&devices().find(d=>d.items.some(w=>w.path===cwd))||undefined
    }
    const resources=(o,w)=>o.environments?.find(e=>e.environmentId===w?.defaultEnvironmentId)?.resources||[]
    // DSH asks whether folders exist by their path alone. They are those of the workspace being edited, or else those
    // of the session on screen.
    function foldersOf(paths){
      const id=editing(),d=of(id),w=id&&(d||mine).items.find(w=>w.workspaceId===id)
      return w&&(paths.includes(w.path)||resources(d||mine,w).some(r=>paths.includes(r.path)))?d:viewed()
    }
    async function search(channel,endpoint,payload,signal){
      const far=devices().filter(d=>!d.offline)
      const [own,...others]=await Promise.all([home.call(channel,endpoint,payload,signal),
        ...far.map(d=>Promise.race([d.rpc.call(channel,endpoint,payload,signal),sleep(wait)]).catch(()=>{}))])
      const good=[own,...others.map((r,i)=>r?.ok&&{...r,value:{...r.value,items:r.value.items.filter(x=>of(x.sessionId)===far[i])}})].filter(r=>r?.ok)
      if(!good.length)return own
      // Scores of different devices cannot be compared, so they take turns.
      const items=[],longest=Math.max(...good.map(r=>r.value.items.length))
      for(let i=0;i<longest;i++)for(const r of good)if(r.value.items[i])items.push(r.value.items[i])
      return {ok:true,value:{items:items.slice(0,20),hasMore:items.length>20||good.some(r=>r.value.hasMore)}}
    }
    async function move(channel,endpoint,payload,signal){
      const {workspaceId,beforeWorkspaceId}=payload.args.request,d=of(workspaceId),o=d||mine
      const before=arranged().map(w=>w.workspaceId),next=before.filter(id=>id!==workspaceId)
      const at=beforeWorkspaceId?next.indexOf(beforeWorkspaceId):-1
      next.splice(at<0?next.length:at,0,workspaceId)
      const inside=ids=>ids.filter(id=>of(id)===d),anchor=inside(next)[inside(next).indexOf(workspaceId)+1]
      if(inside(before).join()!==inside(next).join()){
        const r=await (d?.rpc||home).call(channel,endpoint,{args:{...payload.args,request:{workspaceId,...(anchor&&{beforeWorkspaceId:anchor})}}},signal)
        if(!r.ok)return r
        o.items=sorted(o.items,r.value.workspaceIds)
      }
      store.set('dslink-order',JSON.stringify(next.map(id=>of(id)?.id||'')))
      tell('workspace/follow',whole('order'))
      return {ok:true,value:{workspaceIds:arranged().map(w=>w.workspaceId)}}
    }
    async function call(channel,endpoint,payload,signal){
      if(channel!=='/api')return home.call(channel,endpoint,payload,signal)
      const args=payload?.args
      if(endpoint==='$events/result'){
        const x=asked.get(args.eventId)
        if(!x)return home.call(channel,endpoint,payload,signal)
        asked.delete(args.eventId)
        note(x.d.name,endpoint)
        // The page drops its whole connection when an answer cannot be delivered. An unanswered question simply
        // comes back with the device.
        try{const r=await x.d.rpc.call(channel,endpoint,{args:{...args,clientId:x.d.client}},signal);if(r.ok)return r}catch(e){signal?.throwIfAborted()}
        return {ok:true,value:null}
      }
      // These name only a path. For a session elsewhere it is a path on the other device, and this computer may
      // well have a different file there.
      if(endpoint.startsWith('desktopFiles/')&&endpoint!=='desktopFiles/canOpen'){
        const d=subject()
        if(d){note('blocked',endpoint);if(endpoint==='desktopFiles/open')onBlocked(d);return refused(d)}
      }
      // DSH keeps its automations to itself and hands over only the path of a workspace. This computer may have the
      // same path, and the task would quietly run here instead.
      if(endpoint==='schedule/create'||endpoint==='schedule/edit'){
        const d=elsewhere(args)
        if(d){
          note('blocked',endpoint)
          onBlocked(d,'自动化任务在本机运行，不能使用 '+d.name+' 上的工作区或会话。请在那台电脑上添加')
          return refused(d)
        }
      }
      if(endpoint==='workspace/checkResources'){
        const d=foldersOf(args.request.resources.map(r=>r.path))
        note(d?.name||'local',endpoint)
        try{return await (d?.rpc||home).call(channel,endpoint,payload,signal)}
        catch(e){if(!d||signal?.aborted)throw e;return {ok:false,error:{code:'gateway/internal',message:'暂时无法连接 '+d.name,details:{}}}}
      }
      if(endpoint==='session/search')return search(channel,endpoint,payload,signal)
      if(endpoint==='workspace/insertBefore')return move(channel,endpoint,payload,signal)
      const open=catalogs.has(endpoint)&&settings(),d=personal.test(endpoint)?undefined:catalogs.has(endpoint)?open?undefined:current():locate(args)
      // Settings always describe this computer. The lists are read again once they are closed.
      if(open&&current())recall()
      note(d?.name||'local',endpoint)
      if(d&&endpoint==='workspace/rename'&&typeof args.request?.title==='string'){
        const title=args.request.title.replace(/（离线）$/,'')
        payload={args:{...args,request:{...args.request,title:title.endsWith(d.suffix())?title.slice(0,-d.suffix().length):title}}}
      }
      const r=await (d?.rpc||home).call(channel,endpoint,payload,signal)
      if(!r.ok||!r.value||typeof r.value!=='object')return r
      if(endpoint==='session/list'&&!d){
        r.value.items.forEach(s=>claim(undefined,s.sessionId))
        await settled
        answer('sessions')
        for(const x of devices())x.refresh().catch(()=>{})
        return {ok:true,value:{...r.value,items:[...r.value.items,...devices().flatMap(x=>[...x.sessions.values()])]}}
      }
      if(/^session\/(?:create|fork)$/.test(endpoint)){claim(d,r.value.sessionId);if(d)await introduce()}
      if(endpoint.startsWith('workspace/')){
        const v={...r.value},o=d||mine
        if(v.workspace){claim(d,v.workspace.workspaceId);if(d)v.workspace=d.view(v.workspace)}
        if(v.environment)keep(o,v.environment)
        if(v.archivedSessionIds){o.archived=v.archivedSessionIds;v.archivedSessionIds=base().archivedSessionIds}
        if(v.pinnedSessionIds){o.pinned=v.pinnedSessionIds;v.pinnedSessionIds=base().pinnedSessionIds}
        return {ok:true,value:v}
      }
      return r
    }
    // The page keeps one model list, one permission list and one preset list. Ask again when the screen moves
    // to another device.
    function reread(){
      emit('llm/models-updated','dslink')
      emit('permission-presets/catalog-changed')
      emit('settings/document-updated','agent-preset-registry',0)
    }
    let recalling
    function recall(){recalling??=setInterval(()=>{if(!settings()){clearInterval(recalling);recalling=undefined;reread()}},300)}
    function moved(){
      const v=viewed(),d=current()
      if(v!==kept){kept=v;if(v)store.set('dslink-screen',v.id);else store.delete('dslink-screen')}
      if(v&&store.get('dslink-last-'+v.id)!==screen())store.set('dslink-last-'+v.id,screen())
      if(d===shown)return
      shown=d
      reread()
      publish()
    }

    // Stays for the life of the page: DSH may never have started streams of its own. Without devices it
    // changes nothing.
    connection.rpc={call,open,dslink:{home,reset:()=>here.reset()}}
    // Streams that were open before, such as when DSLINK is enabled on a running page, are opened again. This is
    // tried once. If it does not help, the devices open in a window of their own until the page is reloaded.
    let check,tried=false
    function catchUp(){
      clearTimeout(check)
      if(connection.generation.getSnapshot()&&!apart)check=setTimeout(()=>{
        if(closed||['$events','workspace/follow','session/control'].every(x=>reached.has(x)))return
        if(tried){
          apart=true
          for(const k of known.values())if(k.mode==='native')settle(k,{})
          return
        }
        tried=true;note('reopen')
        if(before)before.reset();else restart()
        check=setTimeout(catchUp,3000)
      },1500)
    }
    const unwatch=connection.generation.subscribe(catchUp)
    catchUp()
    const unsubscribe=status.subscribe(look)
    look()
    return {
      trace,current,moved,of,
      // The device a file belongs to when only its path is known.
      front:()=>settings()?undefined:current(),
      subscribe(f){watchers.add(f);return ()=>watchers.delete(f)},
      list:()=>snapshot,
      more:(id,workspace)=>known.get(id)?.d?.refresh(true,workspace),
      retry:id=>known.get(id)?.d?.refresh(),
      prefetchEnabled,
      setPrefetch(on){store.set('dslink-prefetch',on?'on':'off');for(const d of devices())d.configure();publish()},
      reread,
      async settingsChanged(id){
        const k=known.get(id)
        if(!k)return
        await probe(k)
        if(current()===k.d)reread()
      },
      about(find){subject=find},
      // Whether a device has a model to talk to. Undefined while that cannot be told.
      async models(id){
        const d=known.get(id)?.d
        if(!d||d.offline)return
        const r=await d.rpc.call('/api','models/catalog',{args:{}})
        return r.ok?r.value.routableProviders.length>0:undefined
      },
      // Opens a directory of another device as a workspace. Returns its id.
      async add(id,path){
        const d=known.get(id)?.d
        const r=await d.rpc.call('/api','workspace/create',{args:{request:{path}}})
        if(!r.ok)throw Error(r.error.message)
        for(const out of follow(d,{type:'upsert',workspace:r.value.workspace},d))tell('workspace/follow',out)
        return r.value.workspace.workspaceId
      },
      // The workspace of another device that DSH's dialog is editing, with the folders it has there.
      edited(){
        const id=editing(),d=of(id),w=d?.items.find(w=>w.workspaceId===id)
        return w&&{id,device:d.name,paths:resources(d,w).map(r=>r.path)}
      },
      // DSH's own folder picker shows the folders of this computer. Here the other device looks for the path instead.
      async addFolder(id,path){
        const d=of(id),w=d?.items.find(w=>w.workspaceId===id),now=d?resources(d,w):[]
        if(!now.length)throw Error('这个工作区已不在列表中。')
        const r=await call('/api','workspace/updateEnvironment',{args:{request:{environmentId:w.defaultEnvironmentId,resources:[...now,{kind:'dir',path}]}}})
        if(!r.ok)throw Error(r.error.code==='workspace/environment-resources-invalid'?'请检查路径是否存在、是否已经添加过。':r.error.message)
        tell('workspace/follow',{type:'environment',environment:r.value.environment})
      },
      close(){
        closed=true
        unsubscribe();clearInterval(recalling)
        for(const k of [...known.values()])remove(k)
        unwatch();clearTimeout(check);clearTimeout(starting)
        publish()
      }
    }
  }
  // Puts the data layer to work in this page.
  function nativeSessions(ctx){
    const {installConnection}=require('@deepseek-ai/dsh-client-connection/client')
    let native,list,screen,menu
    const memory={get(k){try{return localStorage.getItem(k)||undefined}catch{}},set(k,v){try{localStorage.setItem(k,v)}catch{}},delete(k){try{localStorage.removeItem(k)}catch{}}}
    // DSH's dialog for the name and folders of a workspace. It tells which one only by what it shows, and the user can
    // change that, so it is looked up when the dialog opens. DSH checks the folders at that moment.
    let dialog,edited
    function editing(){
      const list=document.querySelector('[role="dialog"] ul:has(> [data-project-folder])')
      if(list!==dialog){
        dialog=list
        const title=list?.closest('[role="dialog"]').querySelector('input')?.value,path=list?.querySelector('[data-project-folder] [title]')?.title
        edited=list?ctx.get('workspaces')?.list.getSnapshot().items.find(w=>w.title===title&&w.path===path)?.workspaceId:undefined
      }
      return edited
    }
    const elsewhere=(d,why='它在 '+d.name+' 上，不能用本机的应用打开')=>ctx.get('contextMenus')?.notify(why)
    native=createNative({connection:ctx.get('connection'),api,status,store:memory,onBlocked:elsewhere,restart:()=>ctx.get('remote')?.streams?.reconnect?.(),
      settings:()=>!!document.querySelector('[data-shortcut-modal="settings"]'),editing,
      page:()=>(ctx.get('layout')?.panelInfo?.getSnapshot().activePanelId??null)!==null,
      screen(){
        const now=ctx.get('sessions')?.list.getSnapshot()
        if(now!==list){list=now;screen=Object.values(now?.byId||{}).find(s=>s.retainedBy?.mainView>0)?.id}
        return screen
      },
      loaded:id=>ctx.get('sessions')?.binding?.(id)?.eventSource?.getSnapshot(),
      // DSH's own request code with another address, so its binary answers work too.
      rpcFor(id){
        let rpc
        installConnection({provide(_,handle){rpc=handle.rpc}},{interactions:'none',transport:{
          fetch:(route,init)=>fetch('api/dsh-link-rpc?to='+id+'&endpoint='+encodeURIComponent(String(route).replace(/^api\//,'')),init)}})
        return rpc
      }})
    window.__dslink=native
    ctx.effect(()=>()=>{native.close();delete window.__dslink;document.documentElement.removeAttribute('data-dslink-far')},'DSLINK: native sessions')
    const follow=()=>queueMicrotask(()=>{
      native.moved()
      const metrics=native.current()?.capabilities.metrics
      for(const key of ['activity','usage','context'])document.documentElement.toggleAttribute('data-dslink-hide-'+key,metrics?.[key]===false)
      document.documentElement.toggleAttribute('data-dslink-far',!!native.current())
    })
    ctx.effect(()=>{
      const off=native.subscribe(follow)
      return ()=>{off();for(const key of ['activity','usage','context'])document.documentElement.removeAttribute('data-dslink-hide-'+key)}
    },'DSLINK: remote display preferences')
    ctx.inject(['sessions'],c=>c.effect(()=>c.sessions.list.subscribe(follow),'DSLINK: follow the screen'))
    ctx.inject(['layout'],c=>c.effect(()=>c.layout.panelInfo.subscribe(follow),'DSLINK: follow the pages'))
    // A menu may be about another session than the one on screen. Its action runs just after it closes.
    ctx.inject(['contextMenus'],c=>c.effect(()=>c.contextMenus.active.subscribe(()=>{
      const target=c.contextMenus.active.getSnapshot()
      if(target)menu={id:target.value?.sessionId||target.value?.workspaceId,until:Infinity}
      else if(menu)menu.until=Date.now()+1500
    }),'DSLINK: menu target'))
    const subject=()=>menu?.id&&Date.now()<menu.until?native.of(menu.id):native.front()
    native.about(subject)
    // A few things do not pass DSH's request channel and name only a path: images in a conversation, and
    // opening a folder with an app of this computer.
    ctx.effect(()=>{
      const base=new URL(document.baseURI),raw=window.fetch
      const parse=x=>{try{const u=new URL(x,base);if(u.protocol===base.protocol&&u.host===base.host)return u}catch{}}
      function file(u){
        const d=u?.pathname.endsWith('/api/file')&&!u.searchParams.has('dslink')&&native.current()
        return d?u.href+'&dslink='+d.id:undefined
      }
      function patched(input,init){
        const plain=!(input instanceof Request),u=parse(plain?input:input.url)
        if(u?.pathname.endsWith('/open-in-app/open')){
          const d=subject()
          if(d){elsewhere(d);return Promise.resolve(new Response(null,{status:409}))}
        }
        const to=file(u)
        return raw.call(window,to?plain?to:new Request(to,input):input,init)
      }
      window.fetch=patched
      const fix=img=>{const to=file(parse(img.src));if(to)img.src=to}
      const watch=new MutationObserver(changes=>{
        for(const m of changes)
          if(m.type==='attributes'){if(m.target.tagName==='IMG')fix(m.target)}
          else for(const n of m.addedNodes)if(n.nodeType===1){if(n.tagName==='IMG')fix(n);n.querySelectorAll('img[src*="api/file?"]').forEach(fix)}
      })
      watch.observe(document.documentElement,{childList:true,subtree:true,attributes:true,attributeFilter:['src']})
      return ()=>{watch.disconnect();if(window.fetch===patched)window.fetch=raw}
    },'DSLINK: files of other devices')
    return native
  }
  // This file has to be in place before DSH opens its streams, so the interface follows in a second one.
  return {inject:['connection'],createNative,async apply(ctx){
    const parent=window.parent!==window&&sessionStorage.getItem('dsh-link-parent')
    let native
    if(!parent)try{native=nativeSessions(ctx)}
    catch(e){console.error('[dslink] sessions of other devices open in a window of their own:',e)}
    let preview
    if(!parent)try{(preview=await require.async('./client.preview.js')).install(ctx,{native,status,api})}
    catch(e){console.error('[dslink] development previews are not available:',e)}
    if(native)try{(await require.async('./client.browser.js')).install(ctx,{native,api})}
    catch(e){console.error('[dslink] remote browser unavailable:',e)}
    let ssh
    if(!parent)try{ssh=await require.async('./client.ssh.js')}
    catch(e){console.error('[dslink] SSH hosts are not available:',e)}
    const {show}=await require.async('./client.ui.js')
    show(ctx,{parent,native,status,api,preview,ssh})
  }}
}})
