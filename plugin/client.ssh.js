// SSH hosts on the settings page: adding one step by step, and what can be done with those that are there.
// Every decision is made by ssh-host.js on this computer. This only shows it and passes the user's choices on.
window.__ModuleLoader__.load({id:'dsh-dslink',chunk:'client.ssh.js',factory:require=>{
  const R=require('react'),h=R.createElement,{useState:state,useEffect:effect,useRef:ref}=R
  const good='#119270',tick={width:'auto',flex:'none',margin:0},choice={display:'flex',gap:8,alignItems:'baseline'},part={display:'grid',gap:10,borderTop:'1px solid #8883',paddingTop:12},mono={maxWidth:'none',overflowWrap:'anywhere',whiteSpace:'normal'}
  const MB=n=>Math.round(n/1e6)+' MB'
  const stages={recheck:'重新核对主机与环境',package:'获取并核实安装包',upload:'传输到远端',unpack:'远端校验并解包',preflight:'试运行新版本',switch:'切换版本',start:'启动服务',verify:'核对设备身份与连接',commit:'完成',stop:'停止服务',uninstall:'卸载'}
  const flow={install:['recheck','package','upload','unpack','preflight','switch','start','verify','commit'],reuse:['recheck','verify'],start:['recheck','switch','start','verify']}
  const stateText=x=>x.mode==='removed'?'已卸载':x.paused?'已停止，不会自动连接':x.state==='on'?'● 已连接':x.state==='connecting'?'正在连接…':x.state==='waiting'?'网络中断，'+Math.max(1,Math.ceil((x.retryAt-Date.now())/1000))+' 秒后重试':x.state==='attention'?'需要处理':x.instanceId?'未连接':'接入未完成'

  /* call(op,fields)  {result,failed}, after the page has taken in the new status
     open(device,path) opens a directory of a device
     models(device)   whether that device has a model that can be used, undefined when it cannot be told */
  function Hosts({ssh,call,copy,open,models,busy,card,line,soft,field}){
    const [wizard,start]=state(),[more,expand]=state(''),[ask,confirm]=state(),[note,tell]=state(''),[calling,work]=state(false)
    const off=busy||calling,working=x=>x.operation?.state==='running'
    async function run(op,fields){
      work(true);tell('')
      try{const r=await call(op,fields);if(r.failed)tell(r.failed.message);return r}
      catch{tell('操作失败，请重试');return {failed:{}}}
      finally{work(false)}
    }
    const button=(label,onClick,primary,no)=>h('button',{type:'button',className:'dl-button'+(primary?' dl-primary':''),disabled:off||no,onClick},label)
    const command=text=>h('div',{style:{...line,flexWrap:'nowrap',alignItems:'flex-start'}},h('code',{className:'dl-code',style:{...mono,letterSpacing:0,fontSize:12}},text),h('span',{style:{flex:'none'}},button('复制',()=>copy(text))))
    if(ssh.problem)return h('div',{style:card},h('strong',null,'SSH 主机'),h('div',{className:'dl-msg'},ssh.problem))
    async function plan(op,x){
      const {result}=await run('ssh.'+op,{hostId:x.id})
      if(result)confirm({op,host:x,...result})
    }
    const question=ask&&h('div',{role:'alertdialog','aria-label':'确认',style:{...part,gap:8}},
      ask.op==='revoke'?h(R.Fragment,null,h('strong',null,'撤销本机对 '+ask.host.label+' 的接入授权'),
        h('div',null,'远端确认后会删除本机的授权，并关闭相关的连接和预览。同一台设备的其他连接方式也会一起停止，直到你主动恢复。SSH 账户的登录权仍由主机管理员管理。')):
      ask.op==='forget'?h(R.Fragment,null,h('strong',null,'从本机移除 '+ask.host.label),
        h('div',null,'删除本机的这条记录和核对过的主机指纹。远端的项目、服务和你自己的 SSH 密钥都不受影响。'),
        ask.host.granted&&h('div',{className:'dl-msg'},'远端仍会允许这台电脑接入。想一并收回，请先撤销授权。')):
      h(R.Fragment,null,h('strong',null,(ask.op==='stop'?'停止':'卸载')+' '+ask.host.label+' 上的托管实例'),
        h('div',null,!ask.known?'现在没有连接，无法得知是否有任务在运行。':ask.sessions.length?'正在运行的 '+ask.sessions.length+' 个会话会中断：'+ask.sessions.join('、'):'没有正在运行的会话。'),
        ask.devices?.length>0&&h('div',{className:'dl-msg'},'其他设备也会断开：'+ask.devices.join('、')),
        ask.removes.length>0&&h('div',{style:soft},'将移除 '+ask.removes.join('、')),h('div',{style:soft},'会保留 '+ask.keeps.join('、')),
        ask.op==='uninstall'&&h('div',{style:soft},'卸载后所有设备都不能再接入。重新安装会沿用保留的会话，并重新确认授权。')),
      h('div',{style:{...line,justifyContent:'flex-start'}},
        button(ask.op==='revoke'?'确认撤销':ask.op==='forget'?'确认移除':ask.op==='stop'?'确认停止':'确认卸载',async()=>{const x=ask;confirm();await run('ssh.'+x.op,{hostId:x.host.id,planId:x.planId})},true),
        button('取消',()=>confirm())))
    return h('div',{style:card},
      h('div',{style:line},h('strong',null,'SSH 主机'),h('span',{role:'status',style:ssh.hosts.some(x=>x.state==='on')?{color:good}:soft},ssh.hosts.length?'已添加 '+ssh.hosts.length+' 台':'未添加')),
      h('div',{style:soft},'把一台能用 SSH 登录的 Linux 主机加入工作区。连接方向只从本机到远端，远端不会因此能访问这台电脑。项目、会话和模型配置都留在远端。'),
      note&&!ssh.hosts.some(x=>x.error?.message===note)&&h('div',{className:'dl-msg',role:'status'},note),
      ssh.hosts.map(x=>h('div',{key:x.id,style:part,'data-ssh-host':x.id},
        h('div',{style:line},h('div',{style:{minWidth:0}},h('div',null,h('strong',null,x.label),h('span',{style:x.state==='on'?{color:good}:x.state==='attention'?{color:'#c6633c'}:soft},'　'+stateText(x))),
          h('small',{className:'dl-code',style:{...mono,letterSpacing:0}},x.target)),
          h('div',{style:{display:'flex',gap:8}},
            !x.instanceId||x.mode==='removed'?button(x.instanceId?'重新安装':'继续接入',()=>start({hostId:x.id}),true,working(x)):
              ['on','connecting','waiting'].includes(x.state)?button(x.state==='on'?'断开':'取消',()=>run('ssh.disconnect',{hostId:x.id})):button(x.paused?'恢复并连接':'连接',()=>run('ssh.connect',{hostId:x.id}),true,working(x)),
            button(more===x.id?'收起':'更多',()=>expand(more===x.id?'':x.id)))),
        working(x)&&!wizard&&h('div',{style:soft},'正在进行：'+(stages[x.operation.stage]||'')+'…'),
        x.operation?.state==='failed'&&!wizard&&x.operation.error.message!==x.error?.message&&h('div',{className:'dl-msg',role:'status'},'上次操作没有完成：'+x.operation.error.message),
        x.error&&h('div',{className:'dl-msg',role:'status'},x.error.message),
        x.error?.code==='DEVICE_DENIED'&&h(Allow,{x,command,soft}),
        ['HOST_KEY_CHANGED','PEER_CHANGED'].includes(x.error?.code)&&h('div',{style:{...line,justifyContent:'flex-start'}},button('重新核对',()=>start({hostId:x.id,renew:x.error.code==='HOST_KEY_CHANGED'}),true),
          h('span',{style:soft},'核对之前，不会改用其他方式连接这台设备。放弃 SSH 请点「断开」。'),button('断开',()=>run('ssh.disconnect',{hostId:x.id}))),
        x.state==='on'&&h(Project,{device:x.deviceId,open,models,field,soft,button}),
        more===x.id&&h('div',{style:{display:'grid',gap:10}},
          h('small',{style:mono},'主机指纹 '+x.fingerprint+(x.code?'　设备验证码 '+x.code:'')+(x.mode?'　'+(x.mode==='reuse'?'主机上已有的 DSH':'由 DSLINK 托管'):'')),
          x.instanceId&&h('label',{style:choice},h('input',{type:'checkbox',style:tick,checked:x.autoConnect,disabled:off,onChange:e=>run('ssh.option',{hostId:x.id,autoConnect:e.target.checked})}),'打开 DSH 时自动连接'),
          x.instanceId&&h('label',{style:choice},h('input',{type:'checkbox',style:tick,checked:x.sshOnly,disabled:off,onChange:e=>run('ssh.option',{hostId:x.id,sshOnly:e.target.checked})}),'只用 SSH 连接这台设备，不自动改走局域网或公网中转'),
          h('div',{style:{...line,justifyContent:'flex-start'}},
            button('检查环境与更新',()=>start({hostId:x.id}),false,working(x)),
            x.granted&&button('撤销本机授权',()=>confirm({op:'revoke',host:x}),false,working(x)),
            x.mode==='managed'&&button('停止实例',()=>plan('stop',x),false,working(x)),x.mode==='managed'&&button('卸载实例',()=>plan('uninstall',x),false,working(x)),
            button('从本机移除',()=>confirm({op:'forget',host:x}),false,working(x)))),
        ask?.host.id===x.id&&question)),
      ssh.paused.map(p=>h('div',{key:p.id,style:{...part,...line,display:'flex'}},h('span',null,p.name+' 已停止',h('span',{style:soft},'　所有连接方式都不会使用')),button('恢复',()=>run('device.resume',{deviceId:p.id})))),
      ssh.left.map(x=>h('div',{key:x.id,style:part},h('div',{className:'dl-msg'},x.label+'（'+x.target+'）已从本机移除，但它可能仍允许这台电脑接入。可在那台主机上运行：'),command(x.command),h('div',{style:line},button('知道了',()=>run('ssh.dismiss',{hostId:x.id}))))),
      wizard?h(Wizard,{key:(wizard.hostId||'new')+(wizard.renew||''),begin:wizard,ssh,call,copy,open,models,command,close:()=>start(),line,soft,field}):
        h('div',{style:{...line,justifyContent:'flex-start'}},button('添加 SSH 主机',()=>start({}),!ssh.hosts.length,!ssh.enabled)),
      h('div',{style:{...part,gap:6}},[['enabled','启用 SSH 主机接入'],['install','允许在确认后自动安装到远端']].map(([k,label])=>h('label',{key:k,style:choice},
        h('input',{type:'checkbox',style:tick,checked:ssh[k],disabled:off,onChange:e=>run('ssh.settings',{[k]:e.target.checked})}),label))))
  }
  function Allow({x,command,soft}){
    return h('div',{style:{display:'grid',gap:6}},h('div',{style:soft},'请在 '+x.label+' 上打开它的 DSH「设置 → DSLINK → 允许通过 SSH 接入」，核对验证码后允许。没有屏幕的主机可以用同一账户运行：'),x.allow&&command(x.allow))
  }
  // Which project to open. The remote DSH decides whether the directory exists.
  function Project({device,open,models,field,soft,button}){
    const [path,edit]=state(''),[ready,learn]=state(),[note,tell]=state('')
    effect(()=>{let on=true,t;const look=async n=>{const v=await models(device).catch(()=>{});if(!on)return;learn(v);if(v===undefined&&n<8)t=setTimeout(look,1000,n+1)};look(0);return ()=>{on=false;clearTimeout(t)}},[device])
    const go=async()=>{tell('');const e=await open(device,path.trim());if(e)tell(e)}
    return h('div',{style:{display:'grid',gap:6}},h('div',{style:{display:'flex',gap:8,flexWrap:'wrap'}},
      h('input',{'aria-label':'远端目录',placeholder:'远端已有目录的绝对路径，例如 /home/dev/project',value:path,style:{...field,flex:'1 1 220px',width:'auto'},spellCheck:false,onChange:e=>edit(e.target.value),onKeyDown:e=>{if(e.key==='Enter'&&path.trim())go()}}),
      button('打开项目',go,true,!path.trim())),
      ready===false&&h('div',{style:soft},'远端还没有配置模型。文件和终端可以直接使用；要开始对话，请在左侧「远程设备」中打开它的远端设置，添加模型。本机的密钥不会复制过去。'),
      note&&h('div',{className:'dl-msg',role:'status'},note))
  }

  function Wizard({begin,ssh,call,copy,open,models,command,close,line,soft,field}){
    const [step,go]=state(begin.hostId&&!begin.renew?'check':begin.hostId?'reading':'form'),[hostId,own]=state(begin.hostId)
    const [form,fill]=state({label:'',user:'',host:'',port:'22'}),[seen,see]=state(),[typed,type]=state(''),[sure,vow]=state(false)
    const [logins,list]=state(),[login,pick]=state(''),[plan,hold]=state(),[choice,choose]=state(''),[task,track]=state(),[note,tell]=state(''),[busy,work]=state(false)
    const live=ref(true),x=ssh.hosts.find(y=>y.id===hostId)
    effect(()=>()=>{live.current=false},[])
    async function run(op,fields,then){
      work(true);tell('')
      try{const {result,failed}=await call(op,fields);if(!live.current)return;if(failed)tell(failed.message);else await then(result);return failed}
      catch{if(live.current)tell('操作失败，请重试')}
      finally{if(live.current)work(false)}
    }
    const inspect=fields=>run('ssh.inspect',fields,r=>{see(r);type('');vow(false);if(r.state==='trusted'&&r.source==='dslink'){own(r.hostId);go('check')}else go('verify')})
    effect(()=>{if(step==='reading')inspect({hostId})},[step])
    effect(()=>{if(step==='check'&&!logins)run('ssh.identities',{},r=>{list(r.identities);pick(old=>old||(r.identities.find(i=>i.ref===x?.identity)||r.identities.find(i=>i.ready))?.ref||'')})},[step])
    // The operation goes on without this page. Coming back finds it again.
    effect(()=>{
      if(step!=='work'||!task||task.state!=='running')return
      const t=setTimeout(async()=>{try{const {result}=await call('ssh.status',{operationId:task.id});if(live.current&&result?.operation)track(result.operation)}catch{if(live.current)track({...task})}},500)
      return ()=>clearTimeout(t)
    },[step,task])
    const button=(label,onClick,primary,no)=>h('button',{type:'button',className:'dl-button'+(primary?' dl-primary':''),disabled:busy||no,onClick},label)
    const row=(...c)=>h('div',{style:{...line,justifyContent:'flex-start'}},...c),fact=(k,v)=>v&&h('div',{key:k,style:{display:'grid',gridTemplateColumns:'96px minmax(0,1fr)',gap:10}},h('span',{style:soft},k),h('span',{style:{overflowWrap:'anywhere'}},v))
    const titles={form:'添加 SSH 主机',reading:'核对主机',verify:'核对主机',check:'检查环境',confirm:'确认接入',work:'安装与启动'}
    const input=(key,label,placeholder,width)=>h('label',{style:{display:'grid',gap:4,flex:width||'1 1 160px',minWidth:0}},h('span',{style:soft},label),
      h('input',{value:form[key],placeholder,disabled:busy,autoComplete:'off',spellCheck:false,inputMode:key==='port'?'numeric':undefined,style:field,onChange:e=>fill({...form,[key]:e.target.value}),onKeyDown:e=>{if(e.key==='Enter')inspect(form)}}))
    const page={
      form:()=>h(R.Fragment,null,
        h('div',{style:{display:'flex',gap:10,flexWrap:'wrap'}},input('label','显示名','例如 gpu-01'),input('user','用户名','普通账户，例如 dev')),
        h('div',{style:{display:'flex',gap:10,flexWrap:'wrap'}},input('host','主机','域名或 IP 地址','3 1 200px'),input('port','端口','22','1 1 80px')),
        h('div',{style:soft},'使用本机已有的 SSH 密钥登录，不需要输入密码。不会读取或修改你的 SSH 配置。'),
        row(button('下一步',()=>inspect(form),true,!form.host.trim()||!form.user.trim()),button('取消',close))),
      reading:()=>row(h('span',{style:soft},busy?'正在读取主机指纹…':''),!busy&&button('重试',()=>inspect({hostId}),true),button('取消',close)),
      verify:()=>h(R.Fragment,null,
        fact('目标',seen.target),fact('密钥类型',seen.type),fact('主机指纹',h('span',{className:'dl-code',style:{letterSpacing:0}},seen.fingerprint)),seen.previous&&fact('核对过的',h('span',{className:'dl-code',style:{letterSpacing:0}},seen.previous)),
        seen.state==='trusted'?h('div',null,'这个指纹与你自己的 SSH 记录（known_hosts）完全一致，可以直接使用。'):
        h(R.Fragment,null,
          seen.state==='changed'?h('div',{className:'dl-msg'},seen.revoked?'你的 SSH 记录把这个密钥标为已吊销。请不要连接，先联系主机管理员。':'这台主机的身份与之前核对过的不同。可能是重装过系统，也可能有人在冒充它。没有执行任何远端命令。请向管理员确认后再继续。'):
            h('div',null,'第一次连接这台主机。请从主机控制台，或向管理员索取它的指纹，与上面比对。不要用这次 SSH 连接本身去核对。'),
          h('div',{style:soft},'在主机上运行可以看到指纹：'),command('ssh-keygen -lf /etc/ssh/ssh_host_'+(seen.type.startsWith('ecdsa')?'ecdsa':seen.type==='ssh-rsa'?'rsa':'ed25519')+'_key.pub'),
          !seen.revoked&&h('input',{'aria-label':'从主机得到的指纹',className:'dl-code',style:{...field,letterSpacing:0},placeholder:'粘贴从主机得到的指纹，自动比对',value:typed,disabled:busy,spellCheck:false,onChange:e=>type(e.target.value)}),
          seen.state==='unknown'&&h('label',{style:{display:'flex',gap:8,alignItems:'center'}},h('input',{type:'checkbox',style:tick,checked:sure,onChange:e=>vow(e.target.checked)}),'我已经用其他途径逐字核对，两者一致')),
        row(!seen.revoked&&button(seen.state==='changed'?'替换旧指纹':seen.state==='trusted'?'使用这台主机':'核对并保存',
          ()=>run('ssh.trust',{pendingId:seen.pendingId,label:form.label,fingerprint:typed||(seen.state==='trusted'||sure?seen.fingerprint:''),replace:seen.state==='changed'||undefined},r=>{own(r.hostId);go('check')}),true,!typed&&!(seen.state==='trusted'||seen.state==='unknown'&&sure)),
          button('取消',close))),
      check:()=>h(R.Fragment,null,
        h('label',{style:{display:'grid',gap:4}},h('span',{style:soft},'本机身份'),
          h('select',{'aria-label':'本机身份',value:login,disabled:busy,style:field,onChange:e=>pick(e.target.value)},!login&&h('option',{value:''},logins?'没有可用的密钥':'正在读取…'),
            (logins||[]).map(i=>h('option',{key:i.ref,value:i.ref,disabled:!i.ready},i.name+(i.source==='agent'?' · SSH agent':' · 密钥文件')+(i.ready?'':'（需要口令，请先用 ssh-add 添加）'))))),
        h('div',{style:soft},'登录后只读取系统、依赖、空间和已有实例，不写入任何内容。'),
        row(button(busy?'正在检查…':'检查',()=>run('ssh.probe',{hostId,identity:login},r=>{hold(r);choose((r.choices.find(c=>c.available)||{}).instanceId+'|'+(r.choices.find(c=>c.available)||{}).mode);go('confirm')}),true,!login),button('取消',close))),
      confirm(){
        const c=plan.choices.find(y=>y.instanceId+'|'+y.mode===choice)
        const word={install:'独立安装一套新的运行环境',reinstall:'重新安装，沿用之前保留的会话与身份',upgrade:'把托管实例从 '+c?.from+' 更新到 '+c?.version,start:'启动已安装的托管实例'}
        const names=y=>y.mode==='reuse'?'使用正在运行的 DSH「'+y.name+'」'+(y.managed?'（DSLINK 托管）':''):{...word,upgrade:'更新托管实例到 '+y.version}[y.action]
        return h(R.Fragment,null,
          h('div',{style:{display:'grid',gap:4}},plan.report.map(r=>fact(r.label,h('span',{style:r.ok===false?{color:'#c6633c'}:undefined},(r.ok===false?'✗ ':r.ok?'✓ ':'· ')+r.text)))),
          h('div',{role:'radiogroup','aria-label':'接入方式',style:{display:'grid',gap:8}},plan.choices.map(y=>h('label',{key:y.instanceId+y.mode,style:{display:'flex',gap:8,alignItems:'baseline',opacity:y.available?1:.7}},
            h('input',{type:'radio',style:tick,name:'dslink-ssh-mode',disabled:!y.available||busy,checked:choice===y.instanceId+'|'+y.mode,onChange:()=>choose(y.instanceId+'|'+y.mode)}),
            h('span',null,names(y),y.why&&h('span',{className:'dl-msg'},'　'+y.why.join('；')))))),
          plan.report.at(-1).text.includes('没有开启')&&h('div',{style:soft},'想直接使用那台主机上正在运行的 DSH，请先在它的「设置 → DSLINK」中升级到 0.8 并开启「允许通过 SSH 接入」，再重新检查。'),
          c&&h('div',{style:part},
            h('div',null,'将以 ',h('strong',null,plan.target),c.mode==='reuse'?' 的权限使用那里已有的 DSH。':c.action==='start'?' 启动 DSH。':' 运行 DSH。','本机可以读取该账户可访问的文件并执行命令。',c.mode==='managed'?'断开连接后，远端服务可能继续运行。你可以在这里停止托管实例。':'那个实例由主机持有者管理，这里不会修改它的配置，也不会启动、升级或停止它。'),
            c.mode==='managed'?h('div',{style:{display:'grid',gap:4}},
              fact('版本','DSLINK '+c.version+' · DSH '+c.dsh+(c.node?' · Node '+c.node:'')),
              c.size&&fact('来源','GitHub Release，已核实由 DSLINK 的发布流程生成'),c.size&&fact('空间','传输 '+MB(c.size)+'，安装后约 '+MB(c.bytes)),
              fact('写入位置',c.places.map(p=>h('div',{key:p},p))),
              fact('服务存续',c.lasting?'已启用驻留，登出后继续运行':h('span',null,'账户的所有登录结束后，系统会停止这个服务和其中的任务，下次连接时再启动。需要一直运行时，请自行在主机上执行 ',h('code',null,'loginctl enable-linger'),'，这里不会代为启用。')),
              fact('设备权限','只允许本机（验证码 '+plan.device.code+'）接入'),fact('撤销','随时可在「更多」中撤销授权、停止或卸载')):
              h('div',{style:{display:'grid',gap:4}},fact('版本','DSLINK '+(c.dslink||'未知')+' · DSH '+(c.dsh||'未知')),fact('远端验证码',h('span',{className:'dl-code'},c.code)),fact('设备权限','需要主机持有者在远端允许本机（验证码 '+plan.device.code+'）'),fact('撤销','随时可在「更多」中撤销本机授权')),
            h('div',{style:soft},'远端的管理员能够看到该主机上的项目和凭据。')),
          !plan.choices.some(y=>y.available)&&h('div',{className:'dl-msg'},'这台主机目前没有可用的接入方式。处理上面标出的问题后重新检查。'),
          row(c&&button(c.mode==='reuse'?'确认接入':c.action==='start'?'确认启动':c.action==='upgrade'?'确认更新':'确认安装',
            ()=>run('ssh.apply',{planId:plan.planId,mode:c.mode,instanceId:c.instanceId,version:c.version},r=>{track({id:r.operationId,state:'running',stage:'recheck',kind:c.action||'reuse',cancellable:true});go('work')}),true),
            button('重新检查',()=>go('check'),!c),button('取消',close)))
      },
      work(){
        const list=flow[task.kind]||flow.install,at=list.indexOf(task.stage),p=task.progress
        return h(R.Fragment,null,
          h('div',{role:'status',style:{display:'grid',gap:4}},list.map((s,i)=>h('div',{key:s,style:i>at&&task.state==='running'||i>at&&task.state!=='done'?soft:undefined},(task.state==='done'||i<at?'✓ ':i===at?(task.state==='running'?'● ':'✗ '):'○ ')+stages[s]+(i===at&&p?'　'+MB(p.done)+(p.total?' / '+MB(p.total):''):'')))),
          task.state==='running'?row(task.cancellable?button('取消安装',()=>run('ssh.cancel',{operationId:task.id},()=>{})):h('span',{style:soft},'已开始切换，会先完成或恢复原状')):
          task.state==='done'?h(R.Fragment,null,
            x?.code&&h('div',null,'已接入。远端设备的验证码是 ',h('span',{className:'dl-code'},x.code),'，之后每次连接都会核对。'),
            x?.state==='on'&&h('div',{style:soft},'可以在上方输入远端目录打开项目，或从左侧「远程设备」添加目录。'),row(button('完成',close,true))):
          task.state==='cancelled'?h(R.Fragment,null,h('div',null,'已取消。本次暂存的内容已清除，远端原有的实例没有变化。'),row(button('重新检查',()=>go('check'),true),button('关闭',close))):
          h(R.Fragment,null,h('div',{className:'dl-msg',role:'alert'},task.error?.message||'操作失败'),
            task.error?.code==='DEVICE_DENIED'?h(R.Fragment,null,x&&h(Allow,{x,command,soft}),row(button('已允许，重新连接',()=>run('ssh.connect',{hostId},()=>track({...task,state:'done',stage:'verify'})),true),button('稍后再说',close))):
              row(button('重新检查',()=>go('check'),true),button('关闭',close))))
      }
    }
    return h('div',{style:part,role:'group','aria-label':titles[step]},h('strong',null,titles[step]+(x&&step!=='form'?' · '+x.label:'')),note&&h('div',{className:'dl-msg',role:'alert'},note),page[step]())
  }

  // The other side: this computer as a host.
  function Access({access,act,copy,busy,card,line,soft,field}){
    const [names,name]=state({}),[sure,ask]=state('')
    if(!access.supported&&!access.enabled)return null
    const {enabled,running,devices,asking}=access
    const button=(label,onClick,primary)=>h('button',{type:'button',className:'dl-button'+(primary?' dl-primary':''),disabled:busy,onClick},label)
    return h('div',{style:card},
      h('div',{style:line},h('strong',null,'允许通过 SSH 接入'),h('span',{role:'status',style:running?{color:good}:soft},running?'● 已开启':enabled?'未能开启':'未开启')),
      h('div',{style:soft},'让能用 SSH 登录这个账户的其他电脑，在它的 DSH 里使用这里的项目和会话。每台设备都要在这里单独允许，允许后可以读取文件并执行命令。不会开放任何网络端口。'),
      access.notice&&h('div',{className:'dl-msg'},access.notice),
      h('div',{style:line},h('span',null,'通过 SSH 接入'),h('button',{type:'button',className:'dl-button'+(enabled?'':' dl-primary'),role:'switch','aria-checked':enabled,'aria-label':'通过 SSH 接入',disabled:busy,onClick:()=>act('access.enable',{on:!enabled})},enabled?'关闭':'开启')),
      enabled&&asking.map(d=>h('div',{key:d.id,role:'group','aria-label':'申请接入',style:part},h('div',null,'一台设备正在申请接入。请核对它屏幕上的本机验证码是否为：'),h('div',{className:'dl-code'},d.code),
        h('div',{style:{display:'flex',gap:8,flexWrap:'wrap'}},h('input',{'aria-label':'设备名称',placeholder:'给它起个名称',maxLength:40,value:names[d.id]||'',style:{...field,width:190},onChange:e=>name({...names,[d.id]:e.target.value})}),button('一致，允许接入',()=>act('access.allow',{device:d.id,name:names[d.id]}),true)))),
      enabled&&!asking.length&&!devices.length&&h('div',{style:soft},'还没有设备申请。在另一台电脑的「设置 → DSLINK → SSH 主机」中添加这台主机并连接后，这里会出现它的验证码。'),
      devices.length>0&&h('div',{role:'group','aria-label':'允许经 SSH 接入的设备',style:part},devices.map(d=>h('div',{key:d.id,style:line},h('div',{style:{minWidth:0}},h('div',null,d.name),h('small',{className:'dl-code',style:mono},d.code)),
        button(sure===d.id?'确认移除':'移除',()=>{if(sure===d.id){ask('');act('access.remove',{device:d.id})}else ask(d.id)})))))
  }
  return {Hosts,Access,stateText}
}})
