import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,readFileSync,readdirSync,rmSync,statSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {madeUp,nameBook,serverName,usualName} from '../plugin/names.js'
import {apply} from '../plugin/index.js'
import {safetyCode} from '../plugin/identity.js'
import {validId} from '../server/wire.js'
const temp=t=>{
  const dir=mkdtempSync(join(tmpdir(),'dslink-names-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true,maxRetries:5}))
  return dir
}
const id=n=>String(n).padStart(40,'0')
test('a name is kept, cleaned and can be given back',async t=>{
  const file=join(temp(t),'new','names.json'),book=nameBook(file,'My-Mac')
  assert.deepEqual([book.own(),book.chosen()],['My-Mac',''])
  assert.equal(await book.rename('  工作室\n Mac '),'工作室 Mac')
  assert.equal(nameBook(file,'My-Mac').own(),'工作室 Mac')
  if(process.platform!=='win32')assert.equal(statSync(file).mode&0o777,0o600)
  assert.equal([...await book.rename('长'.repeat(60))].length,40)
  // Choosing the usual name is a choice too.
  await book.rename('My-Mac');assert.equal(book.chosen(),'My-Mac')
  for(const none of ['','  \n',undefined,5]){await book.rename('x');assert.equal(await book.rename(none),'My-Mac')}
})
test('names of other devices are labels of their keys, bounded, and survive a damaged file',async t=>{
  const file=join(temp(t),'names.json'),book=nameBook(file,'x')
  assert.equal(book.learn(id(1),'desk'),true);assert.equal(book.learn(id(1),'desk'),false)
  for(const bad of ['desk','__proto__','constructor',undefined])assert.equal(book.learn(bad,'y'),false)
  assert.equal(book.of('constructor'),undefined)
  book.learn(id(2),'two');book.learn(id(2),'');assert.equal(book.of(id(2)),undefined)
  for(let i=10;i<300;i++)book.learn(id(i),'n'+i)
  await book.settled()
  const again=nameBook(file,'x')
  assert.deepEqual([again.of(id(1)),again.of(id(299))],[undefined,'n299'])
  assert.equal(Object.keys(JSON.parse(readFileSync(file)).known).length,256)
  writeFileSync(file,'{"name":7,"known":{"x":"y","'+id(1)+'":["a"],"'+id(2)+'":"ok"}}')
  assert.deepEqual([nameBook(file,'x').own(),nameBook(file,'x').of(id(1)),nameBook(file,'x').of(id(2))],['x',undefined,'ok'])
  writeFileSync(file,'{')
  assert.equal(nameBook(file,'x').own(),'x')
})
test('the usual name is the computer and who uses it',()=>{
  const none=()=>{throw Error('no such program')},name=o=>usualName({env:{},platform:'linux',host:'gpu-01',user:()=>({username:'sam'}),run:none,...o})
  assert.equal(name(),'gpu-01-sam')
  assert.equal(name({platform:'win32',host:'DESKTOP-1A2B'}),'DESKTOP-1A2B-sam')
  // The host name of a Mac changes with its network, the name in System Settings does not.
  assert.equal(name({platform:'darwin',host:'bogon.lan',run:()=>'Sam’s MacBook Air\n'}),'Sam’s MacBook Air-sam')
  assert.equal(name({platform:'darwin',host:'Sams-Air.local'}),'Sams-Air-sam')
  assert.equal(name({user:none}),'gpu-01');assert.equal(name({user:none,env:{USER:'eve'}}),'gpu-01-eve')
  assert.equal(name({env:{DSH_LINK_NAME:'lab'}}),'lab')
  const long=name({host:'h'.repeat(80),user:()=>({username:'u'.repeat(60)})})
  assert.equal(long,'h'.repeat(23)+'-'+'u'.repeat(16),'the end of a long name still says who')
})
test('a readable name for the server, which the server accepts',()=>{
  const code=safetyCode(id(7)).slice(0,4),name=(...n)=>serverName(n,id(7))
  assert.equal(name("Sam's MacBook Air"),'Sams-MacBook-Air-'+code)
  assert.equal(name('Café_2'),'Cafe_2-'+code)
  assert.equal(name('工作室','DESKTOP-1'),'DESKTOP-1-'+code)
  assert.equal(name('工作室','书房'),undefined)
  for(const odd of ['-x-','__a','x'.repeat(80),'a b'.repeat(20),"'; rm -rf / #",'x\ny'])assert(validId(name(odd)),name(odd))
  assert(madeUp('dslink-0123456789ab',id(7))&&madeUp(name('Desk'),id(7)))
  assert(!madeUp('my-laptop',id(7))&&!madeUp('dslink-lab',id(7)))
})

// The plugin itself in a stand-in for DSH, started on the same settings again and again.
function host(t,dir){
  const routes={},cleanup=[],before=process.env.DSH_LINK_CONFIG,named=process.env.DSH_LINK_NAME
  Object.assign(process.env,{DSH_LINK_CONFIG:join(dir,'config.json'),DSH_LINK_NAME:'My Mac'})
  try{
    apply({
      webServer:{port:9,registerUpgrade:()=>()=>{}},on(){},
      connection:{fetch:{register:r=>{routes[r.path]=r;return ()=>{}}},authentication:{register(){}},createPeer(){}},
      sessionController:{list:async()=>({items:[]})},workspaceRegistry:{list:()=>[]},
      effect(run){cleanup.push(run())}
    })
  }finally{
    for(const [k,v] of [['DSH_LINK_CONFIG',before],['DSH_LINK_NAME',named]])if(v===undefined)delete process.env[k];else process.env[k]=v
  }
  let over=false
  const quit=()=>{if(!over){over=true;for(const f of cleanup)f?.()}}
  t.after(quit)
  return {quit,async call(op,body,headers){
    const r=await routes['/api/dsh-link'].fetch(new Request('http://x/',{method:'POST',headers:{'x-link-action':'1',...headers},body:JSON.stringify({...body,op})}))
    return r.status===200?r.json():r.status
  }}
}
const saved=dir=>JSON.parse(readFileSync(join(dir,'config.json')))
function sharable(t){
  const dir=temp(t)
  // An address where nobody answers.
  writeFileSync(join(dir,'config.json'),JSON.stringify({alias:'hub',address:'127.0.0.1:9',allow:['phone'],pins:{phone:id(1)},share:false}))
  return dir
}
test('sharing that was turned on or off stays that way after a restart',async t=>{
  const dir=sharable(t)
  let d=host(t,dir)
  assert.equal((await d.call('status')).sharing,false)
  const on=await d.call('start')
  assert.deepEqual([on.sharing,on.issue,saved(dir).share],[true,undefined,true])
  assert.deepEqual([saved(dir).allow,saved(dir).pins],[['phone'],{phone:id(1)}],'nothing else changes')
  d.quit();d=host(t,dir)
  const again=await d.call('status')
  assert.deepEqual([again.sharing,again.allow],[true,['phone']],'no second confirmation')
  assert.equal((await d.call('stop')).sharing,false)
  d.quit();d=host(t,dir)
  assert.equal((await d.call('status')).sharing,false)
  // Another server means other devices behind the same names.
  await d.call('start')
  const moved=await d.call('configure',{address:'127.0.0.1:10'})
  assert.deepEqual([moved.issue,moved.sharing,moved.allow,saved(dir).share],[undefined,false,[],false])
})
test('sharing is not turned on when that cannot be written down, and always ends',async t=>{
  const dir=sharable(t),d=host(t,dir)
  await d.call('start')
  rmSync(join(dir,'config.json'))
  const off=await d.call('stop')
  assert.equal(off.sharing,false);assert.match(off.issue,/重启后会再次开启/)
  const on=await d.call('start')
  assert.equal(on.sharing,false);assert.match(on.issue,/没有开启/)
})
test('this computer is renamed by its owner only, and offers a readable name for the server',async t=>{
  const dir=sharable(t)
  let d=host(t,dir)
  const s=await d.call('status')
  assert.deepEqual([s.called,s.usual],['My Mac','My Mac']);assert.match(s.register,/^My-Mac-[A-Z2-9]{4}$/)
  const next=await d.call('rename',{name:'工作室'})
  assert.deepEqual([next.called,next.lan.name,next.issue],['工作室','工作室',undefined])
  assert.equal(next.register,s.register,'a server only takes letters and digits')
  assert.equal(await d.call('rename',{name:'evil'},{'x-dsh-link':'0'.repeat(32)}),403)
  d.quit();d=host(t,dir)
  const again=await d.call('status')
  assert.deepEqual([again.called,again.lan.name],['工作室','工作室'])
  assert.equal((await d.call('rename',{name:''})).called,'My Mac')
  assert(!readdirSync(dir).some(f=>/names\.json\./.test(f)),'no temporary files are left')
})
