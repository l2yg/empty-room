const test=require('node:test');
const assert=require('node:assert/strict');
const crypto=require('node:crypto');
const {WorkspaceRemote}=require('../app/src/main/workspace-remote.cjs');
const {WorkspaceWebhooks}=require('../app/src/main/workspace-webhooks.cjs');
const {WorkspaceWebhookSignatures}=require('../app/src/main/workspace-webhook-signatures.cjs');

const routine='a'.repeat(32),secret='test-only-webhook-secret',delivery='12345678-1234-1234-1234-123456789abc';
function response(){return {headers:{},destroyed:false,writableEnded:false,setHeader(key,value){this.headers[key.toLowerCase()]=value;},writeHead(status,headers={}){this.statusCode=status;for(const [key,value]of Object.entries(headers))this.setHeader(key,value);},end(body){this.body=JSON.parse(body);this.writableEnded=true;}};}
function request({event='issues',repository='owner/project',headers={},rawExtra=[],body}={}){
  const bytes=body??Buffer.from(JSON.stringify({repository:{full_name:repository},action:'opened',issue:{title:'제목',body:'외부 데이터'}}));
  const values={host:'room.example','content-type':'application/json','content-length':String(bytes.length),'x-hub-signature-256':'sha256='+crypto.createHmac('sha256',secret).update(bytes).digest('hex'),'x-github-event':event,'x-github-delivery':delivery,...headers};
  return {method:'POST',url:'/events/github/'+routine,headers:values,rawHeaders:[...Object.entries(values).flat(),...rawExtra],socket:{remoteAddress:'127.0.0.1'},aborted:false,resume(){},destroy(){this.aborted=true;},iterator(){return(async function*(){yield bytes;})();}};
}
function setup({enabled=true,onVerify=()=>{},receiveError=null}={}){
  const calls=[],item={id:routine,revision:'revision',digest:'digest',events:['issues'],repositories:['owner/project']};
  const backend={async request(method,params){calls.push({method,params});if(method==='workspace.runtime.webhook.verify'){onVerify();return {valid:true};}assert.equal(method,'workspace.runtime.webhook.receive');if(receiveError)throw new Error(receiveError);return {accepted:true,status:'queued'};}};
  const signatures=Object.create(WorkspaceWebhookSignatures.prototype);signatures.read=async()=>item;signatures.token=()=>secret;signatures.backend=backend;
  const receiver=new WorkspaceWebhooks({backend,signatures}),remote=new WorkspaceRemote(null,{receiveWebhook:(req,res,active)=>receiver.handleHttps(req,res,active)});remote.server={listening:true};remote.webhooksEnabled=enabled;
  return {remote,receiver,calls};
}

test('explicit HTTPS opt-in forwards raw signed GitHub bytes without starting a local receiver',async()=>{
  const {remote,receiver,calls}=setup(),res=response();await remote.handle(request(),res);
  assert.equal(res.statusCode,202);assert.deepEqual(res.body,{accepted:true,duplicate:false,status:'queued'});assert.equal(receiver.server,null);
  const received=calls.find(call=>call.method==='workspace.runtime.webhook.receive');assert.equal(received.params.routineId,routine);assert.equal(received.params.eventId,'github:'+delivery);assert.match(received.params.text,/제목/);assert.match(received.params.text,/원문 SHA-256/);
  assert.equal(remote.pending,0);assert.equal(receiver.pending,0);assert.equal(JSON.stringify(res).includes(secret),false);
});

test('HTTPS opt-out, browser Origin and unsigned Bearer paths never authenticate a webhook',async()=>{
  const off=setup({enabled:false}),offRes=response();await off.remote.handle(request(),offRes);assert.equal(offRes.statusCode,404);assert.equal(off.calls.length,0);
  const active=setup(),origin=response();await active.remote.handle(request({headers:{origin:'https://room.example'}}),origin);assert.equal(origin.statusCode,403);
  const bearer=request();bearer.url='/events/'+routine;const unsigned=response();await active.remote.handle(bearer,unsigned);assert.equal(unsigned.statusCode,404);assert.equal(active.calls.length,0);
});

test('bad or duplicated signatures and compressed bodies never dispatch a routine',async()=>{
  for(const options of [{headers:{'x-hub-signature-256':'sha256='+'0'.repeat(64)}},{rawExtra:['X-Hub-Signature-256','sha256='+'0'.repeat(64)]},{headers:{'content-encoding':'gzip'}},{headers:{'content-length':'65537'}}]){
    const {remote,receiver,calls}=setup(),res=response();await remote.handle(request(options),res);assert.ok([401,413,415].includes(res.statusCode));assert.equal(calls.some(call=>call.method==='workspace.runtime.webhook.receive'),false);assert.equal(receiver.pending,0);assert.equal(remote.pending,0);
  }
});

test('ping, unselected events and repositories are filtered after signature validation',async()=>{
  for(const options of [{event:'ping'},{event:'push'},{repository:'foreign/project'}]){const {remote,calls}=setup(),res=response();await remote.handle(request(options),res);assert.equal(res.statusCode,200);assert.equal(res.body.status,'filtered');assert.equal(calls.some(call=>call.method==='workspace.runtime.webhook.receive'),false);}
});

test('stopping the HTTPS listener during authentication prevents subsequent dispatch',async()=>{
  let fixture;fixture=setup({onVerify:()=>{fixture.remote.server={listening:true};}});const res=response();await fixture.remote.handle(request(),res);assert.equal(fixture.calls.some(call=>call.method==='workspace.runtime.webhook.receive'),false);assert.equal(fixture.remote.pending,0);assert.equal(fixture.receiver.pending,0);
});

test('backend duplicate conflicts and failures disclose no secret or internal error',async()=>{
  for(const [error,status]of [['같은 이벤트 ID의 본문 변경',409],['C:/private/secret-path',503]]){const {remote,receiver}=setup({receiveError:error}),res=response();await remote.handle(request(),res);assert.equal(res.statusCode,status);assert.equal(JSON.stringify(res.body).includes(secret),false);assert.equal(JSON.stringify(res.body).includes('C:/private'),false);assert.equal(remote.pending,0);assert.equal(receiver.pending,0);}
});
