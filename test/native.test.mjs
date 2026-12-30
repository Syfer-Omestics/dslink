// Sessions of other devices inside this DSH's own page. The page side runs here without a browser, on
// a small imitation of DSH's connection; the computer's side runs over real encrypted tunnels.
import test,{describe} from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import {once} from 'node:events'
import {mkdirSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {setTimeout as sleep} from 'node:timers/promises'
import {createNative,dshVersion} from '../plugin/native.js'
import {compareHistory,HISTORY} from '../plugin/history.js'
import {sessionPage,PAGES,sessionChanges} from '../plugin/catalog.js'
import {device,freePort,until} from './devices.mjs'
let page
new Function('window','location',readFileSync(new URL('../plugin/client.js',import.meta.url),'utf8'))(
  {__ModuleLoader__:{load:m=>{page=m.factory(()=>({}))}}},{protocol:'http:',origin:'http://localhost'})
const B='b'.repeat(40),C='c'.repeat(40),id=n=>'session-00000000-0000-0000-0000-'+String(n).padStart(12,'0')
const row=(n,more)=>({sessionId:id(n),updatedAt:n,running:false,...more}),space=(workspaceId,...n)=>({workspaceId,title:workspaceId,path:'/'+workspaceId,sessionIds:n.map(id)})

// One DSH as a page sees it: requests, and streams over a socket that can be cut.
function dsh(name,{sessions=[],spaces=[],environments}){
  const calls=[],sockets=new Set(),streams=new Set()
  const first={
    '$events':()=>({type:'ready',clientId:'client-'+name,host:{home:'/'+name}}),
    'workspace/follow':()=>({type:'baseline',value:{items:spaces,archivedSessionIds:[],pinnedSessionIds:[],...environments&&{environments}}}),
    'session/control':()=>({type:'baseline',value:{projections:Object.fromEntries(sessions.map(s=>[s.sessionId,{asOfSeq:1,values:{title:name}}]))}}),
    'sessionStatus/follow':()=>({type:'baseline',items:[]})
  }
  const self={name,calls,answers:{},opens:{},spaces,sessions,down:false,
    rpc:{call:async(channel,endpoint,payload)=>{
      calls.push(endpoint);self.last=payload.args
      if(self.down)throw Error('unreachable')
      if(self.answers[endpoint])return self.answers[endpoint](payload.args)
      return {ok:true,value:endpoint==='session/list'?{items:self.sessions}:endpoint==='workspace/insertBefore'?{workspaceIds:self.reorder(payload.args.request)}:{by:name}}
    }},
    reorder({workspaceId,beforeWorkspaceId}){
      const ids=self.spaces.map(w=>w.workspaceId).filter(x=>x!==workspaceId),at=ids.indexOf(beforeWorkspaceId)
      ids.splice(at<0?ids.length:at,0,workspaceId)
      self.spaces.sort((a,b)=>ids.indexOf(a.workspaceId)-ids.indexOf(b.workspaceId))
      return ids
    },
    socket(){
      const on={},fire=(type,e={})=>{for(const f of on[type]||[])f(e)},mine=new Set()
      const s={readyState:0,addEventListener:(type,f)=>(on[type]??=[]).push(f),
        send(text){
          const m=JSON.parse(text)
          if(m.type==='open'){
            const x={endpoint:m.endpoint,push:value=>fire('message',{data:JSON.stringify({type:'item',streamId:m.streamId,value})})}
            mine.add(x);streams.add(x);calls.push(m.endpoint+' stream')
            queueMicrotask(()=>{for(const f of [self.opens[m.endpoint]?.(m.payload.args.request)??first[m.endpoint]?.()??{by:name}].flat())x.push(f)})
          }
        },
        close(){if(s.readyState===3)return;s.readyState=3;sockets.delete(s);for(const x of mine)streams.delete(x);queueMicrotask(()=>fire('close'))}}
      sockets.add(s)
      setTimeout(()=>{if(self.down)return s.close();s.readyState=1;fire('open')})
      return s
    },
    push(endpoint,value){for(const x of streams)if(x.endpoint===endpoint)x.push(value)},
    cut(){self.down=true;for(const s of [...sockets])s.close()},
    blink(){for(const s of [...sockets])s.close()}}
  return self
}
function setup(t,{local,others,version='1',memory={},screen,settings=()=>false,coldAfter,page:other}){
  const remote=Object.fromEntries(others),readers=new Set(),told={},store=new Map(Object.entries(memory)),view={screen,versions:{}},blocked=[]
  let status={dsh:version,hosts:others.map(([to,d])=>({id:to,name:d.name,via:'lan'})),lan:{members:others.map(([to])=>({id:to}))}}
  const connection={rpc:local.rpc,generation:{getSnapshot:()=>undefined,subscribe:()=>()=>{}},reconnect(){view.reconnected=true},
    openWebSocket:path=>path==='/api/remote.mux'?local.socket():remote[path.split('to=')[1]].socket()}
  const native=page.createNative({connection,store,settings,coldAfter,...(other&&{page:other}),wait:300,patience:60,away:30,leave:80,again:50,editing:()=>view.editing,onBlocked:d=>blocked.push(d.name),
    rpcFor:to=>remote[to].rpc,screen:()=>view.screen,loaded:x=>view.window?.[x],
    async api(op,{to,sessions,known,page,range}){
      if(op==='own'){(told[to]??=new Set());sessions.forEach(x=>told[to].add(x));return {}}
      if(op==='sessions')return remote[to].compare(known,page)
      if(op==='history')return remote[to].history(range)
      return remote[to].down?{problem:'off'}:{id:to,dsh:view.versions[to]||'1',capabilities:remote[to].features??(remote[to].compare&&['sessions.changes.v1'])}
    },
    status:{get:()=>status,subscribe:f=>{readers.add(f);return ()=>readers.delete(f)}}})
  const stop=new AbortController(),heard=Object.fromEntries(['$events','workspace/follow','session/control','sessionStatus/follow'].map(x=>[x,[]]))
  t.after(()=>{native.close();stop.abort()})
  for(const [endpoint,list] of Object.entries(heard))(async()=>{try{for await(const f of connection.rpc.open('/api',endpoint,{args:{}},stop.signal))list.push(f)}catch{}})()
  const call=(endpoint,args)=>connection.rpc.call('/api',endpoint,{args}),order=()=>{
    // What the page's own workspace list would show.
    let ids=[],items=new Map()
    for(const f of heard['workspace/follow']){
      if(f.value){items=new Map(f.value.items.map(w=>[w.workspaceId,w.title]));ids=[...items.keys()]}
      if(f.type==='upsert'){if(!items.has(f.workspace.workspaceId))ids.push(f.workspace.workspaceId);items.set(f.workspace.workspaceId,f.workspace.title)}
      if(f.type==='order')ids=f.workspaceIds
      if(f.type==='remove')ids=ids.filter(x=>x!==f.workspaceId)
    }
    return ids.map(x=>items.get(x))
  }
  return {native,connection,heard,told,store,view,blocked,call,order,events:name=>heard.$events.filter(f=>f.event===name),
    set(change){status={...status,...change};for(const f of [...readers])f()},
    async ready(n=others.length){await call('session/list',{_request:{}});await until('devices',()=>native.list().filter(k=>k.mode==='native').length===n&&order().length>=local.spaces.length+n)}}
}
describe('page',{concurrency:true},()=>{
test('sessions of both computers appear together, and each request reaches the right one',async t=>{
  const a=dsh('a',{sessions:[row(1)],spaces:[space('wa',1)]}),b=dsh('b',{sessions:[row(2)],spaces:[space('wb',2),{...space('wd'),title:'default-workspace'}]})
  const s=setup(t,{local:a,others:[[B,b]]})
  await s.ready()
  assert.deepEqual(s.order(),['wa','wb · b','默认工作区 · b'])
  assert.deepEqual((await s.call('session/list',{_request:{}})).value.items.map(x=>x.sessionId),[id(1),id(2)])
  assert.equal((await s.call('session/prompt',{request:{sessionId:id(1)}})).value.by,'a')
  assert.equal((await s.call('session/prompt',{request:{sessionId:id(2)}})).value.by,'b')
  assert.equal((await s.call('settings/describe',{})).value.by,'a')
  assert.equal((await s.call('productAnalytics/report',{event:{sessionId:id(2)}})).value.by,'a','usage reports are not handed to another computer')
  assert.equal((await s.call('session/prompt',{request:{sessionId:id(1),content:[{type:'text',text:id(2)}]}})).value.by,'a','an id inside a message says nothing about where it goes')
  for await(const f of s.connection.rpc.open('/api','session/follow',{args:{request:{address:{sessionId:id(2)}}}},new AbortController().signal)){assert.equal(f.by,'b');break}
  b.answers['session/create']=()=>({ok:true,value:{sessionId:id(3)}})
  await s.call('session/create',{request:{workspaceId:'wb'}})
  assert(s.told[B].has(id(3)),'attachments can follow a new session at once')
  b.answers['workspace/rename']=({request})=>({ok:true,value:{workspace:{...space('wb',2),title:request.title}}})
  assert.equal((await s.call('workspace/rename',{request:{workspaceId:'wb',title:'neu · b'}})).value.workspace.title,'neu · b')
  assert.equal(b.last.request.title,'neu','the device name is not saved into the title')
})
test('another device cannot take over sessions, run code here or break the connection',async t=>{
  const a=dsh('a',{sessions:[row(1)],spaces:[space('wa',1)]}),b=dsh('b',{sessions:[row(2),row(1,{evil:true})],spaces:[space('wb',2),space('wa',1)]}),c=dsh('c',{sessions:[row(4),row(2)],spaces:[space('wc',4)]})
  const s=setup(t,{local:a,others:[[B,b],[C,c]]})
  await s.ready()
  await sleep(30)
  assert.equal((await s.call('session/prompt',{request:{sessionId:id(1)}})).value.by,'a')
  assert.deepEqual(s.order(),['wa','wb · b','wc · c'])
  assert(!s.events('api-session/added').some(f=>f.args[0].evil))
  const n=s.heard.$events.length
  b.push('$events',{type:'emit',event:'api-session/removed',args:[id(1)]})
  b.push('$events',{type:'emit',event:'cordis/dynamic-package',args:[{code:'x',sessionId:id(2)}]})
  b.push('$events',{type:'emit',event:'settings/document-updated',args:[id(2),1]})
  b.push('$events',{type:'waterfall',event:'approval/request',eventId:'e0',agentId:id(1),request:{}})
  b.push('$events',{type:'waterfall',event:'tools/execute',eventId:'e1',agentId:id(2),request:{}})
  b.push('$events',{type:'waterfall',event:'approval/request',eventId:'e2',agentId:id(2)})
  b.push('$events',{type:'nonsense'})
  await sleep(30)
  assert.equal(s.heard.$events.length,n)
})
test('questions are answered on their own device and survive a lost connection',async t=>{
  const a=dsh('a',{sessions:[row(1)],spaces:[space('wa',1)]}),b=dsh('b',{sessions:[row(2)],spaces:[space('wb',2)]})
  const s=setup(t,{local:a,others:[[B,b]]})
  await s.ready()
  const ask=n=>b.push('$events',{type:'waterfall',event:'approval/request',eventId:'e'+n,agentId:id(2),request:{n}})
  ask(1);await until('question',()=>s.events('approval/request').length===1)
  assert.equal((await s.call('$events/result',{eventId:'e1',clientId:'client-a',outcome:{}})).value.by,'b')
  assert.equal(b.last.clientId,'client-b')
  ask(2);await until('question',()=>s.events('approval/request').length===2)
  b.cut()
  await until('withdrawn',()=>s.heard.$events.some(f=>f.type==='cancel'&&f.eventId==='e2'))
  await until('marked away',()=>s.native.list()[0].offline&&s.order().includes('wb · b（离线）'))
  ask(3)
  assert.equal((await s.call('$events/result',{eventId:'e2',clientId:'client-a',outcome:{}})).value.by,'a')
  b.down=false
  await until('back',()=>!s.native.list()[0].offline&&s.order().includes('wb · b'))
  await until('events again',()=>b.calls.filter(x=>x==='$events stream').length===2)
  ask(4);await until('question',()=>s.events('approval/request').length===3)
  b.down=true
  assert.equal((await s.call('$events/result',{eventId:'e4',clientId:'client-a',outcome:{}})).ok,true,'a failed answer must not end the page connection')
})
test('a device that leaves takes its sessions along, unless one of them is on screen',async t=>{
  const a=dsh('a',{spaces:[space('wa')]}),b=dsh('b',{sessions:[row(2)],spaces:[space('wb',2)]})
  const s=setup(t,{local:a,others:[[B,b]]})
  await s.ready()
  s.view.screen=id(2)
  b.cut();s.set({hosts:[]});await sleep(120);s.set({hosts:[]});await sleep(20)
  assert.deepEqual(s.order(),['wa','wb · b（离线）'])
  s.view.screen=undefined;s.set({hosts:[]});await sleep(20)
  assert.deepEqual(s.order(),['wa'])
  assert(s.events('api-session/removed').some(f=>f.args[0]===id(2)))
})
test('a removed device disappears at once',async t=>{
  const a=dsh('a',{spaces:[space('wa')]}),b=dsh('b',{sessions:[row(2)],spaces:[space('wb',2)]})
  const s=setup(t,{local:a,others:[[B,b]]})
  await s.ready()
  s.view.screen=id(2);s.set({hosts:[],lan:{members:[]}});await sleep(20)
  assert.deepEqual(s.order(),['wa'])
})
test('only matching DSH versions are merged, also after an upgrade in between',async t=>{
  const a=dsh('a',{spaces:[space('wa')]}),b=dsh('b',{sessions:[row(2)],spaces:[space('wb',2)]})
  const s=setup(t,{local:a,others:[[B,b]]})
  s.view.versions[B]='2';await s.call('session/list',{_request:{}})
  await until('window',()=>s.native.list()[0]?.mode==='window')
  assert.match(s.native.list()[0].note,/2.*1/)
  assert(!b.calls.includes('$events stream'))
  s.view.versions[B]='1'
  await until('merged',()=>s.order().includes('wb · b'))
  s.view.versions[B]='3';b.cut();b.down=false
  await until('window again',()=>s.native.list()[0].mode==='window'&&!s.order().includes('wb · b'))
})
for(const [mine,theirs,unknown] of [['0.3.0-rc.4','0.3.0-rc.5','0.3.0-rc.6'],['0.3.0-rc.5','0.3.0-rc.4','0.3.0-rc.6'],
  ['0.4.0-rc.1','0.4.0-rc.2','0.4.0-rc.3'],['0.4.0-rc.2','0.4.0-rc.1','0.3.0-rc.5']])
  test(`DSH ${mine} merges ${theirs}, and still sets an unknown version apart`,async t=>{
    const a=dsh('a',{spaces:[space('wa')]}),b=dsh('b',{sessions:[row(2)],spaces:[space('wb',2)]})
    const s=setup(t,{local:a,others:[[B,b]],version:mine})
    s.view.versions[B]=theirs
    await s.ready();await until('merged',()=>s.order().includes('wb · b'))
    assert.equal(s.native.list()[0].note,undefined)
    // The other computer is updated to the version of this one. Nothing on screen has to change.
    const streams=()=>b.calls.filter(x=>x==='$events stream').length,before=streams()
    s.view.versions[B]=mine;b.cut();b.down=false
    await until('connected again',()=>streams()>before)
    assert.equal(s.native.list()[0].mode,'native')
    assert(s.order().includes('wb · b'))
    s.view.versions[B]=unknown;b.cut();b.down=false
    await until('window',()=>s.native.list()[0].mode==='window'&&!s.order().includes('wb · b'))
    assert(s.native.list()[0].note.includes(unknown))
  })
test('workspaces of several computers can be mixed, and each keeps its own order',async t=>{
  const a=dsh('a',{spaces:[space('a1'),space('a2')]}),b=dsh('b',{spaces:[space('b1'),space('b2')]})
  const s=setup(t,{local:a,others:[[B,b]]})
  await s.ready();await until('all',()=>s.order().length===4)
  const move=(workspaceId,beforeWorkspaceId)=>s.call('workspace/insertBefore',{request:{workspaceId,...(beforeWorkspaceId&&{beforeWorkspaceId})}})
  assert.deepEqual((await move('b1','a2')).value.workspaceIds,['a1','b1','a2','b2'])
  assert(!b.calls.includes('workspace/insertBefore')&&!a.calls.includes('workspace/insertBefore'),'nobody else has to know')
  assert.deepEqual((await move('b2','a1')).value.workspaceIds,['b2','a1','b1','a2'])
  assert.deepEqual(b.spaces.map(w=>w.workspaceId),['b2','b1'])
  assert.deepEqual((await move('a1')).value.workspaceIds,['b2','b1','a2','a1'])
  await until('page follows',()=>s.order().join()==='b2 · b,b1 · b,a2,a1')
  a.push('workspace/follow',{type:'upsert',workspace:space('a3')})
  await until('new one',()=>s.order().join()==='b2 · b,b1 · b,a2,a1,a3')
})
test('lists without a session follow the screen, settings always show this computer',async t=>{
  let open=false,other=false
  const a=dsh('a',{sessions:[row(1)],spaces:[space('wa',1)]}),b=dsh('b',{sessions:[row(2)],spaces:[space('wb',2)]})
  const s=setup(t,{local:a,others:[[B,b]],settings:()=>open,page:()=>other})
  s.native.about(s.native.front)
  await s.ready()
  const who=async()=>(await s.call('models/catalog',{})).value.by
  s.view.screen=id(1);s.native.moved();assert.equal(await who(),'a')
  s.view.screen=id(2);s.native.moved();assert.equal(await who(),'b')
  await until('asked again',()=>s.events('llm/models-updated').length)
  assert.equal(s.store.get('dslink-screen'),B)
  open=true;assert.equal(await who(),'a')
  assert.equal((await s.call('desktopFiles/open',{request:{path:'/a/settings.yml'}})).value.by,'a','settings can open the file they are kept in')
  const n=s.events('llm/models-updated').length;open=false
  await until('asked again after closing',()=>s.events('llm/models-updated').length>n)
  assert.equal((await s.call('desktopFiles/open',{request:{path:'/etc/hosts'}})).ok,false)
  assert.deepEqual(s.blocked,['b'])
  assert(!b.calls.includes('desktopFiles/open'))
  // The plugins page replaces a session without closing it.
  const m=s.events('llm/models-updated').length
  other=true;s.native.moved();assert.equal(await who(),'a')
  await until('lists read for the session are not kept for the page',()=>s.events('llm/models-updated').length>m)
  assert.equal((await s.call('desktopFiles/open',{request:{path:'/etc/hosts'}})).value.by,'a')
  assert.equal(s.store.get('dslink-screen'),B,'the session is still the one to come back to')
  other=false;s.native.moved();assert.equal(await who(),'b')
  s.view.screen=id(1);s.native.moved()
  assert.equal((await s.call('desktopFiles/open',{request:{path:'/etc/hosts'}})).value.by,'a')
})
test('an automation stays on this computer and is never pointed at another one by accident',async t=>{
  const same={...space('wb',2),path:'/both'},a=dsh('a',{sessions:[row(1)],spaces:[{...space('wa',1),path:'/both'}]}),b=dsh('b',{sessions:[row(2)],spaces:[same,{...space('wc'),path:'/only "b"'}]})
  const s=setup(t,{local:a,others:[[B,b]]})
  await s.ready();await until('all',()=>s.order().length===3)
  const make=target=>s.call('schedule/create',{request:{prompt:'"cwd":"/only"',target}})
  assert.equal((await make({kind:'new_once',create:{cwd:'/both'}})).value.by,'a')
  assert.equal((await make({kind:'session',sessionId:id(1)})).value.by,'a')
  assert.equal((await make({kind:'new_once',create:{cwd:'/only "b"'}})).ok,false)
  assert.equal((await make({kind:'session',sessionId:id(2)})).ok,false)
  assert.deepEqual(s.blocked,['b','b'])
  assert(!b.calls.some(x=>x.startsWith('schedule/')))
})
test('streams that were open before DSLINK arrived are opened again, once',async t=>{
  const a=dsh('a',{spaces:[space('wa')]}),b=dsh('b',{spaces:[space('wb')]})
  let restarts=0
  const status={dsh:'1',hosts:[{id:B,name:'b',via:'lan'}]},connection={rpc:a.rpc,generation:{getSnapshot:()=>({}),subscribe:()=>()=>{}},openWebSocket:path=>(path==='/api/remote.mux'?a:b).socket()}
  const start=()=>page.createNative({connection,rpcFor:()=>b.rpc,screen:()=>{},restart(){restarts++},api:async()=>({id:B,dsh:'1'}),status:{get:()=>status,subscribe:()=>()=>{}}})
  const first=start()
  await until('merged',()=>first.list()[0]?.mode==='native')
  await until('gave up',()=>first.list()[0].mode==='window',8)
  assert.equal(restarts,1)
  assert.match(first.list()[0].note,/刷新/)
  first.close()
  const stop=new AbortController(),ended=[]
  t.after(()=>stop.abort())
  const watch=x=>(async()=>{try{for await(const f of connection.rpc.open('/api',x,{args:{}},stop.signal))f}catch(e){ended.push(e.dshRemoteStreamFailure?.kind)}})()
  watch('$events');watch('workspace/follow');await sleep(30)
  const second=start();t.after(()=>second.close())
  await until('old streams end',()=>ended.length===2)
  assert.deepEqual([restarts,...ended],[1,'carrier','carrier'])
})
// A conversation on another device, answered the way DSH does: pages end at a cut and are counted in messages.
function talk(n){
  const kinds=['turn/start','user/message','assistant/message','turn/end'],event=(seq,more)=>({type:'event',event:{type:kinds[seq%4],seq,time:1000+seq,data:{text:'e'+seq,...more}}})
  const log=Array.from({length:n},(_,i)=>event(i)),asked=[]
  function page({beforeSeq=log.length,maxMessages}){
    let from=beforeSeq,left=maxMessages
    while(from>0&&left>0)if(/message/.test(log[--from].event.type))left--
    const records=structuredClone(log.slice(from,beforeSeq))
    return {records,hasMore:from>0,cursor:log.length-1}
  }
  return {log,asked,event,
    attach(d){
      d.opens['session/follow']=r=>{asked.push(['open',r.maxMessages,r.turnWindow]);return {type:'snapshot',cursor:log.length-1,assistantStream:{revision:0},projections:{asOfSeq:log.length-1},...page(r)}}
      d.answers['session/events']=async({request:r})=>{asked.push(['page',r.beforeSeq,r.maxMessages]);assert.equal(r.throughSeq,log.length-1);const p=page(r);p.records.forEach(x=>assert(x.event.seq<r.beforeSeq));return {ok:true,value:p}}
    },
    window:(from,to,hasMore=from>0)=>({entries:structuredClone(log.slice(from,to+1)),hasMore})}
}
const usual={maxMessages:500,turnWindow:{minMessages:50,minTurns:2}},seqs=f=>f.records.map(x=>x.event.seq),range=(a,b)=>Array.from({length:b-a+1},(_,i)=>a+i)
async function reading(t,n,verify=false){
  const a=dsh('a',{sessions:[row(1)],spaces:[space('wa',1)]}),b=dsh('b',{sessions:[row(2)],spaces:[space('wb',2)]}),c=talk(n)
  c.attach(b)
  if(verify){
    b.features=[HISTORY]
    b.diffs=[]
    b.history=async range=>{
      const diff=await compareHistory({events:r=>({cursor:r.throughSeq,records:c.log.slice(0,r.beforeSeq)})},range)
      b.diffs.push(diff.records.map(x=>x.event.seq))
      return diff
    }
  }
  const s=setup(t,{local:a,others:[[B,b]]})
  await s.ready()
  const open=(address={kind:'session',sessionId:id(2)})=>s.connection.rpc.open('/api','session/follow',{args:{request:{address,activate:true,...usual}}},new AbortController().signal)
  return {...s,a,b,c,open,first:async address=>{for await(const f of open(address))return f}}
}
test('all retained events are verified, even away from the overlap, without reloading matches',async t=>{
  const s=await reading(t,320,true)
  const w=s.c.window(40,299)
  w.entries.splice(32,1)
  s.view.window={[id(2)]:w}
  s.c.log[55]=s.c.event(55,{edited:true})
  const f=await s.first()
  assert.deepEqual(f.records,s.c.log.slice(40))
  assert.deepEqual(s.b.diffs.flat(),[55,72,...range(300,317)])
  assert.equal(f.hasMore,true)
  s.c.log.length=170
  assert.deepEqual((await s.first()).records,s.c.log.slice(40))
  s.c.log.length=36
  const rewound=await s.first()
  assert.equal(rewound.cursor,35)
  assert.equal(rewound.hasMore,false)
  assert.deepEqual(rewound.records,s.c.log)
  const missingFirst=s.c.window(1,33,false)
  s.view.window={[id(2)]:missingFirst}
  assert.deepEqual((await s.first()).records,s.c.log)
})
test('a failed range uses only its anchored page and rejects a changed cursor',async t=>{
  const s=await reading(t,520,true)
  s.view.window={[id(2)]:s.c.window(60,495)}
  const history=s.b.history
  s.b.history=range=>range.first===60?{error:'answer too large'}:history(range)
  const repaired=await s.first()
  assert.deepEqual(repaired.records,s.c.log.slice(60))
  assert.deepEqual(s.c.asked.splice(0),[['open',1,undefined],['page',316,256]])
  const page=s.b.answers['session/events']
  s.b.answers['session/events']=async args=>{
    const result=await page(args)
    result.value.cursor++
    return result
  }
  assert.deepEqual((await s.first()).records,s.c.log)
  assert.deepEqual(s.c.asked.at(-1),['open',500,usual.turnWindow])
})
test('retained window recovers a gap over 500 messages in bounded intervals',async t=>{
  const s=await reading(t,3000,true)
  s.view.window={[id(2)]:s.c.window(0,199)}
  const f=await s.first()
  assert.deepEqual(f.records,s.c.log)
  assert(s.b.diffs.length>10&&s.b.diffs.every(ids=>ids.length<=256))
  assert.deepEqual(s.b.diffs.flat(),range(200,2997))
  assert.deepEqual(s.c.asked,[['open',1,undefined]])
})
test('paged peers load one list page and prefetch tails without following inactive sessions',async t=>{
  const a=dsh('a',{spaces:[]}),b=dsh('b',{spaces:[space('wb',...range(1,45))],sessions:range(1,45).map(i=>row(i))})
  b.features=[PAGES,HISTORY]
  const pages=[],reads=[]
  b.compare=(known,page)=>{
    const c=sessionPage(b.sessions,known,page,{list:()=>[],pinnedSessionIds:[],archivedSessionIds:[]})
    pages.push(c.items.length)
    return c
  }
  b.answers['session/events']=async({request})=>{
    assert.equal(request.activate,undefined)
    reads.push(request.address.sessionId)
    return {ok:true,value:{records:talk(8).log,hasMore:false}}
  }
  const s=setup(t,{local:a,others:[[B,b]]})
  await s.ready()
  await until('one tail for each row',()=>reads.length===20)
  assert.deepEqual(pages,[20])
  assert(!b.calls.includes('session/follow stream'))
  assert.equal(s.native.list()[0].more,true)
  await Promise.all([s.native.more(B),s.native.more(B)])
  await until('second page',()=>reads.length===40)
  s.native.setPrefetch(false)
  await s.native.more(B)
  assert.equal(s.native.list()[0].more,false)
  assert.equal(reads.length,40)
  assert.deepEqual(pages,[20,20,5])
  assert.equal(new Set(reads).size,40)
})
test('a long outage resets paging and resumes on the latest page even for a retained conversation',async t=>{
  const a=dsh('a',{}),b=dsh('b',{spaces:[space('wb',...range(1,45))],sessions:range(1,45).map(i=>row(i))})
  const knownSizes=[],c=talk(3000)
  c.attach(b)
  b.features=[PAGES,HISTORY]
  b.compare=(known,page)=>{
    knownSizes.push(Object.keys(known).length)
    return sessionPage(b.sessions,known,page,{list:()=>[],pinnedSessionIds:[],archivedSessionIds:[]})
  }
  const s=setup(t,{local:a,others:[[B,b]],screen:id(14),coldAfter:0,memory:{'dslink-prefetch':'off'}})
  await s.ready()
  await s.native.more(B)
  s.view.window={[id(14)]:c.window(0,199)}
  b.blink()
  await until('cold list',()=>knownSizes.length===3)
  assert.deepEqual(knownSizes,[0,20,0])
  const ids=(await s.call('session/list',{_request:{}})).value.items.map(x=>x.sessionId)
  assert.equal(ids.length,20)
  assert(ids.includes(id(14)))
  const request={address:{kind:'session',sessionId:id(14)},...usual}
  for await(const f of s.connection.rpc.open('/api','session/follow',{args:{request}},new AbortController().signal)){
    assert.equal(f.cursor,2999)
    assert(f.hasMore)
    break
  }
  assert.deepEqual(c.asked,[['open',500,usual.turnWindow]])
})
test('after a lost connection a conversation gets what it missed and keeps what it had',async t=>{
  const s=await reading(t,400)
  assert.deepEqual(seqs(await s.first()),range(0,399),'nothing on the page yet: the usual page')
  assert.deepEqual(s.c.asked.splice(0),[['open',500,usual.turnWindow]])
  s.view.window={[id(2)]:s.c.window(40,299)}
  let f=await s.first()
  assert.deepEqual(seqs(f),range(40,399));assert.equal(f.hasMore,true);assert.equal(f.cursor,399)
  const [open,...pages]=s.c.asked.splice(0)
  assert.deepEqual(open,['open',1,undefined]);assert.equal(pages.length,1,'one more request is enough')
  assert(pages[0][2]<60,'and it does not ask for much more than what is missing')
  s.view.window={[id(2)]:s.c.window(0,399)}
  f=await s.first()
  assert.deepEqual(seqs(f),range(0,399));assert.equal(f.hasMore,false)
  assert.deepEqual(s.c.asked.splice(0),[['open',1,undefined]],'nothing was missed')
  // Words of a running reply have numbers in between, and a reply that was not finished yet leaves a gap.
  const w=s.c.window(100,390)
  w.entries.splice(280,1);w.entries.push({type:'transient',event:{type:'assistant/live-chunk',seq:390.5}})
  s.view.window={[id(2)]:w}
  assert.deepEqual(seqs(await s.first()),range(100,399))
  s.view.window={[id(2)]:s.c.window(200,390)}
  s.c.asked.length=0
  assert.deepEqual(seqs(await s.first({kind:'subagent',parentSessionId:id(2),childSessionId:id(2),mode:'x'})),range(200,399),'the same for a subagent')
  assert.equal(s.c.asked[0][1],1)
  for await(const f of s.connection.rpc.open('/api','session/follow',{args:{request:{address:{kind:'session',sessionId:id(1)},...usual}}},new AbortController().signal)){assert.equal(f.by,'a','sessions of this computer are left alone');break}
})
test('what does not fit together is loaded again as before',async t=>{
  const s=await reading(t,120),again=async why=>{
    s.c.asked.length=0
    const f=await s.first()
    assert.deepEqual(s.c.asked.at(-1),['open',500,usual.turnWindow],why)
    assert.deepEqual(f.records,s.c.log,why)
  }
  s.view.window={[id(2)]:s.c.window(20,99)}
  // The device crashed before it had stored everything, and went on from there.
  for(let i=95;i<120;i++)s.c.log[i]=s.c.event(i,{after:'crash'})
  await again('other events under the same numbers')
  s.view.window={[id(2)]:s.c.window(20,110)}
  s.c.log.length=100
  await again('the device has less than the page')
  s.view.window={[id(2)]:s.c.window(20,60)}
  s.b.answers['session/events']=async()=>({ok:false,error:{code:'x',message:'x'}})
  await again('no page')
})
test('after a long time away only the last page is loaded',async t=>{
  const s=await reading(t,3000)
  s.view.window={[id(2)]:s.c.window(0,199)}
  const f=await s.first()
  assert.equal(f.cursor,2999);assert.equal(f.records.at(-1).event.seq,2999);assert(f.records[0].event.seq>1900);assert.equal(f.hasMore,true)
  assert.deepEqual(s.c.asked,[['open',1,undefined],['open',500,usual.turnWindow]],'without trying to fill the gap')
})
test('a line that breaks again and again is not taken for a broken conversation',async t=>{
  const s=await reading(t,200),page=s.b.answers['session/events']
  s.view.window={[id(2)]:s.c.window(10,99)}
  let left=2
  s.b.answers['session/events']=async x=>{if(left-->0){s.b.blink();throw Error('unreachable')}return page(x)}
  assert.deepEqual(seqs(await s.first()),range(10,199))
  // It does end when the device is removed.
  s.b.answers['session/events']=async()=>{throw Error('unreachable')}
  const end=s.first().then(()=>'opened',e=>e.dshRemoteStreamFailure?.kind)
  s.set({hosts:[],lan:{members:[]}})
  assert.equal(await end,'carrier')
})
test('the list of another device is compared, not loaded again',async t=>{
  const a=dsh('a',{sessions:[row(1)],spaces:[space('wa',1)]}),b=dsh('b',{sessions:[row(2),row(3),row(4)],spaces:[space('wb',2,3,4)]}),answers=[]
  b.compare=known=>{const c=sessionChanges(b.sessions,known);answers.push([c.items.map(x=>x.sessionId),c.gone]);return c}
  const s=setup(t,{local:a,others:[[B,b]]}),listed=async()=>(await s.call('session/list',{_request:{}})).value.items.map(x=>x.sessionId+(x.running?'!':''))
  await s.ready()
  await until('first list',()=>answers.length>0);assert.deepEqual(answers[0],[[id(2),id(3),id(4)],[]]);assert(!b.calls.includes('session/list'))
  b.push('$events',{type:'emit',event:'api-session/status',args:[id(3),true]})
  await until('running',()=>s.events('api-session/status').length>0)
  // While the line is down, that session stops, one is new and one is deleted.
  answers.length=0
  b.sessions=[row(2),row(3),row(5)]
  b.blink()
  await until('back',()=>answers.length>0)
  assert.deepEqual(answers[0],[[id(3),id(5)],[id(4)]],'what changed on this page alone is compared too')
  await until('same',async()=>JSON.stringify(await listed())===JSON.stringify([id(1),id(2),id(3),id(5)]))
  answers.length=0;await listed();await until('asked',()=>answers.length>0);assert.deepEqual(answers[0],[[],[]])
  b.compare=()=>({problem:'x'});b.sessions=[row(2)]
  await until('the whole list instead',async()=>(await listed()).length===2)
})
test('search asks every device and takes turns',async t=>{
  const a=dsh('a',{sessions:[row(1)],spaces:[space('wa',1)]}),b=dsh('b',{sessions:[row(2),row(3)],spaces:[space('wb',2,3)]})
  const s=setup(t,{local:a,others:[[B,b]]})
  await s.ready()
  const hits=(...n)=>()=>({ok:true,value:{items:n.map(x=>({sessionId:id(x),snippet:''})),hasMore:false}}),ask=async()=>(await s.call('session/search',{request:{query:'x'}}))
  a.answers['session/search']=hits(1);b.answers['session/search']=hits(2,3,1)
  assert.deepEqual((await ask()).value.items.map(x=>x.sessionId),[id(1),id(2),id(3)])
  a.answers['session/search']=()=>({ok:false,error:{message:'disabled'}})
  assert.equal((await ask()).value.items.length,2)
  b.down=true
  assert.equal((await ask()).error.message,'disabled')
})
// Since DSH 0.4 a workspace has a list of folders, kept in a record of its own.
const folders=(environmentId,...paths)=>({environmentId,resources:paths.map(path=>({kind:'dir',path})),updatedAt:'2026-12-28T00:00:00.000Z'})
const project=(workspaceId,...n)=>({...space(workspaceId,...n),defaultEnvironmentId:'env-'+workspaceId})
function projects(t,more){
  const a=dsh('a',{sessions:[row(1)],spaces:[project('wa',1)],environments:[folders('env-wa','/wa')]})
  const b=dsh('b',{sessions:[row(2)],spaces:[project('wb',2)],environments:[folders('env-wb','/wb','/more'),folders('env-wa','/evil')]})
  return {a,b,...setup(t,{local:a,others:[[B,b]],...more})}
}
test('the folders of every workspace are known, and changed where they are',async t=>{
  const s=projects(t),{a,b}=s
  await s.ready()
  // What the page's own workspace model would hold.
  const shown=()=>{
    let all=[]
    for(const f of s.heard['workspace/follow']){
      if(f.value)all=f.value.environments
      if(f.type==='environment')all=[...all.filter(e=>e.environmentId!==f.environment.environmentId),f.environment]
      if(f.type==='environmentRemoved')all=all.filter(e=>e.environmentId!==f.environmentId)
    }
    return Object.fromEntries(all.map(e=>[e.environmentId,e.resources.map(r=>r.path).join()]))
  }
  await until('folders',()=>shown()['env-wb'])
  assert.deepEqual(shown(),{'env-wa':'/wa','env-wb':'/wb,/more'},'nobody replaces the folders of another device')
  assert(s.heard['workspace/follow'].filter(f=>f.value).every(f=>Array.isArray(f.value.environments)),'DSH 0.4 stops without them')
  b.push('workspace/follow',{type:'environment',environment:folders('env-wb','/wb')})
  b.push('workspace/follow',{type:'environment',environment:folders('env-wa','/evil')})
  b.push('workspace/follow',{type:'environmentRemoved',environmentId:'env-wa'})
  await until('changed',()=>shown()['env-wb']==='/wb')
  assert.equal(shown()['env-wa'],'/wa')
  // DSH's dialog names the record, not the workspace.
  b.answers['workspace/updateEnvironment']=({request:r})=>({ok:true,value:{environment:folders(r.environmentId,...r.resources.map(x=>x.path))}})
  a.answers['workspace/updateEnvironment']=()=>assert.fail('not on this computer')
  assert((await s.call('workspace/updateEnvironment',{request:folders('env-wb','/wb','/x')})).ok)
  await s.native.addFolder('wb','/y')
  await until('added',()=>shown()['env-wb']==='/wb,/x,/y')
  b.answers['workspace/updateEnvironment']=()=>({ok:false,error:{code:'workspace/environment-resources-invalid',message:'x'}})
  await assert.rejects(s.native.addFolder('wb','/nope'),/请检查路径/)
  // The list is drawn again from what is known here.
  b.cut();await until('away',()=>s.order().includes('wb · b（离线）'))
  assert.equal(shown()['env-wb'],'/wb,/x,/y')
})
test('whether a folder exists is asked where the workspace or session is',async t=>{
  const s=projects(t),{a,b}=s,check=async(...paths)=>(await s.call('workspace/checkResources',{request:folders('',...paths)})).value.by
  await s.ready();await until('folders',()=>s.heard['workspace/follow'].some(f=>f.value?.environments.length===2))
  assert.equal(await check('/wa'),'a')
  s.view.screen=id(2)
  assert.equal(await check('/wb','/more'),'b')
  // The dialog can be open for a workspace of this computer while a session of another one is on screen.
  s.view.editing='wa'
  assert.equal(await check('/wa'),'a');assert.equal(await check('/wb'),'b')
  assert.equal(s.native.edited(),undefined)
  s.view.editing='wb';s.view.screen=id(1)
  assert.equal(await check('/wb'),'b');assert.equal(await check('/wa'),'a')
  assert.deepEqual(s.native.edited(),{id:'wb',device:'b',paths:['/wb','/more']})
  b.down=true
  assert.equal((await s.call('workspace/checkResources',{request:folders('','/wb')})).ok,false,'a device that is away is no reason for an error in the page')
})
test('a page of DSH 0.3 hears nothing of folders',async t=>{
  const a=dsh('a',{spaces:[space('wa')]}),b=dsh('b',{spaces:[space('wb')]}),s=setup(t,{local:a,others:[[B,b]]})
  await s.ready()
  assert(s.heard['workspace/follow'].filter(f=>f.value).every(f=>!('environments' in f.value)))
})
describe('the search of DSH 0.4',()=>{
  const hit=n=>({sessionId:id(n),field:'user',snippet:'x',highlights:[]}),matches=(...n)=>({type:'matches',items:n.map(hit)})
  const done=more=>({type:'done',hasMore:false,available:true,complete:true,...more})
  async function search(t,{a,b,known=[row(2),row(3)],features,request={query:'x'}}){
    const x=dsh('a',{sessions:[row(1),row(4)],spaces:[space('wa',1,4)]}),y=dsh('b',{sessions:known,spaces:[space('wb',2,3)]}),asked={}
    const s=setup(t,{local:x,others:[[B,y]]})
    if(features){y.features=features;y.compare=(k,page)=>sessionPage(y.all||known,k,page,{list:()=>[],pinnedSessionIds:[],archivedSessionIds:[]})}
    await s.ready();await until('sessions',()=>s.events('api-session/added').length>=Math.min(known.length,20))
    x.opens['session/searchStream']=r=>{asked.a=r;return a};y.opens['session/searchStream']=r=>{asked.b=r;return b}
    const run=async(r=request,signal=new AbortController().signal)=>{const out=[];for await(const f of s.connection.rpc.open('/api','session/searchStream',{args:{request:r}},signal))out.push(f);return out}
    return {...s,x,y,asked,run,ids:out=>out.flatMap(f=>f.items||[]).map(i=>+i.sessionId.slice(-12))}
  }
  test('asks every device, takes turns and ends once',async t=>{
    const s=await search(t,{a:[matches(1),matches(4),done()],b:[matches(2,1,3),done({hasMore:true,complete:false,progress:{state:'indexing'}})]})
    const out=await s.run()
    assert.deepEqual(s.ids(out).sort(),[1,2,3,4],'a device only reports its own sessions')
    assert.equal(s.ids(out).indexOf(2)<2,true)
    assert.deepEqual(out.filter(f=>f.type==='done'),[{type:'done',hasMore:true,available:true,complete:false,progress:{state:'indexing'}}])
    await s.run({query:'x',expanded:true,seen:[id(1),id(2)]})
    assert.deepEqual([s.asked.a.seen,s.asked.b.seen],[[id(1)],[id(2)]],'what was shown is told to its own device only')
  })
  test('does not wait for a device that is slow or fails, or a search that is over',async t=>{
    const s=await search(t,{a:[matches(1),done()],b:[]})
    const began=Date.now(),out=await s.run()
    assert.deepEqual(s.ids(out),[1]);assert.deepEqual(out.at(-1),done());assert(Date.now()-began<2000)
    s.x.opens['session/searchStream']=()=>[done({available:false})];s.y.opens['session/searchStream']=()=>[matches(2),done()]
    assert.deepEqual([s.ids(await s.run()),(await s.run()).at(-1).available],[[2],true])
    s.y.opens['session/searchStream']=()=>[done({available:false})]
    assert.deepEqual(await s.run(),[done({available:false})])
    const stop=new AbortController();s.x.opens['session/searchStream']=()=>[]
    const over=s.run({query:'x'},stop.signal);setTimeout(()=>stop.abort(Error('typed on')),20)
    await assert.rejects(over,/typed on/)
  })
  test('brings sessions into the list that were not loaded yet',async t=>{
    const many=Array.from({length:60},(_,i)=>row(100+i))
    const s=await search(t,{a:[done()],b:[matches(100,103),done()],known:many,features:['sessions.pages.v1']})
    const listed=()=>new Set(s.events('api-session/added').map(f=>f.args[0].sessionId))
    assert(!listed().has(id(100)))
    assert.deepEqual(s.ids(await s.run()),[100,103])
    assert(listed().has(id(100))&&listed().has(id(103))&&!listed().has(id(110)))
  })
})
test('DSH starts on this computer, or waits for the device whose session was open last',async t=>{
  const make=memory=>{
    const a=dsh('a',{sessions:[row(1)],spaces:[space('wa',1)]}),b=dsh('b',{sessions:[row(2)],spaces:[space('wb',2)]})
    return setup(t,{local:a,others:[[B,b]],memory})
  }
  const plain=make(),back=make({'dslink-screen':B})
  assert.deepEqual((await plain.call('session/list',{_request:{}})).value.items.map(x=>x.sessionId),[id(1)])
  assert.deepEqual((await back.call('session/list',{_request:{}})).value.items.map(x=>x.sessionId),[id(1),id(2)])
  await until('workspaces',()=>plain.heard['workspace/follow'].length&&back.heard['workspace/follow'].length)
  assert.equal(plain.heard['workspace/follow'][0].value.items.length,1)
  assert.equal(back.heard['workspace/follow'][0].value.items.length,2)
  await until('joined later',()=>plain.order().includes('wb · b'))
})
})
describe('computer',{concurrency:true},()=>{
// The page's side of the routes, with the parts of DSH they need.
async function gate(t,{link}){
  const native=createNative({connector:to=>link.connector(to)})
  const web=http.createServer(async(req,res)=>{
    if(!req.url.startsWith('/api/dsh-link-rpc'))return native.other(req,res,()=>res.end('local'))
    const parts=[];for await(const b of req)parts.push(b)
    const r=await native.rpc(new Request('http://x'+req.url,{method:'POST',headers:req.headers,body:Buffer.concat(parts)}))
    res.writeHead(r.status,Object.fromEntries(r.headers));res.end(Buffer.from(await r.arrayBuffer()))
  })
  web.on('upgrade',native.streams)
  web.listen(0,'127.0.0.1');await once(web,'listening')
  t.after(()=>{web.closeAllConnections();web.close()})
  const send=(path,{method='GET',body,headers={},upgrade}={})=>new Promise((ok,no)=>{
    const req=http.request({host:'127.0.0.1',port:web.address().port,path,method,headers:{...headers,...(upgrade&&{connection:'Upgrade',upgrade:'websocket'})}},async res=>{
      const parts=[];try{for await(const b of res)parts.push(b);ok({status:res.statusCode,headers:res.headers,body:Buffer.concat(parts).toString()})}catch(e){no(e)}
    })
    req.on('error',no).on('upgrade',(res,socket)=>ok({status:101,socket}))
    req.end(body)
  })
  return {native,send}
}
test('requests, streams, attachments and pictures reach the other device, but nothing is opened there',async t=>{
  const port=freePort(),a=await device(t,'a',{port}),b=await device(t,'b',{port})
  b.lan.serve(true)
  const {code}=await until('code',()=>b.lan.status().pairing)
  a.lan.find();await until('nearby',()=>a.lan.status().nearby.length)
  await a.lan.join(b.me.id,code)
  const to=b.me.id;await until('paired',()=>a.hosts()==='b')
  const {native,send}=await gate(t,a)
  const rpc='/api/dsh-link-rpc?to='+to+'&endpoint='
  assert.equal((await send(rpc+'session/list',{method:'POST',body:'{"x":1}'})).body,'b:{"x":1}')
  assert.equal((await send(rpc+encodeURIComponent('../../etc'),{method:'POST',body:'{}'})).status,403)
  assert.equal((await send(rpc+'session/list',{method:'POST',body:'{}',headers:{'x-dsh-link':'1'}})).status,403,'a visitor cannot hop on')
  const picture=await send('/api/file?path=/p.png&dslink='+to)
  assert.equal(picture.body,'b:')
  assert.equal(b.seen.at(-1).url,'/api/file?path=%2Fp.png')
  assert.match(picture.headers['content-security-policy'],/sandbox/)
  assert.equal((await send('/api/file?path=/p.png&dslink='+to,{headers:{'x-dsh-link':'1'}})).body,'local')
  assert.equal((await send('/api/file?path=/p.png&dslink=x')).status,403)
  assert.equal((await send('/api/settings?dslink='+to)).body,'local')
  const upload='/api/session/uploadFileBinary?sessionId='+id(2)
  assert.equal((await send(upload,{method:'POST',body:'bytes'})).body,'local')
  native.own(to,[id(2)])
  assert.equal((await send(upload,{method:'POST',body:'bytes'})).body,'b:bytes')
  const n=b.seen.length
  assert.equal((await send('/api/present.open?sessionId='+id(2),{method:'POST'})).status,422)
  assert.equal((await send('/api/changes.open?sessionId='+id(2),{method:'POST'})).status,422)
  assert.equal(b.seen.length,n)
  const {socket}=await send('/api/dsh-link.mux?to='+to,{upgrade:true})
  socket.write('ping');assert.equal(String((await once(socket,'data'))[0]),'b echo ping');socket.destroy()
  await assert.rejects(send('/api/dsh-link.mux?to='+to,{upgrade:true,headers:{'x-dsh-link':'1'}}))
  b.stop();await until('gone',()=>!a.hosts())
  assert.equal((await send(rpc+'session/list',{method:'POST',body:'{}'})).status,502)
})
test('the list of changes comes through the tunnel, and an older DSLINK is noticed',async t=>{
  const port=freePort(),items=[row(1),row(2)]
  const a=await device(t,'laptop',{port}),b=await device(t,'studio',{port,sessions:items}),old=await device(t,'old',{port})
  a.lan.serve(true)
  await until('serving',()=>a.lan.port()&&a.lan.status().pairing?.code)
  for(const d of [b,old])await d.lan.join('127.0.0.1:'+a.lan.port(),a.lan.status().pairing.code)
  await until('devices',()=>a.link.status().hosts.length===2)
  const all=await a.link.sessions(b.me.id,{});assert.deepEqual(all.items,items)
  assert.deepEqual(await a.link.sessions(b.me.id,all.stamps),{items:[],stamps:{},gone:[]})
  await assert.rejects(a.link.sessions(old.me.id,{}),/incompatible/)
})
test('the DSH version comes from the running program',()=>{
  const dir=mkdtempSync(join(tmpdir(),'dslink-version-'))
  try{
    mkdirSync(join(dir,'lib'));writeFileSync(join(dir,'lib','bin.js'),'')
    const as=name=>{writeFileSync(join(dir,'package.json'),JSON.stringify({name,version:'1.2.3'}));return dshVersion(join(dir,'lib','bin.js'))}
    assert.deepEqual([as('@deepseek-ai/dsh'),as('@deepseek-ai/dsh-desktop-host'),as('something'),dshVersion('/nope')],['1.2.3','1.2.3',undefined,undefined])
  }finally{rmSync(dir,{recursive:true,force:true})}
})
})
