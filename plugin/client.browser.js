// Only pixels and a small vocabulary of gestures cross the tunnel. No remote
// script, document, cookie or debugging connection enters the DSH renderer.
window.__ModuleLoader__.load({id:'dsh-dslink',chunk:'client.browser.js',factory:require=>{
  const R=require('react'),h=R.createElement,{useState:state,useRef:ref,useEffect:effect,useSyncExternalStore:follow}=R
  const ID='dsh-dslink/browser',KIND='dslink-browser'
  let native,api
  const css=`
  .dlb{display:flex;flex-direction:column;min-height:0;height:100%;font-size:13px;position:relative}
  .dlb form{display:flex;gap:5px;align-items:center;padding:9px 10px;border-bottom:1px solid #8883}
  .dlb input,.dlb button{font:inherit;color:inherit;border:0;background:transparent;outline-offset:2px;border-radius:7px;padding:6px}
  .dlb input{background:#8881;flex:1;min-width:0;border:1px solid #8883;padding:7px 10px}
  .dlb button{cursor:pointer;white-space:nowrap}
  .dlb button:hover{background:#8882}
  .dlb button:disabled{opacity:.4;cursor:default}
  .dlb button.dlb-go{background:#3864da;color:white;padding:7px 12px}
  .dlb-screen{flex:1;min-height:0;position:relative;overflow:hidden;background:white}
  .dlb-screen img,.dlb-screen textarea{display:block;position:absolute;inset:0;width:100%;height:100%;box-sizing:border-box;border:0}
  .dlb-screen textarea{opacity:0;resize:none;cursor:default;touch-action:manipulation}
  .dlb-screen:focus-within{outline:1px solid #3864da;outline-offset:-1px}
  .dlb-status{padding:9px 14px;font-size:12px;opacity:.8}
  .dlb-info{margin:32px auto;max-width:370px;padding:0 24px;line-height:1.7}
  .dlb-error{color:#c6633c}
  .dlb-entry{display:flex;gap:14px;align-items:center;width:380px;max-width:100%;min-height:56px;padding:14px 20px;background:transparent;color:inherit;border:1px solid #8884;border-radius:16px;cursor:pointer;text-align:left}
  .dlb-entry:hover{background:#8882}
  .dlb-entry small{display:block;font-size:11px;opacity:.7;margin-top:3px}
  div:has(>[data-dlb-none]){display:none}
  `
  const problems={install:'远端没有找到 Chrome、Edge 或 Chromium。请在远端安装，或设置 DSH_LINK_BROWSER 为浏览器可执行文件的绝对路径。',
    launch:'远端浏览器未能启动，请检查浏览器安装及运行权限。',limit:'远端浏览器标签已达上限，请先关闭其他标签。',
    closed:'远端标签已关闭。重新打开将使用新的临时会话。',page:'远端页面加载失败。请检查地址和远端网络。',offline:'远端连接已断开。未确认的操作不会自动重发。'}
  const keys=new Set(['Enter','Backspace','Tab','Escape','Delete','ArrowUp','ArrowDown','ArrowLeft','ArrowRight','Home','End','PageUp','PageDown'])
  function Body({sessionId,useTabInfo}){
    const {tab}=useTabInfo(),device=native.of(sessionId),to=device?.id
    const peer=follow(native.subscribe,native.list).find(x=>x.id===to)
    const [url,setUrl]=state(''),[error,fail]=state(''),[frame,draw]=state(null),[running,setRunning]=state(false)
    const active=ref(null),screen=ref(),field=ref(),visible=ref(false)
    visible.current=tab.visible
    function stop(){
      active.current?.stop()
      setRunning(false);draw(null)
    }
    effect(()=>{
      const abort=()=>active.current?.stop()
      tab.signal.addEventListener('abort',abort)
      return ()=>{tab.signal.removeEventListener('abort',abort);abort()}
    },[to,tab.signal])
    effect(()=>tab.actions.bindCommands({refresh:()=>active.current?.push({kind:'reload'})}),[tab.actions])
    const dimensions=()=>({w:Math.max(360,Math.min(1600,screen.current?.clientWidth||780)),h:Math.max(240,Math.min(1200,screen.current?.clientHeight||640))})
    async function go(e){
      e.preventDefault()
      let address
      try{
        const text=url.trim()
        address=new URL(/^[a-z][\w+.-]*:\/\//i.test(text)?text:'https://'+text)
        if(!['https:','http:'].includes(address.protocol)||address.username||address.password)throw Error()
      }catch{return fail('请输入不含用户名和密码的 HTTP 或 HTTPS 网址。')}
      fail('');field.current.blur()
      if(active.current)return active.current.push({kind:'go',url:address.href})
      const send=request=>api('browser',{sessionId,to,request})
      let timer,id,busy=false,ended=false
      const events=[]
      const close=()=>{if(id)send({kind:'close',id}).catch(()=>{})}
      const current=active.current={
        stop(){if(ended)return;ended=true;clearTimeout(timer);close();active.current=null},
        push(event){
          if(ended||!id||events.length>=64)return
          if(event.kind==='move'&&events.at(-1)?.kind==='move')events.pop()
          events.push(event)
          if(!busy){clearTimeout(timer);timer=setTimeout(tick,15)}
        }
      }
      function failed(problem){if(!ended){stop();fail(problems[problem]||problems.offline)}}
      async function tick(){
        if(ended)return
        if(!visible.current||document.hidden){timer=setTimeout(tick,800);return}
        busy=true
        try{
          const result=await send({kind:'frame',id,events:events.splice(0),...dimensions()})
          if(ended)return
          if(result.problem||!result.width)return failed(result.problem)
          draw(old=>({...result,data:result.data||old?.data}))
          if(document.activeElement!==field.current&&/^https?:\/\//i.test(result.url))setUrl(result.url)
          busy=false
          timer=setTimeout(tick,events.length?0:280)
        }catch{failed()}
      }
      setRunning(true)
      try{
        const result=await send({kind:'open',url:address.href,...dimensions()})
        id=result.id
        if(ended)return close()
        if(!id)return failed(result.problem)
        tick()
      }catch{failed()}
    }
    function gesture(e,kind){
      if(!frame)return
      const box=e.currentTarget.getBoundingClientRect()
      active.current?.push({kind,x:(e.clientX-box.left)*frame.width/box.width,y:(e.clientY-box.top)*frame.height/box.height,
        ...kind==='wheel'&&{dx:e.deltaX,dy:e.deltaY}})
    }
    const nav=(label,symbol,kind,disabled)=>h('button',{type:'button',title:label,'aria-label':label,disabled,onClick:()=>active.current?.push({kind})},symbol)
    return h('div',{className:'dlb'},h('style',null,css),
      h('form',{onSubmit:go},running&&nav('后退','←','back',!frame?.back),running&&nav('前进','→','forward',!frame?.forward),running&&nav('刷新','↻','reload',!frame),
        h('input',{ref:field,value:url,onChange:e=>setUrl(e.target.value),placeholder:'https:// 或 http://localhost:端口',spellCheck:false,'aria-label':'远端浏览器网址'}),
        h('button',{className:'dlb-go',disabled:!url.trim()||peer?.offline||!peer?.browser||running&&!frame},running?'前往':'打开'),
        running&&h('button',{type:'button',onClick:stop},'停止')),
      error&&h('div',{role:'alert',className:'dlb-status dlb-error'},error),
      !running?h('div',{className:'dlb-info'},h('strong',null,'在 '+(device?.name||'远端')+' 上浏览'),
        h('p',null,'网页和登录状态保留在远端的临时浏览器中。关闭、断开连接或后台闲置 90 秒后清除。'),
        h('p',null,'请只打开信任的网址。远端设备可以看到你在这里输入的内容。')):
      h('div',{className:'dlb-screen',ref:screen},frame?.data?h(R.Fragment,null,
        h('img',{src:'data:image/jpeg;base64,'+frame.data,alt:'远端网页',draggable:false}),
        h('textarea',{'aria-label':'操作远端网页',spellCheck:false,autoComplete:'off',
          onClick:e=>gesture(e,'click'),onMouseMove:e=>gesture(e,'move'),onWheel:e=>gesture(e,'wheel'),
          onKeyDown:e=>{if(!e.nativeEvent.isComposing&&keys.has(e.key)){e.preventDefault();e.stopPropagation();active.current?.push({kind:'key',key:e.key,shift:e.shiftKey})}},
          onInput:e=>{if(!e.nativeEvent.isComposing){const text=e.target.value;e.target.value='';if(text)active.current?.push({kind:'text',text:text.slice(0,8192)})}},
          onCompositionEnd:e=>{e.target.value='';if(e.data)active.current?.push({kind:'text',text:e.data})}})):
        h('div',{className:'dlb-status',role:'status'},'正在连接远端浏览器…')),
      running&&h('div',{className:'dlb-status'},device?.name+' · 远端浏览器 · 临时会话'))
  }
  function Guide({kind,title,useTabInfo,sessionId}){
    const {tab}=useTabInfo(),device=native.of(sessionId),peer=follow(native.subscribe,native.list).find(x=>x.id===device?.id)
    return h(R.Fragment,null,h('style',null,css),!peer?.browser?h('span',{'data-dlb-none':'',hidden:true}):
      h('button',{className:'dlb-entry',type:'button','data-sidebar-right-guide-entry':kind,onClick:()=>tab.actions.openTab(KIND,{replaceTab:true})},
        h('svg',{width:24,height:24,viewBox:'0 0 24 24',fill:'none',stroke:'currentColor',strokeWidth:1.5},
          h('circle',{cx:12,cy:12,r:9}),h('ellipse',{cx:12,cy:12,rx:4,ry:9}),h('path',{d:'M3 12h18'})),
        h('span',null,title+' · '+device.name,h('small',null,'通过远端网络访问网页，使用独立登录状态'))))
  }
  function Title({sessionId}){return '远端浏览器 · '+(native.of(sessionId)?.name||'离线')}
  return {install(ctx,shared){
    ({native,api}=shared)
    ctx.inject(['slots','sidebarRightTabs'],c=>{
      c.effect(()=>c.sidebarRightTabs.register({id:ID,kind:KIND,multiple:true,keepMounted:true,title:()=>'远端浏览器',
        guide:[{id:'new',order:34,title:()=>'远端浏览器',description:()=>'在其他设备上浏览网页'}]}),'DSLINK: remote browser')
      for(const [name,view] of [['sidebar.right.pane.tab',Body],['sidebar.right.pane.tab.title',Title],['sidebar.right.tab.guide.entry',Guide]])
        c.slots.inject(name,()=>c.slots.register({name,key:ID},view))
    })
  }}
}})
