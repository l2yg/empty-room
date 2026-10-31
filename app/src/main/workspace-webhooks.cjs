const http=require('node:http');
const {TextDecoder}=require('node:util');

class WorkspaceWebhooks{
  constructor({backend,publish=()=>{},signatures=null}){
    this.backend=backend;this.publish=publish;this.signatures=signatures;this.server=null;this.sockets=new Set();this.pending=0;this.recent=[];this.transition=Promise.resolve();
  }
  status(){const address=this.server?.listening?this.server.address():null;return {running:!!address,host:'127.0.0.1',port:address?.port||null};}
  start(port=44991){const task=this.transition.then(()=>this.open(port));this.transition=task.catch(()=>{});return task;}
  stop(){const task=this.transition.then(()=>this.close());this.transition=task.catch(()=>{});return task;}
  async open(port){
    if(!Number.isSafeInteger(port)||port<1024||port>65535)throw new Error('수신 포트는 1024~65535의 정수로 선택해주세요.');
    if(this.server?.listening){if(this.status().port!==port)throw new Error('포트를 바꾸려면 먼저 수신을 중지해주세요.');return this.status();}
    const server=http.createServer({maxHeaderSize:8192,headersTimeout:5000,requestTimeout:10000,keepAliveTimeout:1000},(req,res)=>{this.handle(req,res).catch(()=>this.reply(res,503,{error:'이벤트 전달을 완료하지 못했습니다.'}));});
    this.server=server;server.maxConnections=32;server.setTimeout(15000,socket=>socket.destroy());
    server.on('connection',socket=>{this.sockets.add(socket);socket.on('close',()=>this.sockets.delete(socket));});
    server.on('clientError',(_error,socket)=>{if(socket.writable)socket.end('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n');});
    server.on('error',()=>{});
    server.on('close',()=>{if(this.server===server)this.server=null;this.publish({type:'workspace.webhook.status',...this.status()});});
    try{await new Promise((resolve,reject)=>{const failed=error=>{server.removeListener('listening',ready);reject(error);};const ready=()=>{server.removeListener('error',failed);resolve();};server.once('error',failed);server.once('listening',ready);server.listen(port,'127.0.0.1');});}
    catch{if(this.server===server)this.server=null;for(const socket of this.sockets)socket.destroy();throw new Error('로컬 수신 포트를 열지 못했습니다. 사용 중인 포트인지 확인해주세요.');}
    const status=this.status();this.publish({type:'workspace.webhook.status',...status});return status;
  }
  async close(){
    const server=this.server;if(!server)return this.status();
    this.server=null;
    await new Promise(resolve=>{server.close(()=>resolve());for(const socket of this.sockets)socket.destroy();});
    return this.status();
  }
  reply(res,status,body){
    if(res.destroyed||res.writableEnded)return;
    res.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff','Connection':'close'});res.end(JSON.stringify(body));
  }
  async handleHttps(req,res,active){return this.handle(req,res,{active});}
  async handle(req,res,transport=null){
    const deny=(status,error)=>{req.resume();this.reply(res,status,{error});};
    const address=this.status(),server=this.server,active=transport?()=>transport.active():()=>this.server===server&&this.status().running;
    if(!active()||!transport&&(!address.running||req.headers.host!=='127.0.0.1:'+address.port)||req.headers.origin!==undefined)return deny(403,'허용되지 않은 요청입니다.');
    if(req.method!=='POST')return deny(405,'POST 요청만 지원합니다.');
    const match=/^\/events\/(github\/)?([a-f0-9]{32})$/.exec(req.url||''),signed=!!match?.[1];
    if(!match)return deny(404,'수신 경로를 확인해주세요.');
    if(transport&&!signed)return deny(404,'HTTPS 수신은 서명된 GitHub 경로만 허용합니다.');
    let authorizationCount=0;for(let index=0;index<req.rawHeaders.length;index+=2)if(req.rawHeaders[index].toLowerCase()==='authorization')authorizationCount++;
    const auth=typeof req.headers.authorization==='string'?/^Bearer (erwh_[A-Za-z0-9_-]{40,100})$/.exec(req.headers.authorization):null;
    if(signed){for(const header of ['x-hub-signature-256','x-github-event','x-github-delivery']){let count=0;for(let index=0;index<req.rawHeaders.length;index+=2)if(req.rawHeaders[index].toLowerCase()===header)count++;if(count!==1)return deny(401,'웹훅 서명 헤더를 확인해주세요.');}if(!this.signatures)return deny(503,'서명 수신을 사용할 수 없습니다.');}
    else if(!auth||authorizationCount!==1)return deny(401,'웹훅 인증 정보를 확인해주세요.');
    if((req.headers['content-type']||'').split(';')[0].trim().toLowerCase()!=='application/json'||req.headers['content-encoding']&&req.headers['content-encoding']!=='identity')return deny(415,'압축하지 않은 JSON 본문을 사용해주세요.');
    if(req.headers['content-length']!==undefined&&Number(req.headers['content-length'])>65536)return deny(413,'JSON 본문은 64KB 이내로 보내주세요.');
    const now=Date.now();this.recent=this.recent.filter(time=>now-time<60000);
    if(this.pending>=16||this.recent.length>=200)return deny(429,'수신 요청이 많습니다. 같은 이벤트 ID로 잠시 후 다시 보내세요.');
    this.recent.push(now);this.pending++;
    try{
      const chunks=[];let bytes=0;
      const timer=setTimeout(()=>req.destroy(),10000);
      try{for await(const chunk of req.iterator({destroyOnReturn:false})){bytes+=chunk.length;if(bytes>65536)return deny(413,'JSON 본문은 64KB 이내로 보내주세요.');chunks.push(chunk);}}finally{clearTimeout(timer);}
      if(req.aborted||res.destroyed||!active())return;
      const body=Buffer.concat(chunks);let authenticated=null;
      if(signed)try{authenticated=await this.signatures.authenticate(match[2],req.headers,body);}catch{return deny(401,'웹훅 서명 또는 현재 인증 키를 확인해주세요.');}
      let payload;try{payload=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(body));}catch{return deny(400,'UTF-8 JSON 본문을 확인해주세요.');}
      if(signed){try{payload=this.signatures.payload(authenticated.item,req.headers,body,payload);}catch{return deny(400,'GitHub 이벤트 본문과 전달 ID를 확인해주세요.');}if(!payload){this.reply(res,200,{accepted:false,status:'filtered'});return;}}
      if(req.aborted||res.destroyed||!active())return;
      if(!payload||typeof payload!=='object'||Array.isArray(payload)||Object.keys(payload).some(key=>!['eventId','text'].includes(key))||typeof payload.eventId!=='string'||!payload.eventId.trim()||[...payload.eventId].length>200||payload.text!==undefined&&(typeof payload.text!=='string'||[...payload.text].length>8000))return deny(400,'eventId와 선택 사항인 text의 형식·길이를 확인해주세요.');
      let result;
      try{result=await this.backend.request('workspace.runtime.webhook.receive',{routineId:match[2],token:signed?authenticated.token:auth[1],eventId:payload.eventId,text:payload.text??''});}
      catch(error){const changed=String(error.message).includes('같은 이벤트 ID');return deny(changed?409:String(error.message).includes('웹훅 인증')?401:503,changed?'같은 이벤트 ID의 본문이 변경됐습니다. 기존 수신 기록은 유지합니다.':'웹훅 인증 또는 전달 상태를 확인해주세요.');}
      this.reply(res,result.accepted?202:200,{accepted:result.accepted,duplicate:!!result.duplicate,status:result.status});
    }finally{this.pending--;}
  }
}

module.exports={WorkspaceWebhooks};
