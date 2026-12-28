// What DSLINK shows. The sessions of other devices themselves come from client.js.
window.__ModuleLoader__.load({id:'dsh-dslink',chunk:'client.ui.js',factory:require=>{
  const R=require('react'),h=R.createElement,{createPortal}=require('react-dom')
  const {useState:state,useEffect:effect,useRef:ref,useSyncExternalStore:follow}=R
  const ns='dsh-link/v2'
  let native,status,api,services,preview,ssh
  // Opens a directory of another device. Set by the sidebar entry, which is always there.
  let opener
  const way=via=>via==='lan'?'局域网':via==='ssh'?'SSH':'公网中转'
  // Sessions of other devices inside this page. Without it every device opens in a window of its own.
  const none=[]
  const useNative=()=>follow(native?native.subscribe:()=>()=>{},native?native.list:()=>none)
  // Above the message box while the device of the session on screen is away.
  function Away(){
    const list=useNative(),id=native?.current()?.id,k=list.find(x=>x.id===id&&x.offline)
    return k?h('div',{className:'dl dl-away',role:'status'},icon('cloud'),h('span',null,'与 '+k.name+' 的连接已断开，正在重新连接。恢复后会接着显示，本机会话不受影响。')):null
  }
  // This half runs inside the target's own DSH. Only navigation crosses the frame boundary.
  function remote(ctx,origin){
    const reply=data=>window.parent.postMessage({ns,...data},origin)
    const style=document.createElement('style')
    style.textContent=`
      [data-slot="root"] > :first-child{grid-template-columns:0px minmax(0,1fr) var(--link-right,0px)!important}
      [data-slot="root"] > :first-child > :has(>[data-slot="sidebar"]), [data-sidebar-mask]{display:none!important}
      [data-slot="sidebar.settings"],[data-slot="sidebar.footer.action"]{display:none!important}
    `
    document.head.append(style)
    const layout=document.querySelector('[data-slot="root"] > :first-child')
    const observe=new MutationObserver(()=>{
      const right=layout.style.gridTemplateColumns.match(/minmax\(0px, (\d+px)\)$/)?.[1]||'0px'
      if(layout.style.getPropertyValue('--link-right')!==right)layout.style.setProperty('--link-right',right)
    })
    if(layout)observe.observe(layout,{attributes:true,attributeFilter:['style']})
    let last,selectedWorkspace,selectedSession,transfer,active=true,watch
    function current(){
      const sessions=ctx.get('sessions')?.list.getSnapshot().byId||{}
      const row=Object.values(sessions).find(s=>s.retainedBy?.mainView>0)
      const ws=ctx.get('workspaces')?.list.getSnapshot().items.find(w=>w.sessionIds.includes(row?.id))
      return {sid:row?.id,ws}
    }
    function sync(){
      if(!last||!selectedWorkspace)return
      const {sid,ws}=current()
      if(!ws||!sid||selectedSession===sid)return
      if(transfer)transfer.abort()
      selectedWorkspace=ws.workspaceId
      selectedSession=sid
      reply({result:true,seq:last,workspace:selectedWorkspace,title:ws.title,path:ws.path,session:sid})
    }
    async function receive(event){
      if(event.source!==window.parent||event.origin!==origin||event.data?.ns!==ns)return
      const {cmd,seq,workspace,session,path}=event.data
      if(cmd==='ping')return ready()
      if(cmd==='upload'){
        const {file}=event.data
        if(seq!==last || selectedWorkspace!==workspace || !(file instanceof File)||transfer||current().ws?.workspaceId!==workspace){
          reply({seq,upload:'当前项目已变化，请重新选择文件。'})
          return
        }
        const controller=new AbortController()
        transfer=controller
        try{
          const response=await fetch('api/dsh-link-upload',{
            method:'POST',headers:{'x-workspace-id':workspace,'x-link-action':'1','x-file-name':encodeURIComponent(file.name),'content-type':'application/octet-stream'},
            body:file,signal:controller.signal
          })
          if(!response.ok)throw Error()
          const saved=await response.json()
          reply({seq,upload:'已上传 · '+saved.name})
        }catch{reply({seq,upload:'上传失败，请检查文件名、权限与连接。'})}
        finally{transfer=undefined}
        return
      }
      if(cmd!=='navigate'||last===seq)return
      if(event.data.settings){
        const registry=ctx.get('shortcuts')?.registry
        if(!registry?.invoke)return reply({result:false,seq})
        last=seq
        registry.invoke('settings.open',{region:'page',modal:null})
        return reply({result:true,seq})
      }
      transfer?.abort();selectedWorkspace=null;last=seq
      try{
        const ws=ctx.get('workspaces'),nav=ctx.get('uiWorkspace')
        const item=path?await ws.create({path}):ws.list.getSnapshot().items.find(w=>w.workspaceId===workspace)
        if(!item || last!==seq)throw Error()
        let selected=session
        if(session){
          if(!item.sessionIds.includes(session))throw Error()
          nav.openSession(session)
        }else await nav.openWorkspace(item.workspaceId,id=>{selected=id})
        if(last===seq){
          selectedWorkspace=item.workspaceId
          selectedSession=selected
          if(!watch)watch=ctx.get('sessions').list.subscribe(()=>queueMicrotask(sync))
        }
        if(last===seq)reply({result:true,seq,workspace:item.workspaceId,title:item.title,path:item.path,session:selected})
      }catch{reply({result:false,seq})}
    }
    function ready(){
      if(!active)return
      if(ctx.get('workspaces')?.list.getSnapshot()?.phase==='ready' && ctx.get('sessions')?.list.getSnapshot()?.phase==='ready' && ctx.get('uiWorkspace'))reply({ready:true})
    }
    window.addEventListener('message',receive)
    ready()
    return ()=>{active=false;watch?.();transfer?.abort();observe.disconnect();style.remove();window.removeEventListener('message',receive)}
  }
  const paths={
    upload:'M12 16V3m-5 5 5-5 5 5M4 15v5h16v-5',
    folder:'M2 6a2 2 0 0 1 2-2h5l3 3h8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2Z',
    opened:'M3 18V6a2 2 0 0 1 2-2h4l3 3h7a2 2 0 0 1 2 2M2 20l2-10h19l-3 10z',
    plus:'M5 12h14M12 5v14',
    add:'M3 19V6a2 2 0 0 1 2-2h4l3 3h8v4M3 19h9m6-6v8m-4-4h8',
    sync:'M20 11a8 8 0 1 0-2 6M20 5v6h-6',
    edit:'M4 20l1-4L16.5 4.5a2 2 0 0 1 3 3L8 19zM14 7l3 3',
    settings:'M3 7h5m4 0h9M3 17h10m4 0h4M8 7a2 2 0 1 0 4 0a2 2 0 1 0-4 0m5 10a2 2 0 1 0 4 0a2 2 0 1 0-4 0',
    down:'m6 9 6 6 6-6',right:'m9 6 6 6-6 6',close:'M5 5l14 14M5 19 19 5',
    cloud:'M6 18a4.5 4.5 0 0 1-.5-9A6.5 6.5 0 0 1 18 9a4.5 4.5 0 0 1 0 9Z'
  }
  // Inline the artwork in the UI chunk so it also works on dsh-app: without an asset server.
  const whales=[
    'M209 632C185 602 172 560 172 514C172 390 285 286 421 299C447 302 485 273 525 282C536 285 538 293 528 301C509 317 515 332 536 350L622 421L521 524C470 477 418 448 361 448C275 448 211 527 209 632Z       M456 374C486 357 522 388 537 422C515 439 490 426 487 404C485 384 475 378 456 377Q452 376 456 374Z',
    'M272 496C246 565 323 635 390 640C423 643 360 576 404 581C456 587 482 685 577 647C495 759 339 781 252 687C207 638 211 559 272 496Z',
    'M472 605C613 478 714 329 867 347C876 381 911 391 946 426C954 395 859 378 892 279C897 263 905 263 911 279C926 318 969 309 985 355C1012 329 1041 360 1071 296C1078 282 1086 285 1088 301C1095 353 1068 393 1019 406C1007 410 1015 423 1020 435C1071 563 980 683 873 694C860 695 859 706 872 709L900 715C927 721 919 738 895 744C797 770 693 726 607 643L713 544C764 593 809 612 867 612C976 612 985 449 865 449C768 449 664 555 574 625C536 655 496 631 472 605Z       M742 620C773 601 809 632 823 667C800 683 777 671 773 650C770 630 761 624 742 623Q738 622 742 620Z'
  ]
  const letters=[
    'M250 862H308C409 862 409 992 308 992H250ZM287 894V960H308C359 960 359 894 308 894Z',
    'M506 876L488 902C467 887 436 885 436 899C436 915 510 907 510 952C510 1002 435 1006 394 976L414 951C440 969 473 970 473 956C473 940 400 948 400 902C400 858 462 846 506 876Z',
    'M529 862H566V960H630V992H529Z',
    'M651 862H688V992H651Z',
    'M715 862H749L804 932V862H840V992H808L751 919V992H715Z',
    'M867 862H904V915L950 862H994L944 918L997 992H953L919 945L904 962V992H867Z'
  ]
  function Logo({full=false,width=24}){
    const gradient='dslink-'+R.useId()
    const path=(d,key)=>h('path',{key,d})
    return h('svg',{className:'dl-logo',width,viewBox:full?'70 160 2510 700':'130 240 1000 540',fillRule:'evenodd',
      ...(full?{role:'img','aria-label':'DSLINK'}:{'aria-hidden':true})},
      h('defs',null,h('linearGradient',{id:gradient,gradientUnits:'userSpaceOnUse',x1:690,y1:670,x2:929,y2:418},
        h('stop',{stopColor:'var(--dl-blue)'}),h('stop',{offset:1,stopColor:'var(--dl-sky)'}))),
      h('g',{fill:'var(--dl-blue)'},path(whales[0],0),path(whales[1],1),h('path',{fill:'url(#'+gradient+')',d:whales[2]})),
      full&&h('g',{transform:'translate(785 -1066) scale(1.7)',fill:'var(--dl-ink)'},letters.map(path)))
  }
  function icon(id,w=16){return h('svg',{width:w,height:w,viewBox:'0 0 24 24',fill:'none',stroke:'currentColor',strokeWidth:1.7,strokeLinecap:'round',strokeLinejoin:'round','aria-hidden':true},h('path',{d:paths[id]}))}
  const action=(label,id,onClick)=>h('button',{className:'dl-icon',title:label,'aria-label':label,onClick},icon(id))
  const text=(s)=>h('span',{className:'dl-text'},s)
  // The code that tells devices of one name apart stays in sight when the name is too long.
  const label=s=>{
    const [,name,code]=/^(.*)( · [A-Z2-9]{4})$/.exec(s)||[]
    return name?h('span',{className:'dl-text',style:{display:'flex'}},text(name),h('span',{style:{flex:'none',whiteSpace:'pre'}},code)):text(s)
  }
  function age(t){
    const n=Math.max(0,Math.floor((Date.now()-t)/60000))
    return n<1?'刚刚':n<60?n+' 分钟':n<1440?Math.floor(n/60)+' 小时':Math.floor(n/1440)+' 天'
  }
  const css=`
  .dl{--muted:var(--dsw-alias-label-tertiary,#84878d);--hover:var(--dsw-alias-interactive-bg-hover,#8882);font:inherit;color:var(--dsw-alias-label-primary,inherit);min-width:0}
  html[data-dslink-hide-activity] [data-composer-stat="activity"],
  html[data-dslink-hide-usage] [data-composer-stat="usage"],
  html[data-dslink-hide-context] span[style*="--dsh-context-"]{display:none!important}
  .dl button{background:none;font:inherit;color:inherit;cursor:pointer;padding:0;border:0;display:flex;align-items:center;text-align:left;gap:7px;min-width:0}
  .dl svg{flex:none}
  .dl .dl-logo{display:block;height:auto;max-width:100%;--dl-blue:#0437f4;--dl-sky:#00a7fa;--dl-ink:#091039}
  body[data-ds-dark-theme] .dl .dl-logo{--dl-blue:#5489ff;--dl-sky:#43deff;--dl-ink:#fff}
  .dl button:focus-visible{outline:2px solid #5582ff;outline-offset:-2px}
  .dl-list{margin:7px 0 0;flex:none}
  .dl-row,.dl-title,.dl-bar{display:flex;align-items:center;gap:4px}
  .dl-row,.dl-title{padding:0 4px 0 var(--dsh-sidebar-row-padding,10px);min-height:34px;border-radius:var(--dsw-radius-md,8px)}
  .dl-title{height:36px;color:var(--muted);font-size:14px;padding-right:0;margin-right:-2px}
  .dl .dl-icon{height:27px;width:27px;justify-content:center;flex:none;border-radius:6px;color:var(--dsw-alias-label-secondary,inherit)}
  body:has(.dl-shell) [data-slot="sidebar.workspaces"] [aria-selected="true"]{background:transparent!important}
  body:has(.dl-shell) [data-slot="sidebar.workspaces"] [class*="_folderActive"]{color:var(--dsw-alias-label-tertiary)!important}
  .dl-row:hover,.dl button.dl-icon:hover,.dl .dl-on{background:var(--hover)}
  .dl-row>button:first-child,.dl-title>button:first-child{flex:1;align-self:stretch}
  .dl-title>button:first-child{container-type:inline-size}
  @container (width < 116px){.dl-title .dl-logo{display:none}}
  .dl-row>button:first-child>svg{color:var(--muted)}
  .dl-row[data-current] button:first-child svg,.dl-live{color:var(--dsw-alias-state-business-primary,#477fff)}
  .dl-text{flex:1;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
  .dl small{font-size:12px;color:var(--muted);white-space:nowrap;max-width:45%;overflow:hidden;text-overflow:ellipsis}
  .dl-session{padding-left:calc(var(--dsh-sidebar-row-padding,10px) + 23px);padding-right:9px}
  .dl-path{padding:6px 10px;font-size:13px;color:var(--muted);overflow-wrap:anywhere}
  .dl .dl-more{font-size:12px;margin:4px 0 6px 34px;color:var(--muted)}
  .dl-device{display:flex;align-items:center;gap:7px;padding:0 10px 0 var(--dsh-sidebar-row-padding,10px);min-height:30px;font-size:14px}
  .dl-device i{width:7px;height:7px;border-radius:50%;flex:none;margin:0 5px 0 4px;background:#17a37f}
  .dl-device[data-off] i{background:#8886}
  .dl-device[data-off] .dl-text{color:var(--muted)}
  .dl-self{flex:1;min-width:0;align-self:stretch;display:flex;align-items:center;gap:6px;text-align:left}
  .dl-self svg{flex:none;opacity:.55}
  .dl-self:hover svg,.dl-self:focus-visible svg{opacity:1}
  .dl-away{display:flex;align-items:center;gap:9px;font-size:13px;line-height:1.5;padding:7px 14px;color:#b4552d;box-sizing:border-box;margin:0 auto;width:calc(100% - 2*var(--dsh-composer-side-clearance,16px) - 4*var(--dsh-composer-dock-inset,4px));max-width:calc(var(--dsh-composer-card-max-width,712px) - 4*var(--dsh-composer-dock-inset,4px))}
  html[data-dslink-far] [data-plugin="@deepseek-ai/dsh-client-ui-open-in-app"]{display:none!important}
  .dl-shell{position:fixed;right:0;bottom:0;top:0;display:flex;flex-direction:column;background:var(--dsw-specific-main-fill,Canvas);z-index:90;color:CanvasText}
  .dl-bar{height:41px;flex:none;padding:0 14px;gap:9px;border-bottom:1px solid #8883;font-size:13px;-webkit-app-region:drag}
  .dl-bar button,.dl-bar span{-webkit-app-region:no-drag}
  .dl-shell iframe{border:0;flex:1;min-height:0;width:100%;background:Canvas}
  .dl-mask{position:absolute;inset:41px 0 0;background:Canvas;display:grid;place-content:center;justify-items:center;gap:15px;font-size:14px}
  .dl-dialog{position:fixed;inset:0;background:#0005;display:grid;place-items:center;z-index:10001}
  .dl-box{box-shadow:0 18px 70px #0003;color:CanvasText;background:Canvas;border-radius:18px;padding:22px;width:min(430px,90vw);display:grid;gap:14px;font-size:14px;max-height:85vh;overflow:auto}
  .dl-box input,.dl-box select,.dl button.dl-button{border:1px solid #8885;border-radius:8px;padding:8px 12px;color:inherit;font:inherit;background:transparent;min-width:0}
  .dl button.dl-primary{background:#3864da;color:white;justify-content:center}
  .dl-box p{margin:0;line-height:1.6;overflow-wrap:anywhere}
  .dl-box .dl-bar{padding:0;height:32px;border:0}
  .dl-msg{color:#c6633c}
  .dl button:disabled{opacity:.55;cursor:default}
  .dl-code{font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;letter-spacing:.06em}
  .dl-devices{max-height:180px;overflow:auto}
  [data-slot="sidebar.workspaces"]:has(+.dl-list)>div{max-height:max(180px,calc(100cqh - var(--dl-room,42cqh)))!important}
  [data-slot="sidebar.workspaces"]:has(+.dl-list[data-projects])>div{max-height:min(58cqh,calc(100cqh - 92px))!important}
  `
  function Panel({target,lost,close,success}){
    const [url,setUrl]=state(''),[error,fail]=state(''),[done,finish]=state(0)
    const frame=ref(),shell=ref(),latest=ref(target),ack=ref(0),picker=ref(),pinned=ref()
    const [transfer,report]=state('')
    function chooseFile(e){
      const file=e.target.files?.[0]
      e.target.value=''
      if(!file||pinned.current!==latest.current)return
      if(file.size>8*1024*1024){report('超过单文件 8 MiB 上限');return}
      report('上传中…')
      frame.current.contentWindow.postMessage({ns,cmd:'upload',seq:target.seq,workspace:target.workspace,file},new URL(url).origin)
    }
    effect(()=>{
      if(!transfer)return
      const timer=setTimeout(()=>report(transfer==='上传中…'?'上传超时，请核对远程目录':''),transfer==='上传中…'?90000:5000)
      return ()=>clearTimeout(timer)
    },[transfer])
    latest.current=target
    effect(()=>{
      let active=true
      api('embed',{to:target.host}).then(v=>{if(active){if(v.url)setUrl(v.url);else fail('无法连接主机')}}).catch(()=>{if(active)fail('连接失败')})
      return ()=>{active=false}
    },[target.host])
    effect(()=>{
      const side=document.querySelector('[data-slot="sidebar"]')?.parentElement
      const position=()=>{shell.current.style.left=Math.max(0,side?.getBoundingClientRect().right||0)+'px'}
      const ro=new ResizeObserver(position)
      if(side)ro.observe(side)
      position()
      const local=e=>{
        if(e.target.closest('[data-slot="sidebar"]')&&!e.target.closest('.dl'))close()
      }
      document.addEventListener('pointerdown',local,true)
      return ()=>{ro.disconnect();document.removeEventListener('pointerdown',local,true)}
    },[])
    effect(()=>{
      if(!url)return
      fail('');report('')
      const origin=new URL(url).origin
      const send=(cmd,extra)=>frame.current?.contentWindow?.postMessage({ns,cmd,...extra},origin)
      const listen=e=>{
        if(e.origin!==origin||e.source!==frame.current?.contentWindow||e.data?.ns!==ns)return
        const msg=e.data
        if(msg.seq===target.seq&&typeof msg.upload==='string'){report(msg.upload);return}
        if(msg.ready && ack.current!==target.seq)send('navigate',target)
        if(msg.seq!==target.seq||typeof msg.result!=='boolean')return
        ack.current=msg.seq
        clearInterval(timer)
        clearTimeout(timeout)
        if(msg.result){
          finish(msg.seq)
          if(!target.settings)success(msg)
        }else fail('打开失败，请检查远端路径或刷新会话列表。')
      }
      const ping=()=>send('ping')
      const timer=setInterval(ping,350)
      const timeout=setTimeout(()=>{clearInterval(timer);fail('等待远程工作区超时，请检查主机版本与连接。')},90000)
      window.addEventListener('message',listen)
      ping()
      return ()=>{clearInterval(timer);clearTimeout(timeout);window.removeEventListener('message',listen)}
    },[url,target.seq])
    return createPortal(h('section',{className:'dl dl-shell',ref:shell,'aria-label':'远程会话'},
      h('header',{className:'dl-bar'},icon('cloud',17),h('strong',null,target.name),h('small',null,'/'),
        h('span',{className:'dl-text',title:target.pathLabel},target.title||target.path),lost?h('small',{className:'dl-msg',role:'status'},'连接中断，正在重新连接…'):transfer&&h('small',{title:transfer,role:'status'},transfer),
        h('input',{type:'file',hidden:true,ref:picker,onChange:chooseFile}),
        !target.settings&&done===target.seq&&h('button',{style:{fontSize:13},disabled:transfer==='上传中…',title:'从本机上传到当前远程项目根目录，最多 8 MiB',onClick:()=>{pinned.current=target;picker.current.click()}},icon('upload',15),'上传到项目'),
        h('small',{title:'内容只在两台设备上解密。单独的窗口不支持远程预览，两台电脑的 DSH 版本一致时才能使用'},way(target.via)+' · 端到端加密'),action('返回本机','close',close)),
      url&&h('iframe',{ref:frame,title:'远程工作区 · '+target.name,src:url,referrerPolicy:'no-referrer',sandbox:'allow-scripts allow-same-origin allow-forms allow-downloads'}),
      (error||done!==target.seq)&&h('div',{className:'dl-mask'},error||'正在打开远程工作区…',
        h('button',{className:'dl-button',onClick:close},'返回本机'))),document.body)
  }

  const card={display:'grid',gap:12,border:'1px solid #8884',borderRadius:13,padding:18,minWidth:0}
  const field={boxSizing:'border-box',width:'100%',background:'transparent',color:'inherit',font:'inherit',padding:'9px 12px',borderRadius:8,border:'1px solid #8886'}
  const line={display:'flex',alignItems:'center',gap:12,justifyContent:'space-between',flexWrap:'wrap'}
  const soft={opacity:.72}
  // Local network: this computer as a server, servers nearby, and the devices that belong together.
  function Lan({lan,act,busy}){
    const [codes,enter]=state({}),[address,edit]=state(''),[manual,open]=state(false),[sure,ask]=state('')
    if(lan.error)return h('div',{style:card},h('strong',null,'局域网'),h('div',{className:'dl-msg'},lan.error))
    const {members,nearby,servers,pairing}=lan,online=members.filter(m=>m.online).length
    const button=(label,onClick,primary,off)=>h('button',{className:'dl-button'+(primary?' dl-primary':''),disabled:busy||off,onClick},label)
    const confirm=(key,label,again,run)=>button(sure===key?again:label,()=>{if(sure===key){ask('');run()}else ask(key)})
    const ready=v=>(v||'').replace(/[^a-z0-9]/gi,'').length===8
    const join=(key,to)=>h('div',{style:{display:'flex',gap:8,flexWrap:'wrap'}},
      h('input',{className:'dl-code','aria-label':'配对码',placeholder:'对方显示的配对码',value:codes[key]||'',disabled:busy,maxLength:12,autoComplete:'off',spellCheck:false,
        style:{...field,width:190},onChange:e=>enter({...codes,[key]:e.target.value.toUpperCase()}),
        onKeyDown:e=>{if(e.key==='Enter'&&ready(codes[key])&&to)act('lan-join',{to,code:codes[key]})}}),
      button(members.length?'合并网络':'加入',()=>act('lan-join',{to,code:codes[key]}),true,!ready(codes[key])||!to))
    return h('div',{style:card},
      h('div',{style:line},h('strong',null,'局域网'),h('span',{role:'status',style:online?{color:'#119270'}:soft},members.length?'● 在线 '+online+' / '+members.length+' 台':lan.running?'● 等待设备加入':'未加入')),
      h('div',{style:soft},'同一网络里的电脑可以直接互连，不需要公网服务器。配对后的设备互为远程工作区，可以打开彼此的全部项目并执行命令，重启后保持。'),
      h('div',{style:line},h('span',null,'把这台电脑作为本地服务端'),
        h('button',{className:'dl-button'+(lan.serve?'':' dl-primary'),role:'switch','aria-checked':lan.serve,'aria-label':'本地服务端',disabled:busy,onClick:()=>act('lan-serve',{on:!lan.serve})},lan.serve?'关闭':'开启')),
      lan.running&&(pairing?h('div',{style:{display:'grid',gap:6}},
          h('div',{style:line},h('span',{className:'dl-code',style:{fontSize:26,fontWeight:600},'aria-label':'配对码'},pairing.code),button('换一个',()=>act('lan-code'))),
          h('div',{style:soft},'在另一台电脑的「设置 → DSLINK」中查找附近的服务端，选择 '+lan.name+' 并输入配对码。'+Math.max(1,Math.ceil((pairing.until-Date.now())/60000))+' 分钟内有效，可连续添加多台。'))
        :h('div',{style:line},h('span',{style:soft},'添加新设备需要配对码'),button('生成配对码',()=>act('lan-code')))),
      lan.running&&lan.addresses.length>0&&h('div',{style:soft},'本机地址 '+lan.addresses.join('、')),
      servers.length>1&&h('div',null,servers.length+' 台本地服务端已自动合并为一个网络：'+servers.map(x=>x.name).join('、')+'。关闭其中任意一台，其余设备仍保持互连。'),
      nearby.map(n=>h('div',{key:n.id,style:{display:'grid',gap:8,borderTop:'1px solid #8883',paddingTop:12}},
        h('div',null,h('strong',null,n.name),h('span',{style:soft},members.length?'　另一个局域网网络。合并后，两边的所有设备互相可见。':'　附近的本地服务端')),
        h('small',{className:'dl-code',style:{maxWidth:'none'}},'验证码 '+n.code),join(n.id,n.id))),
      manual&&h('div',{style:{display:'grid',gap:8,borderTop:'1px solid #8883',paddingTop:12}},
        h('input',{'aria-label':'对方地址',style:field,placeholder:'对方显示的本机地址，例如 192.168.1.5',value:address,disabled:busy,onChange:e=>edit(e.target.value)}),join('manual',address.trim())),
      h('div',{style:{...line,justifyContent:'flex-start'}},button(lan.searching?'正在查找…':'查找附近的服务端',()=>act('lan-find'),false,lan.searching),
        button(manual?'收起':'手动输入地址',()=>open(!manual))),
      lan.searching&&!nearby.length&&h('div',{style:soft},'没有看到对方时，请确认它已开启本地服务端，且两台电脑的防火墙允许 DSH 使用局域网。访客 Wi-Fi 通常会隔离设备。'),
      members.length>0&&h('div',{role:'group','aria-label':'局域网设备',style:{display:'grid',gap:10,borderTop:'1px solid #8883',paddingTop:12}},
        members.map(m=>h('div',{key:m.id,style:line},h('div',{style:{minWidth:0}},h('div',null,h('span',{style:{color:m.online?'#119270':'#8889'}},'● '),m.name),
          h('small',{className:'dl-code',style:{maxWidth:'none'}},m.code)),confirm(m.id,'移除','确认移除',()=>act('lan-remove',{to:m.id})))),
        h('div',{style:line},h('span',{style:soft},'移除会同步到所有设备'),confirm('leave','退出这个网络','确认退出',()=>act('lan-leave')))),
      lan.notice&&h('div',{className:'dl-msg',role:'status'},lan.notice))
  }
  // What other devices show for this computer. Permissions do not depend on it.
  function Name({info,save,busy,focus}){
    const [draft,edit]=state(),value=draft??info.called,same=value.trim()===info.called
    const done=async()=>{if(await save(value))edit()}
    return h(R.Fragment,null,
      h('div',{style:{display:'flex',gap:8,flexWrap:'wrap'}},
        h('input',{'aria-label':'本机名',value,placeholder:info.usual,disabled:busy,maxLength:40,autoComplete:'off',spellCheck:false,autoFocus:focus,style:{...field,flex:'1 1 200px',width:'auto'},
          onFocus:e=>{if(focus)e.target.select()},onChange:e=>edit(e.target.value),onKeyDown:e=>{if(e.key==='Enter'&&!e.nativeEvent.isComposing&&!same)done()}}),
        h('button',{className:'dl-button dl-primary',disabled:busy||same,onClick:done},'保存')),
      h('div',{style:soft},'其他电脑上显示的名称，保存后立即同步，已有授权不受影响。可以和其他设备重名。留空则使用「'+info.usual+'」。'))
  }
  function Prefetch(){
    useNative()
    return h('div',{style:card},h('strong',null,'远端历史'),
      h('label',{style:line},h('input',{type:'checkbox',checked:native.prefetchEnabled(),onChange:e=>native.setPrefetch(e.target.checked)}),'预取已加载会话的末页'),
      h('div',{style:soft},'关闭后，点击会话时才加载正文。较早的内容始终按需加载。'))
  }
  function Settings(){
    const [info,set]=state({}),[address,edit]=state(''),[busy,working]=state(false),[notice,note]=state(''),[time,stamp]=state('')
    const initialized=ref(false),serial=ref(0)
    async function check(save=false){
      const n=++serial.current
      try{
        const s=await api(save?'configure':'settings',{address})
        if(n!==serial.current)return
        set(s)
        if(!initialized.current||save&&!s.issue){edit(s.address||'');initialized.current=true}
        if(s.issue)note(s.issue)
        stamp(new Date().toLocaleTimeString())
      }catch{if(n===serial.current)note('无法读取本机连接状态')}
    }
    effect(()=>{
      if(busy)return
      check()
      const t=setInterval(()=>check(),2500)
      return ()=>clearInterval(t)
    },[busy])
    async function save(){
      note('');working(true)
      await check(true)
      working(false)
    }
    async function act(op,fields){
      note('');working(true)
      serial.current++
      try{
        const s=await api(op,fields)
        if(s.lan||s.metrics)set(old=>({...old,...s}))
        note(s.issue||s.error||'')
        return !s.issue&&!s.error
      }catch{note('操作失败，请重试')}
      finally{working(false)}
    }
    // What the SSH part asks for answers with more than the status.
    async function call(op,fields){
      serial.current++
      const s=await api(op,fields)
      if(s.ssh){
        const now={...s,result:undefined,failed:undefined}
        set(old=>({...old,...now}))
        // The project list follows at once, not with its next look.
        if(s.hosts)status.set(now)
      }
      return {result:s.result,failed:s.failed||(s.ssh?undefined:{message:s.error||'操作失败，请重试'})}
    }
    async function open(device,path){
      // A device that has just been connected takes a moment to say which DSH it runs.
      for(let i=0;i<100&&!opener?.settled(device);i++)await new Promise(r=>setTimeout(r,50))
      if(!opener)return '侧栏尚未就绪，请稍后重试'
      const problem=await opener(device,path)
      if(!problem)document.querySelector('[data-shortcut-modal="settings"] [data-slot="settings.close"]')?.closest('button')?.click()
      return problem
    }
    async function copy(value){
      try{await navigator.clipboard.writeText(value);note('已复制')}
      catch{note('请选中文本后手动复制')}
    }
    const display=h('div',{style:card},h('strong',null,'远端会话统计'),
      h('div',{style:soft},'选择其他设备查看本机的会话时，输入框下方显示哪些读数。数据由模型和会话提供。'),
      ...Object.entries({activity:'输出速度和轮次',usage:'用量和缓存命中率',context:'上下文窗口占用'}).map(([key,label])=>
        h('label',{key,style:line},h('input',{type:'checkbox',disabled:busy||!info.metrics,checked:info.metrics?.[key]!==false,
          onChange:e=>act('metrics',{metrics:{...info.metrics,[key]:e.target.checked}})}),label)))
    if(info.remote)return h('div',{className:'dl'},display,notice&&h('p',{role:'status'},notice))
    const status=info.self?'已连接 · '+(info.called||info.self):info.error||(info.pub||info.managed?'连接中…':'尚未配置')
    const button=(label,fn,primary=false)=>h('button',{className:'dl-button'+(primary?' dl-primary':''),disabled:busy,onClick:fn},label)
    return h('div',{className:'dl',style:{display:'grid',padding:'16px 4px 42px',gap:18,fontSize:14,lineHeight:1.6}},
      h('style',null,css),
      h(Logo,{full:true,width:156}),
      notice&&h('div',{role:'status',className:notice==='已复制'?undefined:'dl-msg'},notice),
      info.called&&h('div',{style:card},h('strong',null,'本机名'),h(Name,{info,busy,save:name=>act('rename',{name})})),
      native&&h(Prefetch),
      display,
      info.lan&&h(Lan,{lan:info.lan,act,busy}),
      ssh&&info.ssh&&h(ssh.Hosts,{ssh:info.ssh,call,copy,open,models:id=>native?native.models(id):Promise.resolve(),busy,card,line,soft,field}),
      ssh&&info.access&&h(ssh.Access,{access:info.access,act,copy,busy,card,line,soft,field}),
      preview&&info.preview&&h(preview.Settings,{info:info.preview,act,busy,card,line,soft,field}),
      h('div',{style:card},
        h('div',{style:line},h('strong',null,'公网服务端'),h('span',{role:'status',style:{color:info.self?'#119270':'inherit'}},'● '+status)),
        h('div',{style:soft},'设备不在同一网络时，经自己的服务器互连。服务器只转发密文，看不到内容，也不保存会话。'),
        info.managed?h('div',null,'当前实例使用外部 SSH 配置。保留已有密钥和连接。'):
        h(R.Fragment,null,
          h('input',{'aria-label':'服务端地址',style:field,placeholder:'粘贴服务端安装后显示的连接地址',value:address,disabled:busy,onChange:e=>edit(e.target.value)}),
          h('div',{style:soft},info.pinned?'已固定服务器指纹，指纹不符会拒绝连接。':'连接地址由服务端命令 dslink address 显示，形如 主机:端口#指纹。只填 主机:端口 时，首次连接会信任并记录指纹。'),
          h('div',{style:line},button(busy?'正在处理…':info.pub?'保存并重新连接':'生成密钥并连接',save,true),
            h('span',null,info.pub?'沿用本机密钥，重新连接会停止共享，需要再次开启':'私钥仅保存在本机'))),
        info.pub&&h(R.Fragment,null,h('div',{style:line},h('strong',null,'设备公钥'),button('复制公钥',()=>copy(info.pub))),
          h('textarea',{readOnly:true,value:info.pub,rows:3,'aria-label':'设备公钥',style:{...field,fontFamily:'monospace',resize:'vertical',wordBreak:'break-all'}}),
          info.self&&h('div',{style:soft},'服务端按设备 ID 识别本机，改名不影响它：',h('span',{className:'dl-code',style:{maxWidth:'none',overflowWrap:'anywhere'}},info.self)),
          !info.self&&h(R.Fragment,null,h('div',null,'请在服务端以管理员身份执行登记命令。登记成功后，本机会自动重连。'),
            button('复制服务端登记命令',()=>copy("dslink register '"+info.pub+"'"+(info.register?' '+info.register:'')))))),
      info.lan?.code&&h('div',{style:card},h('div',{style:line},h('strong',null,'本机验证码'),h('span',{className:'dl-code'},info.lan.code)),
        h('div',{style:soft},'设备之间端到端加密。想确认没有被冒充时，核对其他电脑上为本机显示的验证码，应与这里完全一致。')),
      h('div',{style:soft},'自动刷新 · '+(time||'检测中')))
  }
  function Entry({wide}){
    const data=follow(status.subscribe,status.get),{set}=status,states=useNative()
    const [catalogs,catalog]=state({}),[dialog,show]=state(''),[err,fail]=state('')
    const [mount,place]=state(null),[target,select]=state(null),[fold,collapse]=state({}),[more,expand]=state({})
    const [destination,choose]=state(''),[path,edit]=state(''),[rev,refresh]=state(0),[project,extend]=state()
    const seq=ref(0),current=ref(null)
    current.current=target
    function close(){
      const old=current.current
      select(null)
      if(old?.settings)native?.settingsChanged(old.host).catch(()=>{})
    }
    function settings(k){
      select({seq:++seq.current,host:k.id,name:k.name,via:k.via,settings:true,title:'远端设置 · 更改将保存在 '+k.name})
    }
    const hosts=data.hosts||[],byId=Object.fromEntries(hosts.map(d=>[d.id,d]))
    // Devices with the same DSH version are part of the page. The others are listed here with their projects.
    const inside=states.filter(k=>k.mode!=='window'),apart=hosts.filter(d=>!inside.some(k=>k.id===d.id))
    const ids=apart.map(d=>d.id).join(',')
    const reload=()=>refresh(v=>v+1)
    effect(()=>{
      const find=()=>place(document.querySelector('[data-slot="sidebar.workspaces"]')?.parentElement)
      find()
      const ro=new MutationObserver(()=>{if(!document.querySelector('.dl-list'))find()})
      const side=document.querySelector('[data-slot="sidebar"]')
      if(side)ro.observe(side,{childList:true,subtree:true})
      return ()=>ro.disconnect()
    },[wide])
    // DSH's own workspaces get all the height that its navigation above and the devices below leave.
    effect(()=>{
      const box=mount?.parentElement,own=mount?.querySelector('.dl-list')
      if(!box||!own)return
      const above=mount.getBoundingClientRect().top-box.getBoundingClientRect().top+box.scrollTop
      document.documentElement.style.setProperty('--dl-room',Math.round(above+own.offsetHeight+16)+'px')
    })
    // DSH expands rows in memory. Ask for one more page only on an
    // explicit expansion or a scroll approaching the end, never on mount.
    effect(()=>{
      const root=mount?.querySelector('[data-slot="sidebar.workspaces"]')
      if(!root||!wide||!native)return
      const expand=e=>{
        const row=e.target.closest('[data-row-key]')
        const key=row?.dataset.rowKey
        if(!key||row.getAttribute('aria-expanded')!=='false')return
        const id=key.slice(key.indexOf(':')+1),d=native.of(id)
        if(!d?.more)return
        const w=d.items.find(x=>x.workspaceId===id)
        if(!w?.sessionIds.some(x=>!d.sessions.has(x)))return
        if(key.startsWith('overflow:')||key.startsWith('workspace:')&&!w.sessionIds.some(x=>d.sessions.has(x)))native.more(d.id,id)
      }
      const scroll=e=>{
        const box=e.target
        if(!box.scrollTop||box.scrollHeight-box.clientHeight-box.scrollTop>44)return
        for(const k of states)if(k.more&&!k.offline&&!k.paging&&!k.listError)native.more(k.id)
      }
      root.addEventListener('click',expand,true);root.addEventListener('scroll',scroll,true)
      return ()=>{root.removeEventListener('click',expand,true);root.removeEventListener('scroll',scroll,true)}
    },[mount,wide,states])
    // DSH's folder picker shows the folders of this computer. For a workspace of another device, ask for a path there.
    effect(()=>{
      if(!native)return
      const press=e=>{
        const list=e.target.closest?.('button')?.previousElementSibling
        const w=list?.matches('ul:has(> [data-project-folder])')&&native.edited()
        if(!w)return
        e.preventDefault();e.stopPropagation()
        const shown=[...list.children].map(row=>row.querySelector('[title]')?.title)
        if(shown.join('\n')!==w.paths.join('\n'))return services('contextMenus')?.notify('请先保存对目录的修改，再添加文件夹')
        extend(w);edit('');fail('');show('folder')
      }
      window.addEventListener('click',press,true)
      return ()=>window.removeEventListener('click',press,true)
    },[])
    async function addFolder(){
      if(!path.trim())return
      try{await native.addFolder(project.id,path.trim());show('');fail('')}
      catch(e){fail('添加失败。'+(e.message||'请重试。'))}
    }
    // The connection is kept for a while when a device drops out, so the open window is too.
    effect(()=>{
      const to=current.current?.host
      if(to&&!data.hosts?.some(d=>d.id===to)&&!data.opened?.includes(to))close()
    },[data])
    effect(()=>{
      let ok=true,t
      async function load(){
        await Promise.all(apart.map(async ({id})=>{
          let got={}
          try{got=await api('catalog',{to:id})}catch{}
          if(ok)catalog(old=>({...old,[id]:got.workspaces||{problem:got.problem||'读取失败，请稍后重试'}}))
        }))
        if(ok)t=setTimeout(load,document.hidden?45000:15000)
      }
      load()
      return ()=>{ok=false;clearTimeout(t)}
    },[ids,rev])
    function go(host,w,session,dir){
      const next={seq:++seq.current,host,name:byId[host]?.name||'',via:byId[host]?.via,workspace:w?.id,session,title:w?.title,pathLabel:w?.path,path:dir}
      select(next)
      show('');fail('')
    }
    // Opens a directory of another device, inside this page when it can be.
    async function add(id,dir){
      if(!inside.some(k=>k.id===id&&k.mode==='native'))return go(id,null,null,dir)
      try{
        const workspace=await native.add(id,dir)
        for(let i=0;i<40&&!services('workspaces').list.getSnapshot().items.some(w=>w.workspaceId===workspace);i++)await new Promise(r=>setTimeout(r,50))
        show('');fail('');close()
        await services('uiWorkspace').openWorkspace(workspace)
      }catch(e){const why='打开失败，请检查路径是否存在。'+(e.message||'');fail(why);return why}
    }
    effect(()=>{opener=Object.assign(add,{settled:id=>states.some(k=>k.id===id&&k.mode!=='checking')});return ()=>{if(opener===add)opener=undefined}})
    function success(m){
      select(old=>old&&old.seq===m.seq?{...old,session:m.session,workspace:m.workspace,title:m.title,pathLabel:m.path,path:undefined}:old)
      reload()
    }
    async function act(op,to){
      try{
        const s=await api(op,{to})
        if(!s.hosts)fail(s.error||'操作失败，请重试')
        else{set(s);fail(s.issue||'');if(!s.issue)show('');if(to===current.current?.host)close()}
      }catch{fail('操作失败，请重试')}
    }
    async function trust(name,code){
      try{const s=await api('trust',{to:name,code});if(s.hosts){set(s);reload()}}catch{fail('操作失败，请重试')}
    }
    async function permit(ids){
      set({...data,allow:ids})
      try{
        const s=await api('allow',{allow:ids})
        if(!s.hosts)fail(s.error||'保存失败，请重试')
        else{set(s);fail(s.issue||'')}
      }catch{fail('保存失败，请重试')}
    }
    if(data.remote)return h('span',{style:{fontSize:12}},wide?'远程执行':'↗')
    const allowed=data.allow||[],clients=data.clients||[],codes=data.codes||{},changed=Object.entries(data.changed||{}),called=id=>{
      const name=data.names?.[id]
      return !name||name===id?id:name+'（ID '+(/^[0-9a-f]{8}-/.test(id)?id.slice(0,8):id)+'）'
    },mates=data.lan?.members||[]
    const candidates=[...new Set([...allowed,...clients])].filter(id=>id!==data.self)
    const change=k=>collapse(old=>({...old,[k]:!old[k]}))
    // SSH hosts that are not connected. One that is appears as the device it is.
    const waiting=(data.ssh?.enabled?data.ssh.hosts:[]).filter(x=>x.instanceId&&x.mode!=='removed'&&x.state!=='on'&&!hosts.some(d=>d.id===x.deviceId))
    const devices=inside.filter(k=>!(k.offline&&ssh&&waiting.some(x=>x.deviceId===k.id))).map(k=>h('div',{key:k.id,className:'dl-device','data-off':k.offline||k.mode!=='native'?'':undefined,
      title:k.mode==='native'?k.name+' 的项目在上方的工作区里，名称后带有「'+k.name+'」':k.note||''},
      h('i'),label(k.name),h('small',null,k.mode!=='native'?k.note||'正在连接…':k.offline?'离线，正在重连':way(k.via)),
      k.mode==='native'&&!k.offline&&(k.more||k.listError)&&h('button',{className:'dl-icon',disabled:k.paging,
        title:k.listError?'重试加载':'加载更早会话', 'aria-label':'加载 '+k.name+' 的更早会话',
        onClick:()=>k.listError&&!k.more?native.retry(k.id):native.more(k.id)},k.paging?'…':icon(k.listError?'sync':'down',14)),
      k.mode==='native'&&k.settings&&!k.offline&&action('打开 '+k.name+' 的远端设置','settings',()=>settings(k))))
    async function reconnect(x){
      try{const s=await api(x.state==='waiting'||x.state==='connecting'?'ssh.disconnect':'ssh.connect',{hostId:x.id});if(s.hosts)set(s);else fail(s.error||'操作失败，请重试')}
      catch{fail('操作失败，请重试')}
    }
    const sshRows=ssh?waiting.map(x=>h('div',{key:x.id,className:'dl-device','data-off':'',title:x.target+(x.error?' · '+x.error.message:'')},
      h('i'),text(x.label),h('small',null,x.error&&x.state==='attention'?'需要处理':ssh.stateText(x)),
      action((x.state==='waiting'||x.state==='connecting'?'取消连接 ':'通过 SSH 连接 ')+x.label,x.state==='waiting'||x.state==='connecting'?'close':'sync',()=>reconnect(x)))):[]
    const projects=apart.flatMap(({id:host,name,via})=>{
      const why=states.find(k=>k.id===host)?.note
      return [...why?[h('div',{className:'dl-path',key:host+'/why'},name+' · '+why)]:[],...rowsOf(host,name,via)]
    })
    function rowsOf(host,name,via){
      const rows=catalogs[host],where=name+(via==='lan'?'（局域网）':'')
      if(!rows?.length)return [h('div',{className:'dl-path',key:host},name+' · '+(rows?.problem||(rows?'尚未添加目录':'正在读取…')))]
      return rows.map(w=>{
        const key=host+'/'+w.id
        const chosen=target?.host===host&&target.workspace===w.id
        const list=w.sessions
        const visible=more[key]?list:list.filter((s,i)=>i<5||(chosen&&s.id===target.session))
        return h('div',{key,'data-remote-host':host},
          h('div',{className:'dl-row','data-current':chosen?'':undefined},
            h('button',{title:where+' · '+w.path,onClick:()=>list.length?change(key):go(host,w),'aria-expanded':!fold[key]},
              icon(fold[key]?'folder':'opened'),text(w.title==='default-workspace'?'默认工作区':w.title),h('small',null,name)),
            action('新建远程会话 · '+w.title,'plus',()=>go(host,w))),
          !fold[key]&&visible.map(s=>h('div',{key:s.id,className:'dl-row dl-session'+(chosen&&target.session===s.id?' dl-on':'')},
            h('button',{onClick:()=>go(host,w,s.id),title:s.title,'aria-current':chosen&&target.session===s.id?'page':undefined},
              s.running&&h('span',{className:'dl-live'},'●'),text(s.title),h('small',null,age(s.time))))),
          !fold[key]&&list.length>5&&h('button',{className:'dl-more',onClick:()=>expand(old=>({...old,[key]:!old[key]}))},more[key]?'收起':'全部 '+list.length+' 条会话'))
      })
    }
    const header=h('div',{className:'dl-title'},
      h('button',{'aria-expanded':!fold.all,onClick:()=>change('all')},h(Logo,null),'远程设备',icon(fold.all?'right':'down',13)),
      apart.length>0&&action('刷新远程项目','sync',reload),action('连接与共享','settings',()=>show('manage')),
      action('添加远程目录','add',()=>{choose(hosts[0]?.id||'');edit('');show('add')}))
    const empty=h('div',{key:'empty',className:'dl-path'},mates.length||data.lan?.running?'暂无其他设备在线':data.error||data.problem||(data.self?'暂无可访问的在线设备':'等待 SSH 连接…'))
    // This computer comes first, under the name that the others see. One click changes it.
    const self=data.called&&h('div',{key:'self',className:'dl-device','data-off':data.self||mates.length||data.lan?.running?undefined:''},
      h('i'),h('button',{className:'dl-self',title:'更改本机名 · '+data.called,'aria-label':'更改本机名，现在是 '+data.called,onClick:()=>{fail('');show('name')}},text(data.called),icon('edit',13)),h('small',null,'本机'))
    async function rename(name){
      try{
        const s=await api('rename',{name})
        if(!s.hosts)fail(s.error||'操作失败，请重试')
        else{set(s);fail(s.issue||'');if(!s.issue)show('');return !s.issue}
      }catch{fail('操作失败，请重试')}
    }
    const list=wide&&mount&&createPortal(h('section',{className:'dl dl-list','aria-label':'远程设备','data-projects':projects.length&&!fold.all?'':undefined},header,!fold.all&&[
      (self||devices.length+sshRows.length>0)&&h('div',{key:'devices',className:'dl-devices'},self,devices,sshRows),
      ...devices.length||sshRows.length||projects.length?projects:[empty]]),mount)
    const btn=(label,onClick,primary)=>h('button',{className:'dl-button'+(primary?' dl-primary':''),onClick},label)
    const keys=e=>{
      if(dialog!=='folder'&&dialog!=='name')return
      // DSH's own dialog is open below and would take them.
      e.stopPropagation()
      if(e.nativeEvent.isComposing)return
      if(e.key==='Escape')show('')
      if(dialog==='folder'&&e.key==='Enter'&&e.target.tagName==='INPUT')addFolder()
    }
    const modal=dialog&&createPortal(h('div',{className:'dl dl-dialog',onClick:()=>show(''),onKeyDown:keys},
      h('div',{className:'dl-box',role:'dialog','aria-modal':true,onClick:e=>e.stopPropagation()},
        h('div',{className:'dl-bar'},h(Logo,{width:32}),h('strong',{className:'dl-text'},dialog==='add'?'添加远程目录':dialog==='folder'?'添加 '+project.device+' 上的文件夹':dialog==='name'?'更改本机名':'连接与共享'),action('关闭','close',()=>show(''))),
        dialog==='add'?(hosts.length?h(R.Fragment,null,
          h('select',{'aria-label':'远程主机',value:destination,onChange:e=>choose(e.target.value)},...hosts.map(d=>h('option',{value:d.id,key:d.id},d.name))),
          h('input',{autoFocus:true,'aria-label':'远程目录',placeholder:'远程已有目录的绝对路径',value:path,onChange:e=>edit(e.target.value)}),
          h('p',null,'该目录须已在目标主机上存在。添加后会打开远端会话。'),
          btn('添加并打开',()=>{if(path.trim()&&byId[destination])add(destination,path.trim())},true)):empty):
        dialog==='folder'?h(R.Fragment,null,
          h('input',{autoFocus:true,'aria-label':'远程文件夹',placeholder:'文件夹在 '+project.device+' 上的绝对路径',value:path,onChange:e=>edit(e.target.value)}),
          h('p',null,'添加后立即保存，已有会话从下一轮开始使用。'),btn('添加',addFolder,true)):
        dialog==='name'?h(Name,{info:data,save:rename,focus:true}):
        h(R.Fragment,null,
          data.called&&h('div',{className:'dl-bar'},text('本机名 · '+data.called),btn('更改',()=>{fail('');show('name')})),
          mates.length>0&&h('p',null,'局域网 · 与 '+mates.length+' 台设备互相共享（'+mates.map(m=>m.name).join('、')+'），可在 设置 → DSLINK 中移除'),
          h('p',null,data.self?'公网 · 已连接，在线 '+data.online.length+' 台':'公网 · '+(data.error||data.problem||'正在连接')),
          changed.map(([name,code])=>h('div',{key:'changed-'+name,style:{display:'grid',gap:8}},
            h('p',{className:'dl-msg'},called(name)+' 的身份与上次不同，已拒绝连接。若它重装过系统或插件，请核对它「设置 → DSLINK」中的本机验证码是否为：'),
            h('p',{className:'dl-code'},code),btn('验证码一致，重新信任',()=>trust(name,code)))),
          ...hosts.filter(d=>native).map(d=>h('div',{key:'stop-'+d.id,className:'dl-bar'},label(d.name),h('small',null,way(d.via)),h('button',{className:'dl-button',title:'停止所有连接方式，直到你在这里恢复',onClick:async()=>{const s=await api('device.stop',{deviceId:d.id,name:d.name}).catch(()=>({}));if(s.hosts)set(s);else fail('操作失败，请重试')}},'断开此设备'))),
          ...(data.ssh?.paused||[]).map(p=>h('div',{key:'paused-'+p.id,className:'dl-bar'},text(p.name+' · 已停止'),h('button',{className:'dl-button',onClick:async()=>{const s=await api('device.resume',{deviceId:p.id}).catch(()=>({}));if(s.hosts)set(s);else fail('操作失败，请重试')}},'恢复'))),
          ...(data.opened||[]).map(host=>h('div',{key:host,className:'dl-bar'},label('已打开 · '+(byId[host]?.name||host)),btn('断开',()=>act('close',host)))),
          candidates.length?h('div',{role:'group','aria-label':'允许访问本机的设备',style:{display:'grid',gap:8}},
            h('p',null,'允许经公网访问本机的设备。开启共享后，勾选的设备可完全控制本机 DSH。'),
            candidates.map(id=>h('label',{key:id,style:{display:'flex',gap:8,alignItems:'center'}},
              h('input',{type:'checkbox',checked:allowed.includes(id),onChange:e=>permit(e.target.checked?[...allowed,id]:allowed.filter(x=>x!==id))}),
              h('span',{style:{minWidth:0}},h('span',null,called(id)+(clients.includes(id)?'':'（离线）')),codes[id]&&h('small',{className:'dl-code',style:{display:'block',maxWidth:'none'},title:'应与该设备「设置 → DSLINK」中的本机验证码一致'},codes[id]))))):
            data.self?h('p',null,'没有其他设备在线。让另一台设备连接同一服务端后，可在这里授权它访问本机。'):null,
          data.active?.length&&!data.sharing?h('p',null,'已连接到本机 · '+data.active.join('、')):null,
          data.sharing?h(R.Fragment,null,h('p',null,'已连接到本机 · '+(data.active?.join('、')||'无')),btn('停止共享',()=>act('stop'))):
          dialog==='confirm'?h(R.Fragment,null,h('p',{className:'dl-msg'},'这些设备将获得当前 DSH 实例的完整权限，包括所有项目、文件、命令和浏览器工具。重启 DSH 后仍保持共享，直到你点「停止共享」。'),btn('确认共享整个实例',()=>act('start'),true)):
            data.allow?.length?btn('开启本机共享…',()=>show('confirm')):null),
        err&&h('p',{className:'dl-msg'},err))),document.body)
    return h(R.Fragment,null,h('style',null,css),list,modal,
      target&&h(Panel,{key:target.host,target,lost:!byId[target.host],close,success}),
      (!wide||!mount||data.sharing)&&h('div',{className:'dl'},h('button',{onClick:()=>show('manage'),title:'连接与共享','aria-label':wide?undefined:'连接与共享',className:'dl-row'},h(Logo,null),wide&&(data.sharing?'正在共享本机':'远程设备'))))
  }
  return {show(ctx,shared){
    ({native,status,api,preview,ssh}=shared)
    services=name=>ctx.get(name)
    if(shared.parent){
      ctx.inject(['slots'],({slots})=>slots.inject('settings.section',()=>slots.register({name:'settings.section',id:'dslink',order:26,label:()=> 'DSLINK'},Settings)))
      ctx.effect(()=>remote(ctx,shared.parent),'dsh-link: embedded workspace')
      return
    }
    ctx.inject(['slots'],({slots})=>{
      slots.inject('conversation.input.dock',()=>slots.register({name:'conversation.input.dock',id:'dslink-away',order:-10},Away))
      slots.inject('settings.section',()=>slots.register({name:'settings.section',id:'dslink',order:26,label:()=> 'DSLINK'},Settings))
      slots.inject('sidebar.footer.action',()=>slots.register({name:'sidebar.footer.action',id:'dsh-link',order:100,label:'远程设备'},Entry))
    })
  }}
}})
