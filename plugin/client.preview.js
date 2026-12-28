/* Development pages of other devices in DSH's right sidebar, and what this device allows others to see.
   The page in the frame is somebody's web page. It runs on an origin of its own and only ever tells this
   file to look again. What is true comes from DSLINK on this computer. */
window.__ModuleLoader__.load({id:'dsh-dslink',chunk:'client.preview.js',factory:require=>{
  const R=require('react'),h=R.createElement
  const {useState:state,useEffect:effect,useRef:ref,useSyncExternalStore:follow}=R
  const KIND='dslink-preview',ID='dsh-dslink/preview',MEMORY='dslink-previews'
  let native,status,api,services
  // The preview is only open to this computer's own loopback address. A page served to another computer cannot reach it.
  const here=location.protocol==='dsh-app:'||['127.0.0.1','localhost'].includes(location.hostname)
  const random=()=>Array.from(crypto.getRandomValues(new Uint8Array(16)),b=>b.toString(16).padStart(2,'0')).join('')

  // "5173", or an address copied from a terminal. Anything that is not this device's own loopback is refused.
  function target(text){
    text=String(text||'').trim()
    if(/^\d{1,5}$/.test(text))return checked({port:Number(text)})
    let u
    try{u=new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(text)?text:'http://'+text)}catch{return {problem:'请填写端口，或粘贴终端里显示的地址，例如 http://localhost:5173/'}}
    if(u.username||u.password)return {problem:'地址不能包含用户名或密码'}
    if(!['localhost','127.0.0.1'].includes(u.hostname))return {problem:'只能预览那台设备上 localhost 或 127.0.0.1 的服务'}
    if(u.protocol!=='http:')return {problem:u.protocol==='https:'?'暂不支持 HTTPS 的开发服务器，请改用 HTTP':'只支持 HTTP 地址'}
    return checked({port:Number(u.port||80),path:u.pathname+u.search+u.hash})
  }
  const checked=x=>x.port>=1024&&x.port<=65535?x:{problem:'端口应为 1024 到 65535 之间的数字'}
  const plainPath=p=>{p=String(p||'').trim();return p.startsWith('/')?p:'/'+p}

  // What survives a restart: enough to offer the preview again, without anything a page could have put in its address.
  const memory={
    all(){try{const x=JSON.parse(localStorage.getItem(MEMORY)||'{}');return x&&typeof x==='object'?x:{}}catch{return {}}},
    set(key,v){try{const x=memory.all();if(v)x[key]=v;else delete x[key];localStorage.setItem(MEMORY,JSON.stringify(x))}catch{}}
  }

  // ---- one tab. It outlives its body: a tab in the background still says that it is there.
  const tabs=new Map()
  function controller(key,sessionId,signal){
    const old=tabs.get(key)
    if(old&&old.signal===signal)return old
    let s={target:undefined,view:undefined,frame:undefined,fault:undefined,saved:memory.all()[key]},turn=0,id,timer,arriving,entering=false,hurry=false,frames=0,known,looked=0,done=0,dismissed
    const watchers=new Set()
    const set=x=>{s={...s,...x};for(const f of [...watchers])f()}
    const call=(op,more)=>api(op,{previewId:id,...more}).catch(()=>undefined)
    function leave(){
      turn++
      clearTimeout(timer);clearTimeout(arriving);hurry=false
      if(id)call('preview.close')
      id=undefined
    }
    function fail(fault){leave();set({view:{state:'closed'},fault,frame:undefined})}
    function take(v,mine){
      if(mine!==turn||!v)return
      // A note that was put away stays away until there is a different one.
      if(JSON.stringify(v.problem)!==dismissed)dismissed=undefined
      else v={...v,problem:undefined}
      // A page that has only lost its connection stays readable. After any other end there is nothing to keep.
      set({view:v,...v.state==='closed'&&{frame:undefined}})
      if(v.state==='lost'||v.state==='closed'){clearTimeout(timer);clearTimeout(arriving);return}
      if(v.state!=='waiting'&&!s.frame&&!entering)enter()
      clearTimeout(timer)
      timer=setTimeout(look,v.state==='waiting'?800:v.state==='connecting'?400:20000)
    }
    // A page may ask for this as often as it likes. It is answered at most every 200 ms.
    function soon(){if(hurry)return;hurry=true;clearTimeout(timer);timer=setTimeout(look,Math.max(0,looked+200-Date.now()))}
    async function look(){
      hurry=false
      if(!id)return
      const mine=turn
      looked=Date.now()
      const v=await call('preview.status')
      if(v)take(v,mine)
      else if(mine===turn)timer=setTimeout(look,3000)
    }
    async function enter(path){
      const mine=turn
      entering=true
      const got=await call('preview.entry',path===undefined?{}:{path})
      if(mine!==turn)return
      entering=false
      clearTimeout(arriving)
      if(!got?.url)return got?.problem?set({hint:got.problem}):look()
      set({frame:{n:++frames,url:got.url,origin:new URL(got.url).origin},hint:undefined})
      arriving=setTimeout(()=>fail('address'),12000)
    }
    async function open(x){
      leave()
      const mine=turn,device=native.of(sessionId)
      known=undefined;entering=false;dismissed=undefined
      if(!device||signal.aborted)return
      const t={device:device.id,name:device.name,port:x.port,path:plainPath(x.path)}
      set({target:t,view:{state:'waiting'},frame:undefined,fault:undefined,hint:undefined,saved:undefined})
      memory.set(key,{device:t.device,name:t.name,port:t.port,path:t.path.replace(/[?#].*$/s,'')})
      let v
      try{v=await api('preview.open',{requestId:random(),deviceId:t.device,sessionId,port:t.port,path:t.path})}catch{v={problem:'无法联系这台电脑上的 DSLINK'}}
      if(mine!==turn){if(v.previewId)api('preview.close',{previewId:v.previewId}).catch(()=>{});return}
      if(v.problem)return set({view:{state:'closed',detail:v.problem}})
      id=v.previewId
      take(v,mine)
    }
    function heard(e){
      if(!s.frame||e.origin!==s.frame.origin||e.data?.ns!=='dslink-preview'||e.source!==self.element?.contentWindow)return
      const {what}=e.data
      if(what==='here')clearTimeout(arriving)
      else if(what==='cookie')fail('cookie')
      else if(what==='ticket'){if(s.frame.n<50)enter()}
      else soon()
    }
    window.addEventListener('message',heard)
    // The list DSLINK reads anyway shows an end on the other side sooner than this tab's own question.
    const unwatch=status.subscribe(()=>{
      const now=id&&status.get().preview?.mine?.[id]
      if(!now||now===known)return
      if(known!==undefined||now!==s.view?.state)look()
      known=now
    })
    // Closing the window or loading it again. Whoever comes back starts anew.
    const gone=()=>{if(id)fetch('api/dsh-link',{method:'POST',keepalive:true,headers:{'content-type':'application/json','x-link-action':'1'},
      body:JSON.stringify({op:'preview.close',previewId:id,parent:location.protocol==='dsh-app:'?'dsh-app://app':location.origin})}).catch(()=>{})}
    window.addEventListener('pagehide',gone)
    const self={
      signal,element:undefined,get:()=>s,subscribe(f){watchers.add(f);return ()=>watchers.delete(f)},
      open,
      // What a click on a link asked for, once. The body of a tab may be built anew at any time, with the same click
      // still written on it. A device that the click named must still be the one this session belongs to.
      start(revision,x){
        if(revision===done)return
        done=revision
        if(!x.device||native.of(sessionId)?.id===x.device)open(x)
      },
      again(){const t=s.target||s.saved;if(t)open(t)},
      stop(){leave();set({view:{state:'closed',reason:'user'},frame:undefined})},
      edit(){leave();set({target:undefined,view:undefined,frame:undefined,fault:undefined,saved:undefined,draft:s.target})},
      reload(path){
        if(!id||!s.view||!['ready','connecting'].includes(s.view.state))return self.again()
        if(path!==undefined){
          set({target:{...s.target,path}})
          memory.set(key,{device:s.target.device,name:s.target.name,port:s.target.port,path:path.replace(/[?#].*$/s,'')})
        }
        enter(s.target.path)
      },
      loaded:soon,
      dismiss(){dismissed=JSON.stringify(s.view?.problem);set({view:{...s.view,problem:undefined}})}
    }
    function over(){
      leave();unwatch()
      window.removeEventListener('message',heard);window.removeEventListener('pagehide',gone)
      if(tabs.get(key)===self)tabs.delete(key)
      if(!services('sidebarRight')?.openTabs.getSnapshot().some(t=>t.contentId===key))memory.set(key)
    }
    tabs.set(key,self)
    // Aborted when the tab is closed, not when it is merely out of sight.
    if(signal.aborted)over()
    else signal.addEventListener('abort',over,{once:true})
    return self
  }

  // ---- words. Every end says what to do next.
  function explain({view={},fault,target:t}){
    const {name,port}=t||{}
    if(fault==='cookie')return ['浏览器阻止了预览所需的 Cookie，没有打开。预览需要用它确认请求来自这个标签。请允许 localhost 的 Cookie，或改用 Chrome、Edge 或 DSH 桌面版。','again']
    if(fault==='address')return ['浏览器打不开预览使用的本机地址（*.localhost）。请直接在运行 DSH 的这台电脑上打开，或改用 Chrome、Edge 或 DSH 桌面版。','again']
    const words={
      disabled:[name+' 没有开启开发预览。请在那台电脑的「设置 → DSLINK → 开发预览」中开启，再回来重试。','again'],
      unsupported:[name+' 的 DSLINK 版本较旧，不支持远程预览。请在那台电脑上升级后重试。','again'],
      port:[name+' 不开放 '+port+' 端口。DSH 和 DSLINK 自己使用的端口不能预览。','edit'],
      session:['在 '+name+' 上找不到这个会话，请重新打开会话后再试。','again'],
      limit:['这台电脑在 '+name+' 上已打开 4 个预览。请先关闭不用的预览标签。','again'],
      timeout:[name+' 没有在 1 分钟内回应。可以请那台电脑的使用者打开 DSH 后再次申请，或在它的「设置 → DSLINK → 开发预览」中预先允许 '+port+' 端口。','ask'],
      rejected:[name+' 拒绝了这次预览。','ask'],
      revoked:[name+' 停止了这个预览。','ask'],
      expired:['预览已持续 1 小时，授权到期。','ask'],
      service:[name+' 的 '+port+' 端口没有响应。请检查开发服务器。','again','terminal'],
      ipv6:[name+' 的 '+port+' 端口只接受 IPv6 连接。请让开发服务器监听 127.0.0.1，例如 vite --host 127.0.0.1。','again','terminal'],
      slow:[name+' 的 '+port+' 端口在 1 分钟内没有返回网页，预览已停止。请在终端里查看开发服务器是否还在编译，或已经卡住。','again','terminal'],
      framing:[name+' 的 '+port+' 端口上的网页不允许放进其他页面显示，预览已停止。DSLINK 不会绕过这个限制。可以在开发服务器中临时放开 X-Frame-Options 或 frame-ancestors，然后重新申请。','ask'],
      silent:['预览长时间没有回应，已停止。','again'],gone:['预览已结束。','again'],user:['预览已停止。开发服务器仍在 '+name+' 上运行，需要时请在原终端停止。','again'],
      off:['这台电脑已停用远程预览，可在「设置 → DSLINK → 开发预览」中开启。','again'],
      listen:['无法在这台电脑上打开预览所需的本机端口。','again'],
      offline:['暂时无法连接 '+name+'。','again']
    }
    const [text,...actions]=words[view.reason]||['预览没有打开。','again']
    return [view.detail||text,...actions]
  }
  const icons={
    reload:'M20 11a8 8 0 1 0-2 6M20 5v6h-6',stop:'M7 7h10v10H7z',
    screen:'M3 5h18v11H3zM8 20h8M12 16v4M7 9l2 1.5L7 12'
  }
  const icon=(id,w=16)=>h('svg',{width:w,height:w,viewBox:'0 0 24 24',fill:'none',stroke:'currentColor',strokeWidth:1.7,strokeLinecap:'round',strokeLinejoin:'round','aria-hidden':true},h('path',{d:icons[id]}))
  const css=`
  .dlp{display:flex;flex-direction:column;flex:1 1 auto;height:100%;min-height:0;min-width:0;color:var(--dsw-alias-label-primary,CanvasText);background:var(--dsw-alias-bg-base,Canvas);font-size:13px;line-height:1.6}
  .dlp button,.dlp-card button,.dlp-entry{font:inherit;color:inherit;cursor:pointer}
  .dlp-bar{display:flex;flex:none;gap:6px;align-items:center;box-sizing:border-box;min-height:38px;padding:5px 6px;border-bottom:.5px solid var(--dsw-alias-border-l3,#8884)}
  .dlp-bar button.dlp-tool{display:inline-flex;align-items:center;justify-content:center;flex:none;width:28px;height:28px;padding:0;border:0;background:none;border-radius:var(--dsw-radius-sm,6px);color:var(--dsw-alias-label-secondary,inherit)}
  .dlp-bar button.dlp-tool:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover,#8882)}
  .dlp button:disabled{opacity:.5;cursor:default}
  .dlp button:focus-visible,.dlp-card button:focus-visible,.dlp-entry:focus-visible,.dlp input:focus-visible{outline:2px solid var(--dsw-alias-state-business-primary,#5582ff);outline-offset:-1px}
  .dlp-where{display:flex;flex:1 1 auto;min-width:0;align-items:center;height:28px;box-sizing:border-box;border:.5px solid var(--dsw-alias-border-l2,#8886);border-radius:var(--dsw-radius-sm,6px);background:var(--dsw-alias-bg-layer-1,transparent);font-size:12px;overflow:hidden}
  .dlp-where>span{flex:0 1 auto;padding-left:9px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;color:var(--dsw-alias-label-secondary,inherit)}
  .dlp-where input{flex:1 1 50px;min-width:40px;border:0;outline:0;background:none;color:inherit;font:inherit;padding:0 9px 0 1px;height:100%}
  .dlp-state{flex:none;font-size:11px;white-space:nowrap;color:var(--dsw-alias-label-tertiary,#84878d)}
  .dlp-state[data-on]::before{content:'';display:inline-block;width:6px;height:6px;border-radius:50%;margin-right:5px;background:#17a37f;vertical-align:1px}
  .dlp-stop{flex:none;height:28px;padding:0 9px;border:.5px solid var(--dsw-alias-border-l2,#8886);border-radius:var(--dsw-radius-sm,6px);background:none;font-size:12px!important;white-space:nowrap}
  .dlp-note{display:flex;flex:none;flex-wrap:wrap;gap:4px 12px;align-items:center;padding:7px 12px;font-size:12px;background:var(--dsw-alias-state-warn-tertiary,#c6633c1c)}
  .dlp-note span{flex:1 1 180px;min-width:0;overflow-wrap:anywhere}
  .dlp-note button,.dlp-link{border:0;background:none;padding:0;text-decoration:underline;text-underline-offset:3px;font-size:12px!important}
  .dlp-page{position:relative;display:flex;flex:1 1 auto;min-height:0}
  .dlp-page iframe{flex:1 1 auto;width:100%;min-height:0;border:0;background:#fff}
  .dlp-wait{position:absolute;inset:0;display:grid;place-content:center;justify-items:center;gap:12px;padding:24px;text-align:center;background:var(--dsw-alias-bg-base,Canvas)}
  .dlp-body{display:grid;flex:1 1 auto;align-content:safe center;justify-items:center;gap:14px;padding:24px;overflow:auto;min-height:0}
  .dlp-body>*{box-sizing:border-box;width:380px;max-width:100%}
  .dlp-body h3{margin:0;font-size:15px;font-weight:600}
  .dlp-body p{margin:0;overflow-wrap:anywhere}
  .dlp-soft{color:var(--dsw-alias-label-tertiary,#84878d);font-size:12px}
  .dlp-bad{color:var(--dsw-alias-state-error-primary,#c6432c)}
  .dlp-form{display:grid;gap:10px}
  .dlp-form label{display:grid;gap:4px;font-size:12px;color:var(--dsw-alias-label-secondary,inherit)}
  .dlp-form input{box-sizing:border-box;width:100%;height:34px;padding:0 10px;border:.5px solid var(--dsw-alias-border-l2,#8886);border-radius:var(--dsw-radius-md,8px);background:var(--dsw-alias-bg-layer-1,transparent);color:var(--dsw-alias-label-primary,inherit);font:inherit;font-size:13px}
  .dlp-acts{display:flex;flex-wrap:wrap;gap:8px}
  .dlp-acts button{height:32px;padding:0 14px;border:.5px solid var(--dsw-alias-border-l2,#8886);border-radius:var(--dsw-radius-md,8px);background:none}
  .dlp .dlp-acts button.dlp-go,.dlp-card .dlp-acts button.dlp-go{background:var(--dsw-alias-state-business-primary,#3864da);border-color:transparent;color:#fff}
  .dlp-entry{display:flex;gap:14px;align-items:center;box-sizing:border-box;width:380px;max-width:100%;min-height:56px;padding:14px 20px;color:var(--dsw-alias-label-primary,inherit);text-align:left;background:var(--dsw-alias-bg-layer-1,transparent);border:.5px solid var(--dsw-alias-border-l3,#8884);border-radius:var(--dsl-guide-entry-radius,16px)}
  .dlp-entry:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover,#8882)}
  .dlp-entry:disabled{cursor:default}
  .dlp-entry:disabled b{color:var(--dsw-alias-label-tertiary,#84878d)}
  .dlp-entry>svg{flex:none;width:26px;color:var(--dsw-alias-label-secondary,inherit)}
  .dlp-entry span{display:flex;flex-direction:column;gap:3px;min-width:0}
  .dlp-entry b{font-weight:400;font-size:14px;line-height:1.4}
  .dlp-entry small{font-size:11px;line-height:1.4;color:var(--dsw-alias-label-tertiary,#84878d)}
  div:has(>[data-dlp-none]){display:none}
  .dlp-cards{position:fixed;top:56px;right:20px;z-index:10000;display:grid;gap:10px;width:min(360px,calc(100vw - 40px));-webkit-app-region:no-drag}
  .dlp-card{display:grid;gap:10px;padding:16px 18px;border-radius:14px;font-size:13px;line-height:1.6;color:var(--dsw-alias-label-primary,CanvasText);background:var(--dsw-alias-bg-base,Canvas);border:.5px solid var(--dsw-alias-border-l2,#8886);box-shadow:0 12px 44px #0003;overflow-wrap:anywhere}
  .dlp-card p{margin:0}
  `
  // The frame is made anew for every link, so a used one is never asked for again.
  function Frame({tab,frame,name,port}){
    const el=ref()
    effect(()=>{tab.element=el.current;return ()=>{if(tab.element===el.current)tab.element=undefined}},[tab])
    return h('iframe',{ref:el,src:frame.url,title:'远程预览 · '+name+' · '+port,referrerPolicy:'no-referrer',
      sandbox:'allow-scripts allow-same-origin allow-forms',onLoad:tab.loaded})
  }
  const listFor=()=>follow(native?native.subscribe:()=>()=>{},native?native.list:()=>undefined)
  const way=via=>via==='lan'?'局域网直连':via==='ssh'?'SSH':via==='cloud'?'公网中转':''
  function left(ms){const s=Math.ceil(ms/1000);return s>90?Math.ceil(s/60)+' 分钟':s+' 秒'}

  function Form({tab,device,info,project,draft,params}){
    const from=draft||params||{},[where,setWhere]=state(from.port?String(from.port):''),[path,setPath]=state(from.path||'/'),[problem,complain]=state('')
    const code=status.get().hosts?.find(x=>x.id===device.id)?.code
    function change(text){
      setWhere(text);complain('')
      // A whole address fills both fields.
      const t=/[:/]/.test(text)?target(text):{}
      if(t.port){setWhere(String(t.port));setPath(t.path||'/')}
    }
    function go(e){
      e.preventDefault()
      const t=target(where)
      if(t.problem)return complain(t.problem)
      tab.open({port:t.port,path:t.path||plainPath(path)})
    }
    return h('div',{className:'dlp-body'},
      h('div',null,h('h3',null,'预览 '+device.name+' 上的开发网页'),
        h('p',{className:'dlp-soft'},[project,way(info?.via),code&&'验证码 '+code.slice(0,9)].filter(Boolean).join(' · '))),
      h('form',{className:'dlp-form',onSubmit:go},
        h('label',null,'端口，或终端里显示的地址',h('input',{value:where,autoFocus:true,inputMode:'url',placeholder:'例如 5173',spellCheck:false,autoComplete:'off',onChange:e=>change(e.target.value)})),
        h('label',null,'路径',h('input',{value:path,spellCheck:false,autoComplete:'off',onChange:e=>setPath(e.target.value)})),
        problem&&h('p',{className:'dlp-bad',role:'alert'},problem),
        h('div',{className:'dlp-acts'},h('button',{className:'dlp-go',disabled:!where.trim()||info?.offline},'打开预览'))),
      h('p',{className:'dlp-soft'},'这里打开的是 '+device.name+' 上的服务，不是这台电脑的同号端口。网页里的脚本会在这台电脑的浏览器中运行，也可能访问网络，请只打开信任的项目。'))
  }
  function Body({useTabInfo,sessionId}){
    const info=useTabInfo(),{tab:t}=info,{actions,navigation}=t,mine=controller(t.contentId,sessionId,t.signal),s=follow(mine.subscribe,mine.get)
    const devices=listFor(),device=native.of(sessionId),known=devices?.find(x=>x.id===device?.id)
    const [path,setPath]=state(),params=navigation.params
    effect(()=>actions.bindCommands({refresh:()=>mine.reload()}),[actions,mine])
    // A link was opened on purpose. Tabs that come back after a restart have no parameters and wait for a click.
    effect(()=>{
      if(device&&params?.start)mine.start(navigation.revision,params)
    },[mine,navigation.revision,!!device])
    effect(()=>setPath(undefined),[s.target?.path])
    const wrap=(...x)=>h('div',{className:'dlp'},h('style',null,css),...x)
    const message=(title,text,...acts)=>wrap(h('div',{className:'dlp-body'},h('div',{role:'status'},h('h3',null,title),h('p',null,text)),acts.length>0&&h('div',{className:'dlp-acts'},...acts)))
    const button=(label,onClick,primary,disabled)=>h('button',{key:label,className:primary?'dlp-go':undefined,onClick,disabled},label)
    if(!here)return message('这里不能使用远程预览','预览只对运行 DSH 的这台电脑开放。请在那台电脑的浏览器或 DSH 桌面版中打开。')
    const {target:x,view={},frame,fault,saved}=s
    const off=device&&!known?.preview
    if(!device&&!x)return saved?message(saved.name+' 还没有连接','连接恢复后可以重新打开 '+saved.port+' 端口的预览。')
      :message('这个会话在本机运行','本机的地址可以直接在浏览器中打开。远程预览用于其他设备上的会话。')
    if(off&&!x&&known?.mode==='native')return message('暂时不能预览',device.name+' 的 DSLINK 版本较旧，不支持远程预览。请在那台电脑上升级。')
    if(!x)return saved?message('上次的预览','http://localhost:'+saved.port+saved.path+'，在 '+saved.name+' 上。重新打开需要再次确认权限。',
        button('重新打开',mine.again,true,device.id!==saved.device),button('打开其他端口',mine.edit))
      :wrap(h(Form,{key:s.draft?'draft':'new',tab:mine,device,info:known,draft:s.draft,params,
        project:services('workspaces')?.list.getSnapshot().items.find(w=>w.sessionIds.includes(sessionId))?.title}))
    const terminal=()=>{
      const bar=services('sidebarRight'),open=bar.tabsIn(sessionId).find(y=>y.kind==='terminal')
      if(open)bar.focus(open.id)
      else actions.openTab('terminal')
    }
    if(view.state==='waiting')return wrap(h('div',{className:'dlp-body'},h('div',{role:'status'},
      h('h3',null,view.asked?'正在等待 '+x.name+' 允许这台电脑预览 '+x.port+' 端口':'正在联系 '+x.name+'…'),
      view.asked&&h('p',{className:'dlp-soft'},'请在 '+x.name+' 的 DSH 页面上点「仅本次允许」。'+(view.remainingMs?'还剩 '+left(view.remainingMs)+'。':''))),
      h('div',{className:'dlp-acts'},button('取消申请',mine.edit))))
    if(view.state==='closed'){
      const [text,...acts]=explain(s),labels={again:['重试',mine.again,true],ask:['重新申请',mine.again,true],edit:['换个端口',mine.edit,true],terminal:['返回终端',terminal]}
      if(view.reason==='user'&&acts[0]==='again')labels.again[0]='重新打开'
      return message(x.name+' · '+x.port,text,...acts.map(a=>button(...labels[a])),!acts.includes('edit')&&button('打开其他端口',mine.edit))
    }
    const lost=view.state==='lost',problem=view.problem,elsewhere=problem?.kind==='target'&&/^http:\/\/(?:localhost|127\.0\.0\.1):\d+$/.test(problem.target||'')&&target(problem.target)
    const note=(text,...acts)=>h('div',{className:'dlp-note',role:'status'},h('span',null,text),...acts)
    const act=(label,onClick,disabled)=>h('button',{onClick,disabled},label)
    return wrap(
      h('form',{className:'dlp-bar',onSubmit:e=>{e.preventDefault();mine.reload(plainPath(path??x.path))}},
        h('button',{type:'button',className:'dlp-tool',title:'刷新','aria-label':'刷新',disabled:lost,onClick:()=>mine.reload()},icon('reload')),
        h('div',{className:'dlp-where',title:'http://localhost:'+x.port+'，在 '+x.name+' 上'},h('span',null,x.name+' · localhost:'+x.port),
          h('input',{'aria-label':'路径',value:path??x.path,spellCheck:false,disabled:lost,onChange:e=>setPath(e.target.value)})),
        h('span',{className:'dlp-state','data-on':view.state==='ready'?'':undefined,role:'status'},lost?'已断开':view.state==='ready'?way(view.via):'连接中'),
        h('button',{type:'button',className:'dlp-stop',onClick:mine.stop},'停止预览')),
      s.hint&&note(s.hint),
      lost?note('已与 '+x.name+' 断开。页面可能已过期，未完成的提交不会自动重发。',act(!device||known?.offline?'等待恢复连接…':'重新加载',mine.again,!device||known?.offline))
      :problem?.kind==='framing'?note('此网页或其中的一个框架限制了嵌入显示，那一部分会是空白。DSLINK 不会绕过这个限制。可以在开发服务器中临时放开 X-Frame-Options 或 frame-ancestors。',act('知道了',mine.dismiss))
      :problem?.kind==='target'?note(elsewhere.port?'该地址指向另一个端口，需要单独授权。':'该地址指向 '+problem.target+'。预览只打开 '+x.name+' 的 '+x.port+' 端口。',
        elsewhere.port&&act('查看新目标',()=>actions.openTab(KIND,{params:{port:elsewhere.port}})),act('取消',()=>{mine.dismiss();mine.reload('/')}))
      :problem?.kind==='login'?note('此网页要求登录。预览不转发登录信息，暂不支持需要站点登录的开发服务。',act('知道了',mine.dismiss))
      :problem?.kind==='busy'?note('同时进行的请求过多。请关闭不用的预览标签后刷新。',act('刷新',()=>mine.reload()))
      :view.slow?note(x.name+' 的 '+x.port+' 端口还没有返回网页，开发服务器可能正在编译。最多等 1 分钟。'):null,
      h('div',{className:'dlp-page'},frame&&h(Frame,{key:frame.n,tab:mine,frame,name:x.name,port:x.port}),
        !frame&&h('div',{className:'dlp-wait'},'正在打开…')))
  }
  function Title({useTabInfo,sessionId}){
    const {tab:t}=useTabInfo(),mine=controller(t.contentId,sessionId,t.signal),s=follow(mine.subscribe,mine.get),x=s.target||s.saved
    return h(R.Fragment,null,x?x.name+' · '+x.port:'远程预览')
  }
  // Sessions of this computer have the browser tab for this. An empty mark takes the place of the card.
  function Guide({title,description,kind,useTabInfo,sessionId}){
    const {tab}=useTabInfo(),devices=listFor(),device=native.of(sessionId),known=devices?.find(x=>x.id===device?.id)
    const style=h('style',null,css)
    if(!device)return h(R.Fragment,null,style,h('span',{'data-dlp-none':'',hidden:true}))
    const why=!here?'请在运行 DSH 的电脑上使用':!known?.preview&&device.name+' 的 DSLINK 需要升级'
    return h(R.Fragment,null,style,h('button',{type:'button',className:'dlp-entry','data-sidebar-right-guide-entry':kind,disabled:!!why,onClick:()=>tab.actions.openTab(KIND,{replaceTab:true})},
      icon('screen',24),h('span',null,h('b',null,title+' · '+device.name),(why||description)&&h('small',null,why||description))))
  }

  // ---- the owner's side
  function Requests(){
    const {preview}=follow(status.subscribe,status.get),[busy,work]=state(''),[missed,tell]=state('')
    const list=preview?.requests||[]
    if(!list.length&&!missed)return null
    const project=id=>services('workspaces')?.list.getSnapshot().items.find(w=>w.sessionIds.includes(id))?.title
    async function decide(id,allow){
      work(id);tell('')
      try{const s=await api('preview.decide',{id,allow});if(s.preview)status.set(s);if(allow&&s.issue)tell(s.issue)}
      catch{if(allow)tell('没有收到回应，不确定是否已允许。可在「设置 → DSLINK → 开发预览」中查看。')}
      work('')
    }
    return h('div',{className:'dlp-cards'},h('style',null,css),
      missed&&h('section',{key:'missed',className:'dlp-card',role:'alert'},h('p',null,missed),h('div',{className:'dlp-acts'},h('button',{onClick:()=>tell('')},'知道了'))),
      list.map(r=>h('section',{key:r.id,className:'dlp-card',role:'alertdialog','aria-label':'预览申请'},
      h('p',null,h('strong',null,r.name),' 想预览这台电脑的 ',h('strong',null,r.port),' 端口'),
      h('p',{className:'dlp-soft'},[project(r.session),'验证码 '+r.code.slice(0,9)].filter(Boolean).join(' · ')),
      h('p',{className:'dlp-soft'},'允许后，对方能打开这个端口上的整个网站，最长 1 小时。请确认现在运行在这个端口上的是你想展示的项目，之后若换成别的服务，对方看到的也会随之改变。'),
      h('div',{className:'dlp-acts'},h('button',{className:'dlp-go',disabled:busy===r.id,onClick:()=>decide(r.id,true)},'仅本次允许'),h('button',{disabled:busy===r.id,onClick:()=>decide(r.id,false)},'拒绝')))))
  }
  const time=t=>new Date(t).toLocaleTimeString([],{hour:'2-digit',minute:'2-digit'}),day=t=>new Date(t).toLocaleString([],{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit'})
  function Settings({info,act,busy,card,line,soft,field}){
    // A permission goes to the device somebody picked, by its identity. Nothing is picked for them, neither at first
    // nor when that device leaves the list, and names alone do not tell two devices apart.
    const [device,choose]=state(''),[missing,miss]=state(false),[port,edit]=state('')
    const {serve,open,visitors=[],callers=[],rules=[],problem}=info,known=callers.some(d=>d.id===device),to=known?device:''
    effect(()=>{if(device&&!known){choose('');miss(true)}},[device,known])
    const called=x=>x.name+(x.code?'（'+x.code.slice(0,9)+'）':'')
    const button=(label,onClick,off)=>h('button',{className:'dl-button',disabled:busy||off,onClick},label)
    const toggle=(label,on,key)=>h('div',{style:line},h('span',null,label),
      h('button',{className:'dl-button'+(on?'':' dl-primary'),role:'switch','aria-checked':!!on,'aria-label':label,disabled:busy,onClick:()=>act('preview.settings',{[key]:!on})},on?'关闭':'开启'))
    const part={display:'grid',gap:10,borderTop:'1px solid #8883',paddingTop:12}
    return h('div',{style:card},
      h('div',{style:line},h('strong',null,'开发预览'),h('span',{role:'status',style:visitors.length?{color:'#119270'}:soft},visitors.length?'● 正在展示 '+visitors.length+' 个端口':serve?'● 已开启':'未开启')),
      h('div',{style:soft},'让其他设备在它的 DSH 里打开这台电脑上正在运行的开发网页。每个端口都要单独允许。对方看不到其他端口，也不会得到这台电脑的登录状态。'),
      problem&&h('div',{className:'dl-msg'},problem),
      toggle('允许其他设备申请预览这台电脑',serve,'serve'),
      serve&&h('div',{style:soft},'收到申请时，这台电脑的 DSH 页面会弹出确认。离开时可以预先允许，24 小时内有效。'),
      serve&&(callers.length?h('div',{style:{display:'flex',gap:8,flexWrap:'wrap'}},
        h('select',{'aria-label':'设备',value:to,disabled:busy,style:{...field,width:'auto',flex:'1 1 130px'},onChange:e=>{choose(e.target.value);miss(false)}},h('option',{value:''},'选择设备'),callers.map(d=>h('option',{key:d.id,value:d.id},called(d)))),
        h('input',{'aria-label':'端口',value:port,disabled:busy,inputMode:'numeric',placeholder:'端口，例如 5173',maxLength:5,style:{...field,width:150},onChange:e=>edit(e.target.value.replace(/\D/g,''))}),
        button('预先允许',()=>{act('preview.allow',{device:to,port:Number(port)});edit('')},!to||!port),
        missing&&h('div',{role:'alert',style:{flex:'1 1 100%'}},'刚才选择的设备已不在列表中，请重新选择。')):h('div',{style:soft},'还没有可以访问这台电脑的设备。')),
      rules.length>0&&h('div',{role:'group','aria-label':'预先允许的端口',style:part},rules.map(r=>h('div',{key:r.device+r.port,style:line},
        h('span',null,called(r)+' · '+r.port+' 端口',h('span',{style:soft},r.until?'　至 '+day(r.until):'　长期，由管理员设置')),button('取消允许',()=>act('preview.disallow',{device:r.device,port:r.port}))))),
      visitors.length>0&&h('div',{role:'group','aria-label':'正在进行的预览',style:part},visitors.map(v=>h('div',{key:v.id,style:line},
        h('span',null,called(v)+' 正在查看 '+v.port+' 端口',h('span',{style:soft},'　'+time(v.since)+' 开始')),button('停止',()=>act('preview.revoke',{id:v.id})))),
        h('div',{style:line},h('span',{style:soft},'停止预览不会停止开发服务器'),visitors.length>1&&button('全部停止',()=>act('preview.revoke')))),
      h('div',{style:{...part,gap:6}},toggle('在这台电脑上打开其他设备的预览',open,'open')))
  }

  return {Settings,target,install(ctx,shared){
    ({native,status,api}=shared)
    services=name=>ctx.get(name)
    ctx.inject(['slots'],({slots})=>{slots.inject('shell.overlay',()=>slots.register({name:'shell.overlay',id:'dslink-preview'},Requests))})
    if(!native)return
    ctx.inject(['slots','sidebarRight','sidebarRightTabs'],c=>{
      c.effect(()=>c.sidebarRightTabs.register({id:ID,kind:KIND,multiple:true,keepMounted:true,title:()=>'远程预览',
        guide:[{id:'new',order:35,title:()=>'远程预览',description:()=>'打开那台设备上正在运行的开发网页'}]}),'DSLINK: preview tabs')
      for(const [name,view] of [['sidebar.right.pane.tab',Body],['sidebar.right.pane.tab.title',Title],['sidebar.right.tab.guide.entry',Guide]])
        c.slots.inject(name,()=>c.slots.register({name,key:ID},view))
      // Tabs that were closed while this was not running.
      const open=c.sidebarRight.openTabs.getSnapshot()
      for(const key of Object.keys(memory.all()))if(!open.some(t=>t.contentId===key))memory.set(key)
    })
    // Only a click opens anything. Showing or hovering a link never does.
    ctx.inject(['contextMenus','sidebarRight'],c=>c.effect(()=>c.contextMenus.register({id:'dslink.preview',target:'url',order:50,
      resolve({sessionId,url}){
        const device=native.of(sessionId),t=device&&here&&/^http:\/\//i.test(url)?target(url):{}
        if(!t.port||!native.list().find(k=>k.id===device.id)?.preview)return []
        return [{id:'preview',label:'在 '+device.name+' 预览 · '+t.port,run:()=>c.sidebarRight.openTab(KIND,{params:{port:t.port,path:t.path,device:device.id,start:true}})}]
      }}),'DSLINK: preview a link'))
  }}
}})
