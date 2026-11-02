const https=require('node:https');
const fs=require('node:fs');
const path=require('node:path');
const crypto=require('node:crypto');

class WorkspaceRemote {
  constructor(backend,{readAttachment,readDownload,uploadBridge,receiveWebhook}={}){this.backend=backend;this.readAttachment=readAttachment;this.readDownload=readDownload;this.uploadBridge=uploadBridge;this.receiveWebhook=receiveWebhook;this.webhooksEnabled=false;this.uploading=0;this.uploadTimer=null;this.fileReads=0;this.server=null;this.pending=0;this.streams=0;this.recent=new Map();this.sockets=new Set();this.transition=Promise.resolve();}
  status(){const address=this.server?.listening?this.server.address():null;return {running:!!address,host:address?.address||null,port:address?.port||null,certificateFingerprint:address?this.fingerprint:null,webhooksEnabled:!!address&&this.webhooksEnabled,uploadMaintenanceError:this.uploadBridge?.lastMaintenanceError||null};}
  start(options){const job=this.transition.then(()=>this.open(options));this.transition=job.catch(()=>{});return job;}
  stop(){const job=this.transition.then(()=>this.close());this.transition=job.catch(()=>{});return job;}
  async open({host,port,certificatePath,keyPath,enableWebhooks=false}){
    if(this.server)throw new Error('원격 수신을 중지한 뒤 설정을 바꿔주세요.');
    if(typeof enableWebhooks!=='boolean'||enableWebhooks&&!this.receiveWebhook)throw new Error('서명 웹훅 수신 설정을 확인해주세요.');
    if(!['127.0.0.1','0.0.0.0'].includes(host)||!Number.isSafeInteger(port)||port<1024||port>65535)throw new Error('원격 수신 주소와 포트를 확인해주세요.');
    const read=(file,limit)=>{if(typeof file!=='string'||!path.isAbsolute(file)){throw new Error('인증서/키 파일을 선택해주세요.');}const stat=fs.lstatSync(file);if(!stat.isFile()||stat.isSymbolicLink()||stat.size>limit)throw new Error('일반 PEM 인증서/키 파일을 선택해주세요.');return fs.readFileSync(file);};
    const cert=read(certificatePath,1024*1024),certificate=new crypto.X509Certificate(cert),fingerprint=certificate.fingerprint256;
    if(Date.now()<Date.parse(certificate.validFrom)||Date.now()>Date.parse(certificate.validTo))throw new Error('유효기간 안의 TLS 인증서를 선택해주세요.');
    const key=read(keyPath,65536);
    let server;
    try{server=https.createServer({cert,key,minVersion:'TLSv1.2'},(req,res)=>{this.handle(req,res).catch(()=>{if(!res.headersSent)this.reply(res,503,{error:'요청 결과를 확인하지 못했습니다. 자동 재전송하지 말고 기록을 확인하세요.'});else res.destroy();});});}
    finally{key.fill(0);}
    server.requestTimeout=120000;server.headersTimeout=10000;server.keepAliveTimeout=5000;server.maxHeadersCount=40;server.maxConnections=64;
    server.on('connection',socket=>{this.sockets.add(socket);socket.on('close',()=>this.sockets.delete(socket));});
    server.on('tlsClientError',()=>{});server.on('clientError',(_error,socket)=>socket.destroy());
    await new Promise((resolve,reject)=>{server.once('error',reject);server.listen({host,port,exclusive:true},resolve);}).catch(error=>{server.closeAllConnections();server.close(()=>{});throw new Error('HTTPS 원격 수신을 시작하지 못했습니다. 인증서·키·포트를 확인해주세요.');});
    this.server=server;this.webhooksEnabled=enableWebhooks;this.fingerprint=fingerprint;this.recent.clear();
    if(this.uploadBridge){this.uploadBridge.maintain().catch(()=>{});this.uploadTimer=setInterval(()=>this.uploadBridge.maintain().catch(()=>{}),30000);}
    return this.status();
  }
  async close(){clearInterval(this.uploadTimer);this.uploadTimer=null;const server=this.server;if(!server)return this.status();this.server=null;await new Promise(resolve=>{server.close(resolve);server.closeAllConnections();for(const socket of this.sockets)socket.destroy();});this.recent.clear();return this.status();}
  headers(res,type){res.setHeader('Content-Type',type);res.setHeader('Cache-Control','no-store');res.setHeader('X-Content-Type-Options','nosniff');res.setHeader('Referrer-Policy','no-referrer');res.setHeader('Content-Security-Policy',"default-src 'none'; script-src 'self'; style-src 'self'; img-src data:; connect-src 'self'; worker-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'");}
  reply(res,status,value){if(res.destroyed)return;this.headers(res,'application/json; charset=utf-8');res.writeHead(status);res.end(JSON.stringify(value));}
  async upload(req,res,token,server){
    res.setHeader('Connection','close');
    if(!this.uploadBridge)return this.reply(res,503,{error:'업로드 저장소를 사용할 수 없습니다.'});
    if(this.uploading>=1)return this.reply(res,429,{error:'다른 파일을 받고 있습니다. 잠시 뒤 같은 요청 ID로 확인하세요.'});
    const header=req.headers;let name;try{if(typeof header['x-file-name']!=='string'||header['x-file-name'].length>2400)throw new Error();name=decodeURIComponent(header['x-file-name']);}catch{return this.reply(res,400,{error:'파일 이름을 확인해주세요.'});}
    const shareId=header['x-share-id'],operationId=header['x-upload-id'],sha256=header['x-file-sha256'],sizeText=header['x-file-size'],size=Number(sizeText);
    if(typeof shareId!=='string'||!/^[a-f0-9]{32}$/.test(shareId)||typeof operationId!=='string'||!/^[a-f0-9-]{32,36}$/.test(operationId)||typeof sha256!=='string'||!/^[a-f0-9]{64}$/.test(sha256)||typeof sizeText!=='string'||!/^\d{1,8}$/.test(sizeText)||!Number.isSafeInteger(size)||size<0||size>67108864||header['content-length']!==undefined&&Number(header['content-length'])!==size)return this.reply(res,400,{error:'공유 대화·업로드 ID·64MiB 이하 파일 크기·SHA-256을 확인해주세요.'});
    if(req.aborted||res.destroyed||this.server!==server||!server?.listening)return;
    this.uploading++;const timer=setTimeout(()=>req.destroy(),120000);
    try{
      const result=await this.uploadBridge.receive(token,{shareId,operationId,name,size,sha256},req.iterator({destroyOnReturn:false}),{active:()=>!req.aborted&&!res.destroyed&&this.server===server&&server.listening});
      this.reply(res,200,{result});
    }catch(error){this.reply(res,error.statusCode===403?403:409,{error:'업로드 결과를 확인하지 못했습니다. 같은 업로드 ID의 상태를 확인하고 자동 재전송하지 마세요.'});}
    finally{clearTimeout(timer);this.uploading--;}
  }
  async filePreview(res,token,params,server,download=false){
    const read=download?this.readDownload:this.readAttachment;
    if(!read)return this.reply(res,503,{error:'파일 읽기를 사용할 수 없습니다.'});
    if(this.fileReads>=2)return this.reply(res,429,{error:'파일을 읽고 있습니다. 잠시 뒤 다시 확인하세요.'});
    this.fileReads++;
    try{
      const authorize=()=>this.backend.request('workspace.runtime.team.remote',{token,action:'file.source',params:{shareId:params.shareId,purpose:download?'download':'preview'}});
      const before=await authorize();
      if(before?.ok!==true)return this.reply(res,before?.status===403?403:409,{error:'현재 공유 파일의 접근 권한과 원본을 확인해주세요.'});
      const source=before.result,active=()=>!res.destroyed&&this.server===server&&server.listening;
      if(!active())return;
      const preview=await read(source.attachment.id,{expectedPath:source.attachment.path,offset:params.offset??0,...(params.revision!=null?{revision:params.revision}:{}),active});
      if(!active())return;
      const after=await authorize();
      if(after?.ok!==true)return this.reply(res,after?.status===403?403:409,{error:'읽는 동안 공유 권한이나 원본이 변경됐습니다.'});
      if(!active())return;
      if(source.shareRevision!==after.result.shareRevision||source.attachment.id!==after.result.attachment.id||source.attachment.path!==after.result.attachment.path||preview.path!==source.attachment.path)throw new Error('파일 연결 변경');
      if(download){
        if(!Buffer.isBuffer(preview.data)||preview.data.length>67108864||!/^[a-f0-9]{64}$/.test(preview.revision))throw new Error('파일 결과 형식');
        const filename=encodeURIComponent(path.basename(source.attachment.name)).replace(/[!'()*]/g,char=>'%'+char.charCodeAt(0).toString(16).toUpperCase());
        this.headers(res,'application/octet-stream');res.setHeader('Content-Disposition',"attachment; filename=download; filename*=UTF-8''"+filename);res.setHeader('Content-Length',preview.data.length);res.setHeader('X-File-Revision',preview.revision);res.writeHead(200);
        await new Promise(resolve=>{let done=false;const finish=()=>{if(done)return;done=true;clearTimeout(timer);res.off('finish',finish);res.off('close',finish);resolve();},timer=setTimeout(()=>{res.destroy();finish();},60000);res.once('finish',finish);res.once('close',finish);if(res.destroyed)finish();else res.end(preview.data);});
        return;
      }
      const result={name:source.attachment.name,...Object.fromEntries(['supported','text','image','revision','nextOffset','totalCharacters','width','height','resized'].filter(key=>preview[key]!==undefined).map(key=>[key,preview[key]]))};
      this.reply(res,200,{result});
    }catch{if(res.headersSent)res.destroy();else this.reply(res,409,{error:'파일을 읽지 못했거나 내용/버전이 변경됐습니다. 첫 구간부터 다시 확인하세요.'});}
    finally{this.fileReads--;}
  }
  async stream(res,token,params,server){
    if(this.streams>=4)return this.reply(res,429,{error:'실시간 연결이 많습니다. 잠시 뒤 다시 연결하세요.'});
    this.streams++;
    await new Promise(resolve=>{
      let closed=false,running=false,dirty=true,scheduled=null,cursor=params.cursor,conversationId=null,lastSent=0;
      const finish=()=>{if(closed)return;closed=true;clearTimeout(scheduled);clearTimeout(deadline);clearInterval(heartbeat);this.backend.off('event',event);res.off('close',finish);this.streams--;resolve();};
      const end=()=>{if(!res.destroyed)res.end();finish();};
      const send=value=>{if(closed||res.destroyed)return false;if(!res.headersSent){this.headers(res,'application/x-ndjson; charset=utf-8');res.writeHead(200);}if(!res.write(JSON.stringify(value)+'\n')){res.destroy();finish();return false;}return true;};
      const pump=async()=>{
        scheduled=null;if(closed||running||!dirty)return;
        if(this.server!==server||!server.listening){end();return;}
        dirty=false;running=true;
        try{
          const packet=await this.backend.request('workspace.runtime.team.remote',{token,action:'watch',params:{shareId:params.shareId,cursor}});
          if(closed)return;
          if(packet?.ok!==true){const status=[403,409].includes(packet?.status)?packet.status:503;if(!res.headersSent)this.reply(res,status,{error:'실시간 연결의 권한이나 자료를 확인해주세요.'});else send({status,error:'실시간 연결의 권한이나 자료를 확인해주세요.'});end();return;}
          cursor=packet.result.cursor;conversationId=packet.result.id||conversationId;
          if(!packet.result.unchanged||Date.now()-lastSent>=9000){if(send({changed:!packet.result.unchanged}))lastSent=Date.now();}
        }catch{if(!closed){if(!res.headersSent)this.reply(res,503,{error:'실시간 연결을 확인하지 못했습니다.'});else send({status:503,error:'실시간 연결을 확인하지 못했습니다.'});end();}}
        finally{running=false;if(dirty&&!closed)wake();}
      };
      const wake=()=>{dirty=true;if(!closed&&!running&&scheduled===null)scheduled=setTimeout(pump,1000);};
      const event=value=>{if(value?.type==='runtime.disconnected')wake();else if(value?.type==='workspace.updated'){if(['team','team_member','team_share'].includes(value.kind))wake();else if(['message','conversation'].includes(value.kind)&&(!conversationId||value.item?.conversationId===conversationId||value.item?.id===conversationId))wake();}};
      const heartbeat=setInterval(wake,10000),deadline=setTimeout(end,55000);
      this.backend.on('event',event);res.on('close',finish);wake();
    });
  }
  async handle(req,res){
    const activeServer=this.server;
    if(req.url?.startsWith('/events/')){
      res.setHeader('Connection','close');
      if(!this.webhooksEnabled||!this.receiveWebhook||req.method!=='POST'||!/^\/events\/github\/[a-f0-9]{32}$/.test(req.url))return this.reply(res,404,{error:'지원하지 않는 경로입니다.'});
      if(req.headers.origin!==undefined)return this.reply(res,403,{error:'브라우저 출처의 웹훅 요청은 허용하지 않습니다.'});
      if(this.pending>=16)return this.reply(res,429,{error:'수신 요청이 많습니다.'});
      const active=()=>!req.aborted&&!res.destroyed&&this.server===activeServer&&!!activeServer?.listening;
      if(!active())return;this.pending++;
      try{return await this.receiveWebhook(req,res,active);}finally{this.pending--;}
    }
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
    if(req.method!=='POST'||!['/api','/upload'].includes(req.url))return this.reply(res,404,{error:'지원하지 않는 경로입니다.'});
    const isUpload=req.url==='/upload';if(isUpload)res.setHeader('Connection','close');
    const auth=/^Bearer (ert_[a-f0-9]{32}\.[A-Za-z0-9_-]{43})$/.exec(req.headers.authorization||'');
    if(!auth)return this.reply(res,401,{error:'접속 키를 확인해주세요.'});
    if((req.headers['content-type']||'').split(';')[0].trim()!==(isUpload?'application/octet-stream':'application/json')||req.headers['content-encoding']&&req.headers['content-encoding']!=='identity')return this.reply(res,415,{error:'이 경로가 허용한 압축하지 않은 요청 형식을 사용해주세요.'});
    if(!isUpload&&Number(req.headers['content-length']||0)>2097152)return this.reply(res,413,{error:'요청은 2MiB 이하로 보내주세요.'});
    const now=Date.now(),address=req.socket.remoteAddress||'';for(const [ip,record]of this.recent)if(now-record.start>60000)this.recent.delete(ip);
    if(!this.recent.has(address)){if(this.recent.size>=128)return this.reply(res,429,{error:'수신 요청이 많습니다.'});this.recent.set(address,{start:now,count:0});}
    const rate=this.recent.get(address);if(++rate.count>120||this.pending>=16)return this.reply(res,429,{error:'요청이 많습니다. 잠시 뒤 다시 확인해주세요.'});
    this.pending++;
    try{
      if(isUpload)return await this.upload(req,res,auth[1],activeServer);
      const bodyTimer=setTimeout(()=>req.destroy(),15000);let chunks=[],size=0;try{for await(const chunk of req.iterator({destroyOnReturn:false})){size+=chunk.length;if(size>2097152)return this.reply(res,413,{error:'요청이 너무 큽니다.'});chunks.push(chunk);}}finally{clearTimeout(bodyTimer);}
      if(req.aborted||res.destroyed||!activeServer?.listening||this.server!==activeServer)return;
      let payload;try{payload=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks)));}catch{return this.reply(res,400,{error:'UTF-8 JSON 요청을 확인해주세요.'});}
      if(!payload||typeof payload!=='object'||Array.isArray(payload)||Object.keys(payload).some(key=>!['action','params'].includes(key))||!['session','list','read','watch','stream','message','send','audit','audit.page','document.save','template.export','file.read','file.download','upload.status','upload.cancel','upload.list'].includes(payload.action)||payload.params!==undefined&&(!payload.params||typeof payload.params!=='object'||Array.isArray(payload.params)))return this.reply(res,400,{error:'팀 요청 형식을 확인해주세요.'});
      if(payload.action!=='document.save'&&size>65536)return this.reply(res,413,{error:'문서 저장 이외의 요청은 64KiB 이하로 보내주세요.'});
      const params=payload.params||{},allowed={session:[],list:[],audit:[],'audit.page':['beforeId'],read:['shareId','beforeId'],watch:['shareId','cursor'],stream:['shareId','cursor'],message:['shareId','messageId','revision','offset'],send:['shareId','body','operationId'],'document.save':['shareId','title','body','expectedRevision','operationId'],'template.export':['shareId'],'file.read':['shareId','offset','revision'],'file.download':['shareId','revision'],'upload.status':['shareId','operationId'],'upload.cancel':['shareId','operationId'],'upload.list':['beforeId']}[payload.action];
      if(payload.action==='send')allowed.push('uploadOperationIds');
      if(Object.keys(params).some(key=>!allowed.includes(key))||Object.entries(params).some(([key,value])=>!(payload.action==='send'&&key==='uploadOperationIds')&&value!==null&&!['string','number'].includes(typeof value)))return this.reply(res,400,{error:'요청 항목은 지정된 값만 사용해주세요.'});
      if(params.uploadOperationIds!==undefined&&(!Array.isArray(params.uploadOperationIds)||params.uploadOperationIds.length>16||params.uploadOperationIds.some(value=>typeof value!=='string'||!/^[a-f0-9-]{32,36}$/.test(value))||new Set(params.uploadOperationIds).size!==params.uploadOperationIds.length))return this.reply(res,400,{error:'업로드 요청 ID는 중복 없이 최대 16개만 지정하세요.'});
      if(allowed.includes('shareId')&&(typeof params.shareId!=='string'||!/^[a-f0-9]{32}$/.test(params.shareId)))return this.reply(res,400,{error:'공유 자료를 확인해주세요.'});
      for(const field of ['beforeId','messageId'])if(params[field]!==undefined&&(typeof params[field]!=='string'||!params[field]||params[field].length>240))return this.reply(res,400,{error:'대화 위치를 확인해주세요.'});
      for(const field of ['cursor','revision'])if(params[field]!=null&&(typeof params[field]!=='string'||!/^[a-f0-9]{64}$/.test(params[field])))return this.reply(res,400,{error:'본문 버전/갱신 위치를 확인해주세요.'});
      if(params.offset!==undefined&&(!Number.isSafeInteger(params.offset)||params.offset<0))return this.reply(res,400,{error:'본문 위치를 확인해주세요.'});
      if(payload.action==='document.save'&&(typeof params.title!=='string'||[...params.title].length>200||typeof params.body!=='string'||[...params.body].length>200000||!Number.isSafeInteger(params.expectedRevision)||params.expectedRevision<1||typeof params.operationId!=='string'||!/^[a-f0-9-]{32,36}$/.test(params.operationId)))return this.reply(res,400,{error:'문서 이름·본문·기준 버전·저장 ID를 확인해주세요.'});
      if(Buffer.byteLength(JSON.stringify(params),'utf8')>1000000)return this.reply(res,413,{error:'문서 저장의 인코딩된 내용은 1,000,000바이트 이하로 보내주세요.'});
      if(payload.action==='message'&&typeof params.messageId!=='string'||payload.action==='send'&&(typeof params.body!=='string'||[...params.body].length>16000||typeof params.operationId!=='string'||!/^[a-f0-9-]{32,36}$/.test(params.operationId)))return this.reply(res,400,{error:'본문과 전송 ID를 확인해주세요.'});
      if(payload.action==='stream')return await this.stream(res,auth[1],params,activeServer);
      if(payload.action==='file.read')return await this.filePreview(res,auth[1],params,activeServer);
      if(payload.action==='file.download')return await this.filePreview(res,auth[1],params,activeServer,true);
      if(['upload.status','upload.cancel'].includes(payload.action)){
        if(typeof params.operationId!=='string'||!/^[a-f0-9-]{32,36}$/.test(params.operationId))return this.reply(res,400,{error:'업로드 요청 ID를 확인해주세요.'});
        if(payload.action==='upload.cancel'){if(!this.uploadBridge)return this.reply(res,503,{error:'업로드 정리를 사용할 수 없습니다.'});try{return this.reply(res,200,{result:await this.uploadBridge.cancel(auth[1],params)});}catch(error){return this.reply(res,error.statusCode===403?403:409,{error:'업로드 취소 상태를 확인하지 못했습니다. 같은 ID로 확인하세요.'});}}
      }
      try{const packet=await this.backend.request('workspace.runtime.team.remote',{token:auth[1],action:payload.action,params:payload.params||{}});if(packet?.ok===true)this.reply(res,200,{result:packet.result});else if(packet?.ok===false&&[403,409].includes(packet.status))this.reply(res,packet.status,{error:packet.error});else throw new Error('지원하지 않는 팀 응답입니다.');}
      catch{return this.reply(res,503,{error:'전달 결과를 확인하지 못했습니다. 같은 전송 ID를 유지하고 자동 재전송하지 마세요.'});}
    }finally{this.pending--;}
  }
}
module.exports={WorkspaceRemote};
