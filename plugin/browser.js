// One private browser per remote tab. The debugging pipe is inherited only by
// the child; the peer can send UI gestures, never browser protocol commands.
import {setTimeout as delay} from 'node:timers/promises'
import {spawn} from 'node:child_process'
import {existsSync,mkdtempSync} from 'node:fs'
import {rm} from 'node:fs/promises'
import {randomUUID,createHash} from 'node:crypto'
import {tmpdir} from 'node:os'
import {join,isAbsolute} from 'node:path'

export const BROWSER='browser.tab.v1'
export function executable(){
  const candidates=[
    process.env.DSH_LINK_BROWSER,
    ...process.platform==='darwin'?['Google Chrome','Microsoft Edge','Chromium'].map(n=>'/Applications/'+n+'.app/Contents/MacOS/'+n):
    process.platform==='win32'?[process.env.ProgramFiles,process.env['ProgramFiles(x86)'],process.env.LOCALAPPDATA].filter(Boolean)
      .flatMap(root=>['Google/Chrome/Application/chrome.exe','Microsoft/Edge/Application/msedge.exe','Chromium/Application/chrome.exe'].map(path=>join(root,path))):
    ['/usr/bin/google-chrome','/usr/bin/chromium','/usr/bin/chromium-browser','/usr/bin/microsoft-edge','/snap/bin/chromium']
  ]
  return candidates.find(file=>file&&isAbsolute(file)&&existsSync(file))
}
export function webAddress(value){
  if(typeof value!=='string'||value.length>8192)throw Error('address')
  const u=new URL(value)
  if(!['http:','https:'].includes(u.protocol)||u.username||u.password)throw Error('address')
  return u.href
}
const special={Enter:13,Backspace:8,Tab:9,Escape:27,Delete:46,ArrowUp:38,ArrowDown:40,ArrowLeft:37,ArrowRight:39,Home:36,End:35,PageUp:33,PageDown:34}
const clamp=(x,max)=>Math.max(0,Math.min(max,Math.round(Number(x)||0)))
function launch(file,ended){
  const dir=mkdtempSync(join(tmpdir(),'dslink-web-'))
  const child=spawn(file,['--headless=new','--no-first-run','--no-default-browser-check','--disable-background-networking',
    '--disable-sync','--disable-extensions','--remote-debugging-pipe','--user-data-dir='+dir,'about:blank'],
    {stdio:['ignore','ignore','ignore','pipe','pipe'],windowsHide:true})
  const input=child.stdio[3],output=child.stdio[4],calls=new Map()
  let stopped=false,counter=0,sessionId,tail='',width=960,height=720,last=''
  function close(){
    if(stopped)return
    stopped=true
    ended()
    for(const {reject} of calls.values())reject(Error('closed'))
    calls.clear()
    if(child.exitCode===null&&child.signalCode===null){
      input?.end(JSON.stringify({id:++counter,method:'Browser.close'})+'\0')
      setTimeout(()=>{if(child.exitCode===null&&child.signalCode===null)child.kill('SIGKILL')},2500).unref()
    }
  }
  child.once('error',close).once('close',()=>{
    close()
    rm(dir,{recursive:true,force:true,maxRetries:5,retryDelay:250}).catch(()=>{})
  })
  input?.on('error',close)
  output?.on('error',close).setEncoding('utf8').on('data',chunk=>{
    const frames=(tail+chunk).split('\0')
    tail=frames.pop()
    if(tail.length>8*1024*1024)return close()
    for(const frame of frames){
      let message
      try{message=JSON.parse(frame)}catch{return close()}
      const call=calls.get(message.id)
      if(!call)continue
      calls.delete(message.id)
      if(message.error)call.reject(Error('browser'))
      else call.resolve(message.result)
    }
  })
  function command(method,params={},target=sessionId){
    if(stopped||!input||!output)return Promise.reject(Error('closed'))
    const id=++counter
    return new Promise((resolve,reject)=>{
      const timer=setTimeout(()=>{calls.delete(id);reject(Error('timeout'))},8000)
      calls.set(id,{resolve:x=>{clearTimeout(timer);resolve(x)},reject:e=>{clearTimeout(timer);reject(e)}})
      input.write(JSON.stringify({id,method,params,sessionId:target})+'\0')
    })
  }
  async function navigate(url){
    const r=await command('Page.navigate',{url:webAddress(url)})
    if(r.errorText)throw Error('navigation')
  }
  async function resize(w,h){
    width=Math.max(360,clamp(w,1600));height=Math.max(240,clamp(h,1200))
    await command('Emulation.setDeviceMetricsOverride',{width,height,deviceScaleFactor:1,mobile:false})
  }
  async function open({url,w,h}){
    const target=await command('Target.createTarget',{url:'about:blank'})
    await command('Browser.setDownloadBehavior',{behavior:'deny'})
    const attached=await command('Target.attachToTarget',{targetId:target.targetId,flatten:true})
    sessionId=attached.sessionId
    await command('Page.bringToFront')
    await resize(w,h)
    await navigate(url)
  }
  async function action(m){
    const x=clamp(m.x,width),y=clamp(m.y,height)
    const mouse=(type,params)=>command('Input.dispatchMouseEvent',{type,x,y,...params})
    switch(m.kind){
      case 'go':return navigate(m.url)
      case 'reload':return command('Page.reload')
      case 'back':case 'forward':{
        const h=await command('Page.getNavigationHistory')
        const entry=h.entries[h.currentIndex+(m.kind==='back'?-1:1)]
        if(entry)await command('Page.navigateToHistoryEntry',{entryId:entry.id})
        return
      }
      case 'click':
        await mouse('mouseMoved')
        await mouse('mousePressed',{button:'left',clickCount:1,buttons:1})
        return mouse('mouseReleased',{button:'left',clickCount:1})
      case 'move':return mouse('mouseMoved')
      case 'wheel':return mouse('mouseWheel',{deltaX:Math.sign(m.dx)*clamp(Math.abs(m.dx),3000),deltaY:Math.sign(m.dy)*clamp(Math.abs(m.dy),3000)})
      case 'text':
        if(typeof m.text!=='string'||m.text.length>8192)throw Error('text')
        return command('Input.insertText',{text:m.text})
      case 'key':{
        if(!Object.hasOwn(special,m.key))throw Error('key')
        const key={key:m.key,code:m.key,windowsVirtualKeyCode:special[m.key],modifiers:m.shift?8:0}
        await command('Input.dispatchKeyEvent',{...key,type:'keyDown',...m.key==='Enter'&&{text:'\r'}})
        return command('Input.dispatchKeyEvent',{...key,type:'keyUp'})
      }
      default:throw Error('action')
    }
  }
  async function frame({events,w,h}){
    if(!Array.isArray(events)||events.length>64)throw Error('events')
    if(w!==width||h!==height)await resize(w,h)
    for(const event of events)await action(event)
    // Chromium may briefly detach the previous renderer during navigation.
    // Only retry the read. Never repeat a submitted gesture.
    let data
    for(let attempt=0;;attempt++){
      try{
        data=(await command('Page.captureScreenshot',{format:'jpeg',quality:78,optimizeForSpeed:true})).data
        break
      }catch(e){if(stopped||attempt===3)throw e;await delay(100)}
    }
    const {currentIndex,entries}=await command('Page.getNavigationHistory')
    const hash=createHash('sha256').update(data).digest('hex')
    const changed=hash!==last
    last=hash
    return {width,height,url:entries[currentIndex]?.url,back:currentIndex>0,forward:currentIndex<entries.length-1,...changed&&{data}}
  }
  return {open,frame,close}
}

export function browserHost({find=executable,start=launch,idle=90000}={}){
  const tabs=new Map()
  function release(id){
    const tab=tabs.get(id)
    if(!tab)return
    tabs.delete(id);clearTimeout(tab.timer)
    tab.session.off('close',tab.stop)
    tab.browser.close()
  }
  function hold(tab){
    clearTimeout(tab.timer)
    tab.timer=setTimeout(tab.stop,idle).unref()
  }
  return {
    close(){for(const id of tabs.keys())release(id)},
    async run(visitor,request){
      const session=visitor?.session
      if(!session||session.destroyed||session.closed||!request)return {problem:'offline'}
      if(request.kind==='open'){
        const file=find()
        if(!file)return {problem:'install'}
        if(tabs.size>=6)return {problem:'limit'}
        const id=randomUUID(),stop=()=>release(id)
        try{
          webAddress(request.url)
          const tab={session,stop,browser:start(file,stop)}
          tabs.set(id,tab)
          session.once('close',stop);hold(tab)
          await tab.browser.open(request)
          return tabs.has(id)?{id}:{problem:'offline'}
        }catch{stop();return {problem:'launch'}}
      }
      const tab=tabs.get(request.id)
      if(!tab||tab.session!==session)return {problem:'closed'}
      if(request.kind==='close'){tab.stop();return {closed:true}}
      if(request.kind!=='frame'||tab.busy)return {problem:'busy'}
      tab.busy=true;hold(tab)
      try{return await tab.browser.frame(request)}
      catch{tab.stop();return {problem:'page'}}
      finally{tab.busy=false}
    }
  }
}
