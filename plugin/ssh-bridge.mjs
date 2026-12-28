/* The fixed program behind an SSH connection. Without a command it joins standard input and output to the socket of
   one running DSH, and does nothing else: it reads no settings, opens no port and connects nowhere else.
     sh $XDG_RUNTIME_DIR/dslink/<instance>/run                  used by DSLINK over ssh
     sh $XDG_RUNTIME_DIR/dslink/<instance>/run devices          shows who may come in, and who is asking
     sh $XDG_RUNTIME_DIR/dslink/<instance>/run allow CODE       lets a device in, by the code on its screen
     sh $XDG_RUNTIME_DIR/dslink/<instance>/run remove CODE
     sh $XDG_RUNTIME_DIR/dslink/<instance>/run preview CODE PORT   lets it open one development port, for a day
     sh $XDG_RUNTIME_DIR/dslink/<instance>/run preview off */
import {connect} from 'node:net'
import {join} from 'node:path'
const [,,folder,op,code,port]=process.argv
const absent=e=>['ENOENT','ECONNREFUSED'].includes(e.code)
if(!folder)process.exit(64)
if(op){
  if(!['devices','allow','remove','preview'].includes(op)||op!=='devices'&&!code||op==='preview'&&code!=='off'&&!port){
    console.error('用法：run devices | allow 验证码 | remove 验证码 | preview 验证码 端口 | preview off')
    process.exit(64)
  }
  let text=''
  connect(join(folder,'control.sock')).on('error',()=>{console.error('这个 DSH 没有运行');process.exit(69)})
    .setEncoding('utf8').on('data',s=>{text+=s}).on('end',()=>{
      let answer
      try{answer=JSON.parse(text)}catch{answer={error:'没有收到回答'}}
      if(answer.error){console.error(answer.error);process.exit(1)}
      const list=(title,rows)=>console.log(title+(rows.length?'':'无')+rows.map(r=>'\n  '+r.code+(r.name?'  '+r.name:'')).join(''))
      list('已授权的设备：',answer.devices)
      list('正在申请接入：',answer.asking)
      if(op==='preview')console.log(code==='off'?'开发预览已关闭':'24 小时内允许预览端口 '+port)
    }).write(JSON.stringify({op,code,port})+'\n')
}else{
  const until=Date.now()+20000
  // A service that has just been started may take a moment to answer.
  const attempt=()=>{
    const socket=connect(join(folder,'bridge.sock'))
    socket.on('connect',()=>{
      process.stdin.on('error',()=>socket.destroy()).pipe(socket)
      process.stdout.on('error',()=>socket.destroy())
      socket.pipe(process.stdout)
      socket.on('close',()=>process.exit(0))
    }).on('error',e=>{
      if(absent(e)&&Date.now()<until)return setTimeout(attempt,300)
      if(absent(e))process.stdout.write('DSLINK-BRIDGE/1 unavailable\n')
      process.exitCode=69
    })
  }
  attempt()
}
