const https=require('node:https');
const fs=require('node:fs');
const path=require('node:path');
const crypto=require('node:crypto');

class WorkspaceRemote {
  constructor(backend){this.backend=backend;this.server=null;this.pending=0;this.recent=new Map();this.sockets=new Set();this.transition=Promise.resolve();}
  status(){const address=this.server?.listening?this.server.address():null;return {running:!!address,host:address?.address||null,port:address?.port||null,certificateFingerprint:address?this.fingerprint:null};}
  start(options){const job=this.transition.then(()=>this.open(options));this.transition=job.catch(()=>{});return job;}
  stop(){const job=this.transition.then(()=>this.close());this.transition=job.catch(()=>{});return job;}
  async open({host,port,certificatePath,keyPath}){
    if(this.server)throw new Error('원격 수신을 중지한 뒤 설정을 바꿔주세요.');
    if(!['127.0.0.1','0.0.0.0'].includes(host)||!Number.isSafeInteger(port)||port<1024||port>65535)throw new Error('원격 수신 주소와 포트를 확인해주세요.');
    const read=(file,limit)=>{if(typeof file!=='string'||!path.isAbsolute(file)){throw new Error('인증서/키 파일을 선택해주세요.');}const stat=fs.lstatSync(file);if(!stat.isFile()||stat.isSymbolicLink()||stat.size>limit)throw new Error('일반 PEM 인증서/키 파일을 선택해주세요.');return fs.readFileSync(file);};
    const cert=read(certificatePath,1024*1024),certificate=new crypto.X509Certificate(cert),fingerprint=certificate.fingerprint256;
    if(Date.now()<Date.parse(certificate.validFrom)||Date.now()>Date.parse(certificate.validTo))throw new Error('유효기간 안의 TLS 인증서를 선택해주세요.');
    const key=read(keyPath,65536);
    let server;
    try{server=https.createServer({cert,key,minVersion:'TLSv1.2'},(req,res)=>{this.handle(req,res).catch(()=>{if(!res.headersSent)this.reply(res,503,{error:'요청 결과를 확인하지 못했습니다. 자동 재전송하지 말고 기록을 확인하세요.'});else res.destroy();});});}
    finally{key.fill(0);}
    server.requestTimeout=15000;server.headersTimeout=10000;server.keepAliveTimeout=5000;server.maxHeadersCount=40;server.maxConnections=64;
    server.on('connection',socket=>{this.sockets.add(socket);socket.on('close',()=>this.sockets.delete(socket));});
    server.on('tlsClientError',()=>{});server.on('clientError',(_error,socket)=>socket.destroy());
    await new Promise((resolve,reject)=>{server.once('error',reject);server.listen({host,port,exclusive:true},resolve);}).catch(error=>{server.closeAllConnections();server.close(()=>{});throw new Error('HTTPS 원격 수신을 시작하지 못했습니다. 인증서·키·포트를 확인해주세요.');});
    this.server=server;this.fingerprint=fingerprint;this.recent.clear();return this.status();
  }
  async close(){const server=this.server;if(!server)return this.status();this.server=null;await new Promise(resolve=>{server.close(resolve);server.closeAllConnections();for(const socket of this.sockets)socket.destroy();});this.recent.clear();return this.status();}
  headers(res,type){res.setHeader('Content-Type',type);res.setHeader('Cache-Control','no-store');res.setHeader('X-Content-Type-Options','nosniff');res.setHeader('Referrer-Policy','no-referrer');res.setHeader('Content-Security-Policy',"default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; worker-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'");}
  reply(res,status,value){if(res.destroyed)return;this.headers(res,'application/json; charset=utf-8');res.writeHead(status);res.end(JSON.stringify(value));}
  async handle(req,res){
    const activeServer=this.server;
    const origin=req.headers.origin;
    if(origin){let valid=false;try{const parsed=new URL(origin);valid=parsed.protocol==='https:'&&parsed.host===req.headers.host;}catch{}if(!valid)return this.reply(res,403,{error:'다른 출처의 요청은 허용하지 않습니다.'});}
    if(req.method==='GET'&&req.url==='/offline-worker.js'){
      const root=path.join(__dirname,'../renderer'),digest=crypto.createHash('sha256'),manifest={};
      for(const [url,file]of [['/','remote-client.html'],['/client.js','remote-client.js'],['/client.css','remote-client.css']]){const bytes=fs.readFileSync(path.join(root,file));digest.update(url).update('\0').update(bytes);manifest[url]=crypto.createHash('sha256').update(bytes).digest('hex');}
      const template=fs.readFileSync(path.join(root,'remote-offline-worker.js'),'utf8');digest.update(template);
      const source=template.replace('__SHELL_VERSION__',digest.digest('hex')).replace('__SHELL_MANIFEST__',JSON.stringify(manifest));
      this.headers(res,'text/javascript; charset=utf-8');res.writeHead(200);res.end(source);return;
    }
    if(req.method==='GET'&&['/','/client.js','/client.css'].includes(req.url)){
      const file={'/':['remote-client.html','text/html; charset=utf-8'],'/client.js':['remote-client.js','text/javascript; charset=utf-8'],'/client.css':['remote-client.css','text/css; charset=utf-8']}[req.url];
      this.headers(res,file[1]);res.writeHead(200);res.end(fs.readFileSync(path.join(__dirname,'../renderer',file[0])));return;
    }
    if(req.method!=='POST'||req.url!=='/api')return this.reply(res,404,{error:'지원하지 않는 경로입니다.'});
    const auth=/^Bearer (ert_[a-f0-9]{32}\.[A-Za-z0-9_-]{43})$/.exec(req.headers.authorization||'');
    if(!auth)return this.reply(res,401,{error:'접속 키를 확인해주세요.'});
    if((req.headers['content-type']||'').split(';')[0].trim()!=='application/json'||req.headers['content-encoding']&&req.headers['content-encoding']!=='identity')return this.reply(res,415,{error:'압축하지 않은 JSON 요청만 지원합니다.'});
    if(Number(req.headers['content-length']||0)>65536)return this.reply(res,413,{error:'요청은 64KiB 이하로 보내주세요.'});
    const now=Date.now(),address=req.socket.remoteAddress||'';for(const [ip,record]of this.recent)if(now-record.start>60000)this.recent.delete(ip);
    if(!this.recent.has(address)){if(this.recent.size>=128)return this.reply(res,429,{error:'수신 요청이 많습니다.'});this.recent.set(address,{start:now,count:0});}
    const rate=this.recent.get(address);if(++rate.count>120||this.pending>=16)return this.reply(res,429,{error:'요청이 많습니다. 잠시 뒤 다시 확인해주세요.'});
    this.pending++;
    try{
      const chunks=[];let size=0;for await(const chunk of req.iterator({destroyOnReturn:false})){size+=chunk.length;if(size>65536)return this.reply(res,413,{error:'요청이 너무 큽니다.'});chunks.push(chunk);}
      if(req.aborted||res.destroyed||!activeServer?.listening||this.server!==activeServer)return;
      let payload;try{payload=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks)));}catch{return this.reply(res,400,{error:'UTF-8 JSON 요청을 확인해주세요.'});}
      if(!payload||typeof payload!=='object'||Array.isArray(payload)||Object.keys(payload).some(key=>!['action','params'].includes(key))||!['session','list','read','watch','message','send','audit'].includes(payload.action)||payload.params!==undefined&&(!payload.params||typeof payload.params!=='object'||Array.isArray(payload.params)))return this.reply(res,400,{error:'팀 요청 형식을 확인해주세요.'});
      const params=payload.params||{},allowed={session:[],list:[],audit:[],read:['shareId','beforeId'],watch:['shareId','cursor'],message:['shareId','messageId','revision','offset'],send:['shareId','body','operationId']}[payload.action];
      if(Object.keys(params).some(key=>!allowed.includes(key))||Object.values(params).some(value=>value!==null&&!['string','number'].includes(typeof value)))return this.reply(res,400,{error:'요청 항목은 지정된 단일 값만 사용해주세요.'});
      if(allowed.includes('shareId')&&(typeof params.shareId!=='string'||!/^[a-f0-9]{32}$/.test(params.shareId)))return this.reply(res,400,{error:'공유 자료를 확인해주세요.'});
      for(const field of ['beforeId','messageId'])if(params[field]!==undefined&&(typeof params[field]!=='string'||!params[field]||params[field].length>240))return this.reply(res,400,{error:'대화 위치를 확인해주세요.'});
      for(const field of ['cursor','revision'])if(params[field]!=null&&(typeof params[field]!=='string'||!/^[a-f0-9]{64}$/.test(params[field])))return this.reply(res,400,{error:'본문 버전/갱신 위치를 확인해주세요.'});
      if(params.offset!==undefined&&(!Number.isSafeInteger(params.offset)||params.offset<0))return this.reply(res,400,{error:'본문 위치를 확인해주세요.'});
      if(payload.action==='message'&&typeof params.messageId!=='string'||payload.action==='send'&&(typeof params.body!=='string'||[...params.body].length>16000||typeof params.operationId!=='string'||!/^[a-f0-9-]{32,36}$/.test(params.operationId)))return this.reply(res,400,{error:'본문과 전송 ID를 확인해주세요.'});
      try{const packet=await this.backend.request('workspace.runtime.team.remote',{token:auth[1],action:payload.action,params:payload.params||{}});if(packet?.ok===true)this.reply(res,200,{result:packet.result});else if(packet?.ok===false&&[403,409].includes(packet.status))this.reply(res,packet.status,{error:packet.error});else throw new Error('지원하지 않는 팀 응답입니다.');}
      catch{return this.reply(res,503,{error:'전달 결과를 확인하지 못했습니다. 같은 전송 ID를 유지하고 자동 재전송하지 마세요.'});}
    }finally{this.pending--;}
  }
}
module.exports={WorkspaceRemote};
