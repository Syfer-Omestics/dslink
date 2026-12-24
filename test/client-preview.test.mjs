// What the preview tab, the owner's card and the settings do with what they are told. The browser's part is in
// plugin/client.preview.js as it ships. A few lines stand in for React, so the tests need nothing installed.
import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
function stage(){
  const places=new Map();let at,root,tree,drawing=false,again=false,after=[]
  const hook=make=>at.hooks[at.n++]??=make(),same=(a,b)=>a&&b&&a.every((x,i)=>x===b[i])
  const R={
    Fragment:'fragment',createElement:(type,props,...children)=>({type,props:props||{},children}),
    useRef:v=>hook(()=>({current:v})),
    useState(v){const c=hook(()=>{const c={v,set(x){if(x!==c.v){c.v=x;draw()}}};return c});return [c.v,c.set]},
    useEffect(run,deps){const c=hook(()=>({}));if(!same(c.deps,deps))after.push(()=>{c.off?.();c.off=run()});c.deps=deps},
    useSyncExternalStore(subscribe,get){const c=hook(()=>({}));if(c.from!==subscribe)after.push(()=>{c.off?.();c.from=subscribe;c.off=subscribe(draw)});return get()}
  }
  function grow(x,path,seen){
    if(Array.isArray(x))return x.flatMap((y,i)=>grow(y,path+'/'+(y?.props?.key??i),seen))
    if(x===null||x===undefined||typeof x==='boolean')return []
    if(typeof x!=='object')return [String(x)]
    if(typeof x.type!=='function')return [{type:x.type,props:x.props,children:grow(x.children,path+'/'+x.type,seen)}]
    path+='/'+x.type.name
    if(!places.has(path))places.set(path,{hooks:[]})
    seen.add(path);at=places.get(path);at.n=0
    return grow(x.type(x.props),path,seen)
  }
  const leave=path=>{for(const c of places.get(path).hooks)c.off?.();places.delete(path)}
  function draw(){
    if(drawing){again=true;return}
    drawing=true
    do{
      again=false;const seen=new Set();tree=grow(root,'',seen)
      for(const p of [...places.keys()])if(!seen.has(p))leave(p)
      for(const f of after.splice(0))f()
    }while(again)
    drawing=false
  }
  const all=(list=tree)=>list.flatMap(x=>typeof x==='string'?[]:[x,...all(x.children)]),text=x=>typeof x==='string'?x:x.type==='style'?'':x.children.map(text).join('')
  return {R,show(type,props){root=type?R.createElement(type,props):null;draw()},find:type=>all().filter(x=>x.type===type),
    text:()=>tree.map(text).join(' '),words:text,
    button:label=>all().find(x=>x.type==='button'&&text(x)===label),
    press(label){const b=this.button(label);assert(b,'no button '+label+' in: '+this.text());assert(!b.props.disabled,label+' cannot be pressed');b.props.onClick()}}
}
const settle=()=>new Promise(r=>setImmediate(r))
const A={id:'a'.repeat(40),code:'aaaa-1111-0000',name:'Mac'},B={id:'b'.repeat(40),code:'bbbb-2222-0000',name:'Mac'}
function plugin(s){
  let mod;const store=new Map()
  new Function('window','location','localStorage',readFileSync(new URL('../plugin/client.preview.js',import.meta.url),'utf8'))(
    {__ModuleLoader__:{load:m=>{mod=m.factory(()=>s.R)}},addEventListener(){},removeEventListener(){}},
    {protocol:'http:',hostname:'localhost',origin:'http://localhost'},{getItem:k=>store.get(k)??null,setItem:(k,v)=>store.set(k,v)})
  return mod
}
// One tab of a session on another device. `answers` holds what this computer's DSLINK says.
function tab(t,answers={}){
  const s=stage(),mod=plugin(s),calls=[],views={},readers=new Set();let now={preview:{}},home=B,serial=0
  const status={get:()=>now,set(x){now=x;for(const f of [...readers])f()},subscribe(f){readers.add(f);return ()=>readers.delete(f)}}
  mod.install({get(){},inject(names,run){
    run({effect(){},contextMenus:{},sidebarRightTabs:{register(){}},sidebarRight:{openTabs:{getSnapshot:()=>[]}},
      slots:{inject:(_,f)=>f(),register:({name},view)=>{views[name]=view}}})
  }},{native:{of:()=>home,subscribe:()=>()=>{},list:()=>devices},status,
    api:async(op,args)=>{calls.push(op.replace('preview.',''));const x=answers[op.replace('preview.','')];return (typeof x==='function'?x(args):x)??(op==='preview.open'?{previewId:'p'+(++serial),state:'waiting'}:{})}})
  const devices=[{...B,preview:true}],end=new AbortController(),navigation={params:{start:true,port:5173,path:'/',device:B.id},revision:1}
  const props={sessionId:'s',useTabInfo:()=>({tab:{contentId:'k',signal:end.signal,actions:{bindCommands(){},openTab(){}},navigation}})}
  t.after(()=>{s.show();end.abort()})
  return {s,calls,status,navigation,end,views,Settings:mod.Settings,moved(x){home=x},open:()=>{s.show(views['sidebar.right.pane.tab'],props);return settle()},shut:()=>s.show(),
    opened:()=>calls.filter(x=>x==='open').length}
}

test('a permission in advance goes to the device that was picked, or to nobody',()=>{
  const s=stage(),{Settings}=plugin(s),sent=[]
  const view=(callers,more)=>s.show(Settings,{info:{serve:true,open:true,callers,...more},act:(op,x)=>sent.push([op,x]),busy:false})
  const pick=id=>s.find('select')[0].props.onChange({target:{value:id}}),picked=()=>s.find('select')[0].props.value,port=v=>s.find('input')[0].props.onChange({target:{value:v}})
  view([A,B]);port('5173')
  assert.equal(picked(),'');assert(s.button('预先允许').props.disabled,'nobody is picked at first')
  const names=s.find('option').map(s.words);assert.equal(new Set(names).size,3);assert(names.includes('Mac（bbbb-2222）'))
  pick(B.id);view([B,A]);assert.equal(picked(),B.id,'the order does not matter')
  view([A]);assert.equal(picked(),'');assert(s.button('预先允许').props.disabled);assert.match(s.text(),/请重新选择/)
  view([A,B]);assert.equal(picked(),'','it has to be picked again');assert.deepEqual(sent,[])
  pick(B.id);assert.doesNotMatch(s.text(),/请重新选择/);s.press('预先允许')
  assert.deepEqual(sent,[['preview.allow',{device:B.id,port:5173}]])
  view([A,B],{rules:[{device:A.id,name:'Mac',code:A.code,port:5173}],visitors:[{id:'v',device:B.id,name:'Mac',code:B.code,port:5174,since:0}]})
  assert.match(s.text(),/Mac（aaaa-1111） · 5173/);assert.match(s.text(),/Mac（bbbb-2222） 正在查看 5174/)
})

test('a click on a link opens one preview, however often the tab is built again',async t=>{
  for(const end of ['取消申请','停止预览','rejected']){
    const ready=end==='停止预览',x=tab(t,{open:()=>({previewId:'p',state:ready?'ready':end==='rejected'?'closed':'waiting',reason:end}),entry:{url:'http://x.localhost:1/#k'}})
    await x.open();assert.equal(x.opened(),1)
    if(end==='rejected')assert.match(x.s.text(),/拒绝了这次预览/)
    else x.s.press(end)
    await settle();x.shut();await x.open();x.shut();await x.open()
    assert.equal(x.opened(),1,end)
    x.navigation.revision++;await x.open();assert.equal(x.opened(),2,'a new click counts')
    if(end!=='rejected'){x.s.press(end);await settle()}
    if(end==='取消申请')continue
    x.s.press(ready?'重新打开':'重新申请');await settle();assert.equal(x.opened(),3,'and so does asking again')
  }
})

test('a click counts for the device it named, and not for a tab that is closed',async t=>{
  const x=tab(t);x.moved(A);await x.open();assert.equal(x.opened(),0)
  x.moved(B);await x.open();assert.equal(x.opened(),0,'it is not made up for later')
  const y=tab(t);y.end.abort();await y.open();assert.equal(y.opened(),0)
})

test('a note that was put away stays away until there is another one',async t=>{
  let problem={kind:'login'};const x=tab(t,{open:{previewId:'p',state:'ready'},status:()=>({previewId:'p',state:'ready',problem}),entry:{url:'http://x.localhost:1/#k'}})
  let n=0;const look=async()=>{x.status.set({preview:{mine:{p:'ready'+(++n)}}});await settle();await settle()}
  await x.open();await look();assert.match(x.s.text(),/要求登录/)
  x.s.press('知道了');assert.doesNotMatch(x.s.text(),/要求登录/)
  const asked=x.calls.length;await look();assert(x.calls.length>asked);assert.doesNotMatch(x.s.text(),/要求登录/)
  problem={kind:'framing'};await look();assert.match(x.s.text(),/限制了嵌入显示/)
  problem=undefined;await look();problem={kind:'login'};await look();assert.match(x.s.text(),/要求登录/)
})

test('a page that is late or cannot be shown is explained, with a way on',async t=>{
  let v={previewId:'p',state:'connecting',slow:true};const x=tab(t,{open:()=>v,entry:{url:'http://x.localhost:1/#k'}})
  await x.open();assert.match(x.s.text(),/还没有返回网页/)
  for(const [reason,words,...buttons] of [['slow',/1 分钟内没有返回网页/,'重试','返回终端'],['framing',/不允许放进其他页面/,'重新申请','打开其他端口']]){
    v={previewId:'p',state:'closed',reason};x.navigation.revision++;await x.open()
    assert.match(x.s.text(),words);for(const b of buttons)assert(x.s.button(b),b)
    assert.equal(x.s.find('iframe').length,0)
  }
})

test('an answer that came too late is not mistaken for a permission',async t=>{
  const x=tab(t,{decide:({allow})=>({preview:{requests:[]},issue:allow?'这个申请已失效':undefined})}),request={id:'r',session:'s',name:'Mac',port:5173,code:A.code}
  x.status.set({preview:{requests:[request]}});x.s.show(x.views['shell.overlay'],{})
  assert.match(x.s.text(),/aaaa-1111/);x.s.press('仅本次允许');await settle()
  assert.match(x.s.text(),/已失效/);x.s.press('知道了');assert.equal(x.s.text(),'')
})
