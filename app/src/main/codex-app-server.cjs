const { spawn } = require('node:child_process');
const { EventEmitter } = require('node:events');
const { StringDecoder } = require('node:string_decoder');
const fs = require('node:fs');
const path = require('node:path');
const { performance } = require('node:perf_hooks');
const { PendingRequests } = require('./pending-requests.cjs');
const { killOwnedProcessTree } = require('./owned-process-tree.cjs');
const maxMessageBytes = 40 * 1024 * 1024;
const inputWaitMs = 10 * 60 * 1000;

function nativeCodexExecutable(executable,{platform=process.platform,arch=process.arch}={}) {
  if(platform!=='win32'||typeof executable!=='string'||!/\.(cmd|bat)$/i.test(executable))return executable;
  const triple=arch==='arm64'?'aarch64-pc-windows-msvc':arch==='x64'?'x86_64-pc-windows-msvc':null;
  if(!triple)throw new Error('현재 Windows 아키텍처의 Codex 실행을 지원하지 않습니다.');
  const root=path.join(path.dirname(executable),'node_modules','@openai','codex'),vendors=[path.join(root,'vendor')];
  try{vendors.unshift(path.join(path.dirname(require.resolve('@openai/codex-win32-'+arch+'/package.json',{paths:[root]})),'vendor'));}catch{}
  for(const vendor of vendors)for(const folder of ['bin','codex']){
    const candidate=path.join(vendor,triple,folder,'codex.exe');
    if(fs.existsSync(candidate)&&fs.statSync(candidate).isFile())return candidate;
  }
  throw new Error('npm Codex의 네이티브 실행 파일을 찾을 수 없습니다. Codex 설치를 복구하거나 codex.exe를 지정해주세요.');
}

// Persistent structured transport. Authentication remains owned by the provider.
class CodexAppServer extends EventEmitter {
  constructor({ executable, cwd, experimental = false, spawnProcess = spawn, terminate = killOwnedProcessTree }) {
    super();
    this.executable=executable;this.cwd=cwd;this.spawnProcess=spawnProcess;this.terminate=terminate;
    this.experimental=experimental;
    this.requests=new PendingRequests();this.serverRequests=new Map();this.requestScopes=new Map();this.inputHolds=new Map();this.nextId=1;
    this.buffer='';this.bufferBytes=0;this.scanOffset=0;this.decoder=new StringDecoder('utf8');this.ready=false;this.closed=false;
  }

  start() {
    if(this.starting)return this.starting;
    this.starting=this.connect();return this.starting;
  }

  async connect() {
    if(this.closed)throw new Error('종료된 실행 연결입니다.');
    if(!this.executable)throw new Error('Codex 실행 파일을 찾을 수 없습니다.');
    const child=this.spawnProcess(nativeCodexExecutable(this.executable),['app-server','--listen','stdio://'],{
      cwd:this.cwd,windowsHide:true,stdio:['pipe','pipe','pipe'],env:{...process.env}
    });
    this.child=child;
    child.stdout.on('data',chunk=>this.receive(this.decoder.write(chunk)));
    // Provider logs may contain account data; never forward them to the renderer.
    child.stderr.on('data',()=>{});
    child.stdin.on('error',()=>this.fail(new Error('실행 서버 입력 연결이 끊겼습니다.')));
    child.on('error',()=>this.fail(new Error('Codex 실행 서버를 시작하지 못했습니다.')));
    child.on('exit',(code,signal)=>{
      this.ready=false;this.exited=true;
      this.fail(new Error(this.closed?'실행 연결이 종료되었습니다.':'Codex 실행 서버가 종료되었습니다.'));
      this.emit('disconnected',{code,signal,expected:this.closed});
    });
    try {
      const result=await this.request('initialize',{clientInfo:{name:'empty_room',title:'empty-room',version:'0.1.0'},capabilities:{experimentalApi:this.experimental,...(this.experimental?{mcpServerOpenaiFormElicitation:true}:{})}},20000);
      this.send({method:'initialized'});this.ready=true;return result;
    }catch(error){await this.close();throw error;}
  }

  send(message,callback) {
    if(this.closed||this.exited||!this.child?.stdin.writable)throw new Error('실행 서버가 연결되어 있지 않습니다.');
    this.child.stdin.write(JSON.stringify(message)+'\n',callback);
  }

  request(method,params={},timeout=45000) {
    const id=this.nextId++;
    this.requestScopes.set(id,{method,threadId:params?.threadId});
    const pending=this.requests.create(id,timeout,'실행 서버 응답 시간이 초과되었습니다: '+method,done=>this.send({id,method,params},done));
    if(['thread/resume','turn/start','turn/steer'].includes(method))for(const hold of this.inputHolds.values())if(hold.blocking!==false&&hold.threadId===params?.threadId&&this.requests.pause(id,hold.token))hold.requests.push(id);
    return pending.catch(error=>{
      if(error.code==='REQUEST_TIMEOUT'&&['turn/start','turn/steer','turn/interrupt','mcpServer/tool/call'].includes(method)){
        this.ready=false;
        this.fail(error);
        this.close().catch(()=>{});
      }
      throw error;
    }).finally(()=>this.requestScopes.delete(id));
  }

  holdForInput(threadId,requestId,{timeoutMs=inputWaitMs,blocking=true}={}) {
    if(!this.serverRequests.has(requestId)||typeof threadId!=='string'||!threadId)return null;
    if(this.inputHolds.has(requestId))return this.inputHolds.get(requestId).expiresAt;
    if(!Number.isSafeInteger(timeoutMs)||timeoutMs<0||typeof blocking!=='boolean')throw new Error('사용자 입력의 대기 설정을 확인해주세요.');
    const waitMs=Math.min(timeoutMs,inputWaitMs),hold={token:Symbol('user-input'),threadId,blocking,requests:[],timer:null,deadline:performance.now()+waitMs,expiresAt:Date.now()+waitMs};
    if(blocking)for(const [id,scope]of this.requestScopes)if(scope.threadId===threadId&&['thread/resume','turn/start','turn/steer'].includes(scope.method)&&this.requests.pause(id,hold.token))hold.requests.push(id);
    this.inputHolds.set(requestId,hold);
    hold.timer=setTimeout(()=>{if(this.inputHolds.get(requestId)===hold)this.expireInput(requestId);},waitMs);hold.timer.unref?.();
    return hold.expiresAt;
  }

  expireInput(requestId) {
    const hold=this.inputHolds.get(requestId);if(!hold)return;
    const pending=this.serverRequests.has(requestId);
    try{if(pending)this.reject(requestId,'사용자 입력 대기 시간이 만료되었습니다. 다시 요청해주세요.');}catch{}
    finally{this.serverRequests.delete(requestId);this.releaseInput(requestId);}
    if(pending)this.emit('input-expired',{requestId,threadId:hold.threadId});
  }

  releaseInput(requestId) {
    const hold=this.inputHolds.get(requestId);if(!hold)return;
    this.inputHolds.delete(requestId);clearTimeout(hold.timer);
    for(const id of hold.requests)this.requests.resume(id,hold.token);
  }

  clearInputs() {
    for(const id of this.inputHolds.keys())this.releaseInput(id);
  }

  inputLive(requestId) {
    if(!this.serverRequests.has(requestId))return false;
    const hold=this.inputHolds.get(requestId);
    if(hold&&(performance.now()>=hold.deadline||Date.now()>=hold.expiresAt)){this.expireInput(requestId);return false;}
    return true;
  }

  receive(text) {
    if(this.closed)return;
    this.buffer+=text;this.bufferBytes+=Buffer.byteLength(text);
    let newline;
    while((newline=this.buffer.indexOf('\n',this.scanOffset))>=0){
      const raw=this.buffer.slice(0,newline),bytes=Buffer.byteLength(raw);
      if(bytes>maxMessageBytes){this.buffer='';this.bufferBytes=0;this.scanOffset=0;this.fail(new Error('실행 서버의 단일 메시지가 40MB를 초과했습니다.'));this.close().catch(()=>{});return;}
      const line=raw.trim();this.buffer=this.buffer.slice(newline+1);this.bufferBytes-=bytes+1;this.scanOffset=0;
      if(!line)continue;
      let message;
      try{message=JSON.parse(line);}catch{this.fail(new Error('실행 서버 메시지 형식이 올바르지 않습니다.'));this.close().catch(()=>{});return;}
      if(!message||typeof message!=='object'||Array.isArray(message))continue;
      if(message.method&&message.id!==undefined){
        if(this.serverRequests.has(message.id))continue;
        this.serverRequests.set(message.id,message);
        this.emit('server-request',message);continue;
      }
      if(message.id!==undefined){
        if(message.error){const error=new Error(message.error.message||'실행 서버 요청 실패');error.code=message.error.code;this.requests.reject(message.id,error);}
        else this.requests.resolve(message.id,message.result);
      }else if(typeof message.method==='string')this.emit('notification',{method:message.method,params:message.params||{}});
    }
    this.scanOffset=this.buffer.length;
    if(this.bufferBytes>maxMessageBytes){this.buffer='';this.bufferBytes=0;this.scanOffset=0;this.fail(new Error('실행 서버의 단일 메시지가 40MB를 초과했습니다.'));this.close().catch(()=>{});}
  }

  respond(id,result) {
    if(!this.inputLive(id))throw new Error('이미 처리되었거나 만료된 실행 요청입니다.');
    this.send({id,result});this.serverRequests.delete(id);this.releaseInput(id);
  }

  reject(id,message='지원하지 않는 실행 요청입니다.') {
    if(!this.serverRequests.has(id))return;
    this.send({id,error:{code:-32601,message}});this.serverRequests.delete(id);this.releaseInput(id);
  }

  fail(error) {
    this.requests.fail(error);this.serverRequests.clear();this.clearInputs();this.requestScopes.clear();
    if(!this.closed)this.emit('failure',error);
  }

  discard(id) { this.serverRequests.delete(id);this.releaseInput(id); }

  async close() {
    if(this.closing)return this.closing;
    this.closed=true;this.ready=false;
    this.buffer='';this.bufferBytes=0;this.scanOffset=0;
    this.requests.fail(new Error('실행 연결이 종료되었습니다.'));this.serverRequests.clear();this.clearInputs();this.requestScopes.clear();
    this.closing=(async()=>{
      if(!this.child||this.exited)return;
      this.child.stdin.end();
      await new Promise(resolve=>{
        let timer;
        const finish=()=>{clearTimeout(timer);this.child.removeListener('exit',finish);resolve();};
        this.child.once('exit',finish);
        timer=setTimeout(()=>{this.terminate(this.child.pid).then(finish,error=>{this.emit('failure',error);finish();});},1500);
      });
    })();
    return this.closing;
  }
}

module.exports={CodexAppServer,nativeCodexExecutable};
