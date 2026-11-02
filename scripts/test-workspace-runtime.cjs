const test=require('node:test');
const assert=require('node:assert/strict');
const {EventEmitter}=require('node:events');
const {WorkspaceRuntime}=require('../app/src/main/workspace-runtime.cjs');
const {validPermissions,grantPermissions}=require('../app/src/main/workspace-permissions.cjs');
const {normalizeElicitation,elicitationContent}=require('../app/src/main/workspace-elicitation.cjs');

function fixture() {
  const calls=[],writes=[],events=[],responses=[];
  const conversation={id:'chat',members:['research','review'],resultOwnerId:'research',threadIds:{}};
  const agents={research:{id:'research',name:'조사',provider:'codex',projectRoot:'C:/work',instructions:'근거 조사',canCommunicate:true},review:{id:'review',name:'검증',provider:'codex',projectRoot:'C:/work',instructions:'검증',canCommunicate:false}};
  class Server extends EventEmitter {
    async start(){this.ready=true;}
    async request(method,params){
      calls.push({method,params});
      if(method==='account/read')return {account:{type:'chatgpt'}};
      if(method==='thread/start')return {thread:{id:'thread-'+calls.filter(call=>call.method==='thread/start').length},model:params.model||'default-model'};
      if(method==='thread/resume')return {thread:{id:params.threadId},model:params.model||'default-model'};
      if(method==='turn/start')return {turn:{id:'turn-'+calls.filter(call=>call.method==='turn/start').length}};
      return {};
    }
    respond(id,result){responses.push({id,result});}
    reject(id,message){responses.push({id,error:message});}
    async close(){this.ready=false;}
  }
  const server=new Server();
  const backend={async request(method,params){
    writes.push({method,params:structuredClone(params)});
    if(method==='workspace.conversation.get')return structuredClone(conversation);
    if(method==='workspace.runtime.agent')return structuredClone(agents[params.id]);
    if(method==='workspace.runtime.delivery.claim')return {claimed:true};
    if(method==='workspace.runtime.files.check')return {allowed:true};
    if(method==='workspace.memory.search')return [];
    if(method==='workspace.runtime.session'){conversation.threadIds[params.agentId]=params.threadId;(conversation.threadToolVersions||={})[params.agentId]=params.toolVersion;(conversation.threadToolSignatures||={})[params.agentId]=params.toolSignature;return structuredClone(conversation);}
    return {};
  }};
  const runtime=new WorkspaceRuntime({backend,resolveExecutable:()=>'/codex',home:'/home',publish:event=>events.push(event),createServer:()=>server});
  return {runtime,server,calls,writes,events,responses,agents,conversation};
}
const message=(id,targets=['research'])=>({id,conversationId:'chat',senderId:'user',body:'자료 조사',targets});
const settle=()=>new Promise(resolve=>setImmediate(resolve));

test('DOCX model read and proposals use the active request scope and registered file identifiers',async()=>{
  const f=fixture();await f.runtime.execute(message('office-model'));
  try{
    const tools=f.calls.find(call=>call.method==='thread/start').params.dynamicTools;
    assert.ok(tools.find(tool=>tool.name==='workspace_office_read'));assert.ok(tools.find(tool=>tool.name==='draft_office'));
    const officeEditsSchema=tools.find(tool=>tool.name==='draft_office').inputSchema.properties.edits.items;
    assert.deepEqual(officeEditsSchema.properties.bold.type,['boolean','null']);assert.deepEqual(officeEditsSchema.properties.italic.type,['boolean','null']);assert.equal(officeEditsSchema.required.includes('bold'),false);
    assert.deepEqual(officeEditsSchema.properties.fontSize,{type:['number','null'],minimum:1,maximum:400,multipleOf:0.5});
    assert.deepEqual(officeEditsSchema.properties.underline.type,['string','null']);assert.equal(officeEditsSchema.properties.underline.enum.length,19);assert.ok(officeEditsSchema.properties.underline.enum.includes('none'));assert.ok(officeEditsSchema.properties.underline.enum.includes(null));
    assert.deepEqual(officeEditsSchema.properties.color,{type:['string','null'],pattern:'^(?:auto|[0-9a-fA-F]{6})$'});
    assert.deepEqual(officeEditsSchema.properties.fontFamily,{type:['string','null'],minLength:1,maxLength:128});
    for(const name of ['strike','doubleStrike'])assert.deepEqual(officeEditsSchema.properties[name],{type:['boolean','null']});assert.deepEqual(officeEditsSchema.properties.verticalAlignment,{type:['string','null'],enum:['baseline','superscript','subscript',null]});
    assert.deepEqual(officeEditsSchema.properties.highlight.type,['string','null']);assert.equal(officeEditsSchema.properties.highlight.enum.length,18);assert.ok(officeEditsSchema.properties.highlight.enum.includes('none'));assert.ok(officeEditsSchema.properties.highlight.enum.includes(null));
    for(const name of ['spaceBefore','spaceAfter'])assert.deepEqual(officeEditsSchema.properties[name],{type:['number','null'],minimum:0,maximum:1584,multipleOf:0.05});
    for(const name of ['indentLeft','indentRight','indentStart','indentEnd','indentFirstLine','indentHanging'])assert.deepEqual(officeEditsSchema.properties[name],{type:['number','null'],minimum:['indentFirstLine','indentHanging'].includes(name)?0:-1584,maximum:1584,multipleOf:0.05});
    assert.deepEqual(officeEditsSchema.properties.lineSpacing.anyOf[0].properties,{rule:{type:'string',enum:['auto','exact','atLeast']},value:{type:'integer',minimum:0,maximum:31680}});assert.deepEqual(officeEditsSchema.properties.lineSpacing.anyOf[1],{type:'null'});
    assert.deepEqual(officeEditsSchema.properties.alignment.type,['string','null']);assert.equal(officeEditsSchema.properties.alignment.enum.length,13);assert.ok(officeEditsSchema.properties.alignment.enum.includes('both'));assert.ok(officeEditsSchema.properties.alignment.enum.includes(null));
    const argumentsByTool={workspace_office_read:{fileId:'file',offset:50,revision:'a'.repeat(64)},draft_office:{fileId:'file',revision:'a'.repeat(64),title:'본문 변경',edits:[{index:0,original:'원문',text:'변경'}]}};
    for(const [tool,args]of Object.entries(argumentsByTool)){
      await f.runtime.serverRequest({id:tool,method:'item/tool/call',params:{threadId:'thread-1',callId:tool,tool,arguments:args}});
      const method=tool==='draft_office'?'workspace.runtime.officeEdit.propose':'workspace.runtime.officeEdit.model.read',request=f.writes.find(call=>call.method===method);
      assert.deepEqual(request.params,{...args,conversationId:'chat',agentId:'research',rootId:'office-model',sourceMessageId:'office-model',operationId:tool});
      assert.equal(f.responses.find(response=>response.id===tool).result.success,true);
    }
  }finally{await f.runtime.close();}
});

test('file and write permission approvals require an explicit ownership allow response',async()=>{
  for(const method of ['item/fileChange/requestApproval','item/permissions/requestApproval','item/commandExecution/requestApproval']){
    for(const result of [undefined,null,{},false,{allowed:false},{allowed:1},{allowed:'true'},[]]){
      const f=fixture();await f.runtime.execute(message('ownership-response'));
      const permissions={fileSystem:{write:['C:/work/a.py']}};
      if(method==='item/fileChange/requestApproval')f.server.emit('notification',{method:'item/started',params:{threadId:'thread-1',item:{id:'ownership-patch',type:'fileChange',changes:[{path:'a.py',kind:'update'}]}}});
      const params={threadId:'thread-1',turnId:'turn-1',itemId:'ownership-patch',...(method==='item/permissions/requestApproval'?{permissions}:method==='item/commandExecution/requestApproval'?{additionalPermissions:permissions}:{})};
      const request=f.runtime.backend.request.bind(f.runtime.backend);
      try{
        await f.runtime.serverRequest({id:'ownership-approval',method,params});
        const id=f.runtime.pendingApprovals()[0].id,pending=f.runtime.approvals.get(id);
        f.runtime.backend.request=async(method,params)=>method==='workspace.runtime.files.check'?result:request(method,params);
        await assert.rejects(f.runtime.resolveApproval(id,{approved:true,permissions,scope:'turn'}),/명시적인 허용/);
        assert.equal(f.responses.some(response=>response.id==='ownership-approval'),false);
        assert.equal(f.runtime.approvals.has(id),true);assert.equal(pending.checkingOwnership,undefined);assert.equal(pending.ownershipChecked,undefined);assert.equal(pending.permissionsOwnershipSignature,undefined);
        f.runtime.backend.request=request;
        await f.runtime.resolveApproval(id,{approved:true,permissions,scope:'turn'});
        assert.equal(f.runtime.approvals.has(id),false);assert.ok(f.responses.find(response=>response.id==='ownership-approval').result);
      }finally{await f.runtime.close();}
    }
  }
});

test('post-write ownership checks treat missing or denied allow responses as violations',async()=>{
  for(const result of [null,{}, {allowed:false}]){
    const f=fixture();await f.runtime.execute(message('ownership-post-write'));
    const context=f.runtime.threads.get('thread-1'),request=f.runtime.backend.request.bind(f.runtime.backend);
    f.runtime.backend.request=async(method,params)=>method==='workspace.runtime.files.check'?result:request(method,params);
    try{
      f.runtime.checkFiles(context,'post-write',[{path:'a.py'}]);await Promise.all([...context.fileChecks]);
      assert.equal(context.cancelRequested,true);assert.match(context.fileViolation,/명시적인 허용/);
      assert.ok(f.writes.find(call=>call.method==='workspace.runtime.message'&&call.params.details?.type==='ownershipViolation'));
      assert.ok(f.calls.find(call=>call.method==='turn/interrupt'));
    }finally{await f.runtime.close();}
  }
});

test('async workspace tool results do not return prior-account text or images after account or connection changes',async()=>{
  for(const tool of ['workspace_documents','workspace_files'])for(const change of ['account','replacement','invalidated']){
    const f=fixture();await f.runtime.execute(message('tool-account-scope'));
    const request=f.runtime.backend.request.bind(f.runtime.backend);let release,entered;
    const ready=new Promise(resolve=>{entered=resolve;}),response=new Promise(resolve=>{release=resolve;});
    if(tool==='workspace_documents')f.runtime.backend.request=async(method,params)=>{if(method==='workspace.runtime.document'){entered();return response;}return request(method,params);};
    else f.runtime.readLibraryFile=async()=>{entered();return response;};
    try{
      const pending=f.runtime.serverRequest({id:'late-tool-result',method:'item/tool/call',params:{threadId:'thread-1',callId:'late-tool-result',tool,arguments:{action:'read',id:'fixture'}}});await ready;
      if(change==='account')f.server.emit('notification',{method:'account/updated',params:{}});
      if(change==='replacement')f.runtime.connection={ready:true,close:async()=>{}};
      if(change==='invalidated')f.runtime.invalidated.add(f.server);
      release({body:'fixture-private-document',image:'data:image/png;base64,fixture-private-image'});await pending;
      const result=f.responses.find(response=>response.id==='late-tool-result').result;
      assert.equal(result.success,false);assert.equal(result.contentItems.some(item=>item.type==='inputImage'),false);
      assert.equal(JSON.stringify(result).includes('fixture-private'),false);assert.match(result.contentItems[0].text,/계정이나 실행 연결이 변경/);
    }finally{release?.({});f.runtime.connection=f.server;await f.runtime.close();}
  }
});

test('observed account changes expire approvals questions and external inputs without accepting them',async()=>{
  const f=fixture();await f.runtime.execute(message('account-inputs'));
  const requests=[
    {id:'old-command',method:'item/commandExecution/requestApproval',params:{threadId:'thread-1',turnId:'turn-1',command:'echo example'}},
    {id:'old-question',method:'item/tool/requestUserInput',params:{threadId:'thread-1',turnId:'turn-1',questions:[{id:'free',question:'입력하세요',isOther:true}]}},
    {id:'old-form',method:'mcpServer/elicitation/request',params:{threadId:'thread-1',serverName:'fixture',mode:'form',message:'설정 확인',requestedSchema:{type:'object',properties:{}}}}
  ];
  try{
    for(const request of requests)await f.runtime.serverRequest(request);
    const pending=f.runtime.pendingApprovals();assert.equal(pending.length,3);
    f.server.emit('notification',{method:'account/updated',params:{}});
    assert.equal(f.runtime.pendingApprovals().length,0);
    for(const request of requests){const response=f.responses.find(item=>item.id===request.id);assert.ok(response?.error);assert.equal(response.result,undefined);assert.match(response.error,/계정 상태가 변경/);}
    for(const approval of pending)assert.throws(()=>f.runtime.resolveApproval(approval.id,{approved:true,action:'accept',content:{}}),/만료/);
    assert.equal(f.runtime.executions()[0].status,'running');
  }finally{await f.runtime.close();}
});

test('a failed login completion alone does not invalidate unrelated pending approvals',async()=>{
  const f=fixture();await f.runtime.execute(message('failed-login-pending'));
  try{
    await f.runtime.serverRequest({id:'current-command',method:'item/commandExecution/requestApproval',params:{threadId:'thread-1',command:'echo example'}});
    const id=f.runtime.pendingApprovals()[0].id;
    f.server.emit('notification',{method:'account/login/completed',params:{loginId:'failed-external-login',success:false}});
    assert.equal(f.runtime.pendingApprovals()[0].id,id);assert.equal(f.runtime.approvalCurrent(f.runtime.approvals.get(id)),true);
    f.runtime.resolveApproval(id,{approved:false});assert.ok(f.responses.find(item=>item.id==='current-command').result);
  }finally{await f.runtime.close();}
});

test('account status rejects stale reads after an account notification on the same server',async()=>{
  for(const method of ['account/updated','account/login/completed']){
    const f=fixture(),original=f.server.request.bind(f.server);let release,entered;
    const ready=new Promise(resolve=>{entered=resolve;}),response=new Promise(resolve=>{release=resolve;});
    f.server.request=async(method,params)=>{if(method==='account/read'){entered();return response;}return original(method,params);};
    try{
      const pending=f.runtime.status();await ready;const rejected=assert.rejects(pending,/계정 상태가 변경/);
      f.server.emit('notification',{method,params:{loginId:'changed',success:true}});
      release({account:{type:'chatgpt',email:'earlier@example.test'}});await rejected;
    }finally{release({account:null});await f.runtime.close();}
  }
});

test('an auth operation invalidates earlier reads and publishes refresh after its changing flag clears',async()=>{
  const f=fixture(),original=f.server.request.bind(f.server);let release,entered;
  const ready=new Promise(resolve=>{entered=resolve;}),response=new Promise(resolve=>{release=resolve;});
  f.server.request=async(method,params)=>{if(method==='account/read'){entered();return response;}return original(method,params);};
  const published=f.runtime.publish;const flags=[];
  f.runtime.publish=event=>{if(event.type==='workspace.provider')flags.push(!!f.runtime.authChanging);published(event);};
  try{
    const pending=f.runtime.status();await ready;const rejected=assert.rejects(pending,/계정 상태가 변경/);
    await f.runtime.changeAuth(async()=>({done:true}));
    release({account:{type:'chatgpt'}});await rejected;
    assert.equal(flags.at(-1),false);assert.equal(f.events.at(-1).type,'workspace.provider');
  }finally{release({account:null});await f.runtime.close();}
});

test('account status does not issue a read while an auth operation is active',async()=>{
  const f=fixture();let release,entered;
  const ready=new Promise(resolve=>{entered=resolve;}),hold=new Promise(resolve=>{release=resolve;});
  try{
    const changing=f.runtime.changeAuth(async()=>{entered();await hold;});await ready;
    await assert.rejects(f.runtime.status(),/계정 연결을 변경 중/);
    assert.equal(f.calls.some(call=>call.method==='account/read'),false);
    release();await changing;
  }finally{release();await f.runtime.close();}
});

test('logout does not dispatch after an account change while its confirmation read is pending',async()=>{
  const f=fixture(),original=f.server.request.bind(f.server);let release,entered;
  const ready=new Promise(resolve=>{entered=resolve;}),response=new Promise(resolve=>{release=resolve;});
  try{
    const status=await f.runtime.status();
    f.server.request=async(method,params)=>{if(method==='account/read'){entered();return response;}return original(method,params);};
    const pending=f.runtime.logout(status.accountVersion);await ready;const rejected=assert.rejects(pending,/계정이나 실행 연결이 변경/);
    f.server.emit('notification',{method:'account/updated',params:{}});release({account:{type:'chatgpt'}});await rejected;
    assert.equal(f.calls.some(call=>call.method==='account/logout'),false);assert.equal(f.runtime.authChanging,false);
  }finally{release?.({account:null});await f.runtime.close();}
});

test('account status rejects a response from a disconnected replaced or unready server',async()=>{
  for(const change of ['disconnected','replaced','unready']){
    const f=fixture(),original=f.server.request.bind(f.server);let release,entered;
    const ready=new Promise(resolve=>{entered=resolve;});
    const response=new Promise(resolve=>{release=resolve;});
    f.server.request=async(method,params)=>{if(method==='account/read'){entered();return response;}return original(method,params);};
    try{
      const pending=f.runtime.status();await ready;
      if(change==='disconnected')f.server.emit('disconnected');
      else if(change==='replaced')f.runtime.connection={ready:true,close:async()=>{}};
      else f.server.ready=false;
      const rejected=assert.rejects(pending,/연결이 변경/);
      release({account:{type:'chatgpt',email:'previous@example.test'}});await rejected;
      assert.equal(f.events.some(event=>JSON.stringify(event).includes('previous@example.test')),false);
    }finally{release({account:null});await f.runtime.close();}
  }
});

test('account status preserves current subscription label and version on an unchanged connection',async()=>{
  const f=fixture(),original=f.server.request.bind(f.server);
  f.server.request=async(method,params)=>method==='account/read'?{account:{type:'chatgpt',email:'current@example.test'}}:original(method,params);
  try{const first=await f.runtime.status(),second=await f.runtime.status();assert.equal(first.signedIn,true);assert.equal(first.connected,true);assert.equal(first.accountLabel,'current@example.test');assert.equal(first.accountVersion,second.accountVersion);assert.match(first.accountVersion,/^[a-f0-9]{64}$/);}
  finally{await f.runtime.close();}
});

test('disconnected native server cannot be replaced until its process exit is confirmed',async()=>{
  const servers=[],events=[];
  class Server extends EventEmitter{
    constructor(){super();this.child={pid:123};this.exited=false;}
    async start(){this.ready=true;}
    async close(){this.ready=false;}
  }
  const runtime=new WorkspaceRuntime({backend:{request:async()=>({})},resolveExecutable:()=>'/codex',home:'/home',publish:event=>events.push(event),createServer:()=>{const server=new Server();servers.push(server);return server;}});
  try{
    const first=await runtime.server();first.emit('disconnected');
    await assert.rejects(runtime.server(),/종료/);assert.equal(servers.length,1);assert.equal(runtime.connection,first);
    await assert.rejects(runtime.server(),/종료/);assert.equal(servers.length,1);
    first.exited=true;
    const next=await runtime.server();assert.notEqual(next,first);assert.equal(servers.length,2);assert.equal(runtime.authRecoveryBlocked,null);
    assert.ok(events.some(event=>event.type==='workspace.provider'&&event.connected===false));
    assert.equal(next.ready,true);
  }finally{for(const server of servers)server.exited=true;await runtime.close();}
});

test('a confirmed exit after closing permits exactly one replacement for concurrent recovery requests',async()=>{
  const servers=[];let releaseClose;
  const closed=new Promise(resolve=>{releaseClose=resolve;});
  class Server extends EventEmitter{
    constructor(){super();this.child={pid:123};this.exited=false;}
    async start(){this.ready=true;}
    async close(){this.ready=false;if(this===servers[0]){await closed;this.exited=true;}else this.exited=true;}
  }
  const runtime=new WorkspaceRuntime({backend:{request:async()=>({})},resolveExecutable:()=>'/codex',home:'/home',publish:()=>{},createServer:()=>{const server=new Server();servers.push(server);return server;}});
  try{
    const first=await runtime.server();first.emit('disconnected');
    const pending=[runtime.server(),runtime.server()];assert.equal(servers.length,1);releaseClose();
    const [left,right]=await Promise.all(pending);assert.equal(left,right);assert.notEqual(left,first);assert.equal(servers.length,2);
  }finally{releaseClose();await runtime.close();}
});

test('identified new thread accepts only preparation elicitation while session persistence is pending',async()=>{
  const f=fixture(),request=f.runtime.backend.request.bind(f.runtime.backend);let enter,release;
  const entered=new Promise(resolve=>{enter=resolve;}),gate=new Promise(resolve=>{release=resolve;});
  f.runtime.backend.request=async(method,params)=>{if(method==='workspace.runtime.session'){enter();await gate;}return request(method,params);};
  const execution=f.runtime.execute(message('new-thread-input'));
  try{
    await entered;assert.equal(f.runtime.threads.get('thread-1').startingThread,'thread-1');
    await f.runtime.serverRequest({id:'initial-form',method:'mcpServer/elicitation/request',params:{threadId:'thread-1',serverName:'fixture',mode:'form',message:'설정 확인',requestedSchema:{type:'object',properties:{}}}});
    const approval=f.runtime.pendingApprovals()[0];assert.ok(approval);await f.runtime.resolveApproval(approval.id,{action:'accept',content:{}});
    assert.deepEqual(f.responses.find(item=>item.id==='initial-form').result,{action:'accept',content:{}});
    await f.runtime.serverRequest({id:'initial-command',method:'item/commandExecution/requestApproval',params:{threadId:'thread-1',command:'example'}});
    assert.ok(f.responses.find(item=>item.id==='initial-command').error);
    await f.runtime.serverRequest({id:'unidentified-form',method:'mcpServer/elicitation/request',params:{threadId:'other-thread',serverName:'fixture',mode:'form',message:'설정 확인',requestedSchema:{type:'object',properties:{}}}});
    assert.ok(f.responses.find(item=>item.id==='unidentified-form').error);
  }finally{release();await execution;await f.runtime.close();}
});

test('failed new-thread persistence expires preparation inputs and removes the provisional binding',async()=>{
  const f=fixture(),request=f.runtime.backend.request.bind(f.runtime.backend);
  f.runtime.backend.request=async(method,params)=>{
    if(method==='workspace.runtime.session'){
      await f.runtime.serverRequest({id:'failed-initial-form',method:'mcpServer/elicitation/request',params:{threadId:params.threadId,serverName:'fixture',mode:'form',message:'설정 확인',requestedSchema:{type:'object',properties:{}}}});
      throw new Error('fixture persistence failure');
    }
    return request(method,params);
  };
  try{await f.runtime.execute(message('new-thread-failure'));assert.equal(f.runtime.pendingApprovals().length,0);assert.equal(f.runtime.threads.has('thread-1'),false);assert.ok(f.responses.find(item=>item.id==='failed-initial-form').error);}finally{await f.runtime.close();}
});

test('new-thread preparation waits for the user even after session persistence has completed',async()=>{
  const f=fixture(),request=f.runtime.backend.request.bind(f.runtime.backend);let entered;
  const ready=new Promise(resolve=>{entered=resolve;});
  f.runtime.backend.request=async(method,params)=>{
    if(method==='workspace.runtime.session'){
      await f.runtime.serverRequest({id:'waiting-initial-form',method:'mcpServer/elicitation/request',params:{threadId:params.threadId,serverName:'fixture',mode:'form',message:'설정 확인',requestedSchema:{type:'object',properties:{}}}});
      entered();
    }
    return request(method,params);
  };
  const execution=f.runtime.execute(message('new-thread-user-wait'));
  try{
    await ready;await settle();await settle();assert.equal(f.calls.some(call=>call.method==='turn/start'),false);
    const approval=f.runtime.pendingApprovals()[0];assert.ok(approval);assert.equal(f.runtime.threads.get('thread-1').loaded,true);
    await f.runtime.resolveApproval(approval.id,{action:'accept',content:{}});await execution;
    assert.ok(f.responses.find(item=>item.id==='waiting-initial-form').result);assert.equal(f.runtime.threads.get('thread-1').preparationWake,null);
  }finally{await f.runtime.close();await execution;}
});

test('browser handoff blocks new parallel tools and approvals until explicit user completion',async()=>{
  const f=fixture(),browser=[];f.runtime.browserWorkspace=async params=>{browser.push(params.action);return {};};await f.runtime.execute(message('browser-wait'));
  await f.runtime.serverRequest({id:'prior-approval',method:'item/commandExecution/requestApproval',params:{threadId:'thread-1',command:'example'}});
  const previous=f.runtime.pendingApprovals()[0];
  const handoff={id:'browser-handoff',method:'item/tool/call',params:{threadId:'thread-1',callId:'handoff',tool:'workspace_browser',arguments:{action:'handoff'}}};
  await f.runtime.serverRequest(handoff);const pending=f.runtime.pendingApprovals().find(item=>item.method==='workspace/browser/handoff');assert.ok(pending);
  assert.throws(()=>f.runtime.resolveApproval(previous.id,{approved:true}),/사용자 인계/);
  for(const request of [
    {id:'blocked-doc',method:'item/tool/call',params:{threadId:'thread-1',callId:'doc',tool:'workspace_documents',arguments:{action:'search',query:'기준'}}},
    {id:'blocked-command',method:'item/commandExecution/requestApproval',params:{threadId:'thread-1',command:'example'}},
    {id:'blocked-input',method:'mcpServer/elicitation/request',params:{threadId:'thread-1',mode:'form',serverName:'fixture',requestedSchema:{type:'object',properties:{}}}}
  ]){await f.runtime.serverRequest(request);assert.match(f.responses.at(-1).error,/사용자 인계/);}
  assert.equal(f.writes.some(call=>call.method==='workspace.runtime.document'),false);
  await f.runtime.serverRequest({...handoff,id:'duplicate'});assert.equal(f.responses.at(-1).result.success,false);assert.deepEqual(browser,['handoff']);
  await f.runtime.resolveApproval(pending.id,{action:'resume'});assert.deepEqual(browser,['handoff','resume']);
  f.runtime.resolveApproval(previous.id,{approved:false});
  await f.runtime.serverRequest({id:'after-resume',method:'item/tool/call',params:{threadId:'thread-1',callId:'doc-resumed',tool:'workspace_documents',arguments:{action:'search',query:'기준'}}});assert.equal(f.responses.at(-1).result.success,true);
  await f.runtime.close();
});

test('handoff preparation blocks new work before the user card has been published',async()=>{
  const f=fixture();let release;f.runtime.browserWorkspace=params=>params.action==='handoff'?new Promise(resolve=>{release=resolve;}):Promise.resolve({userControl:true});await f.runtime.execute(message('browser-starting'));
  const handoff=f.runtime.serverRequest({id:'starting-handoff',method:'item/tool/call',params:{threadId:'thread-1',callId:'starting',tool:'workspace_browser',arguments:{action:'handoff'}}});await settle();
  await f.runtime.serverRequest({id:'too-early',method:'item/tool/call',params:{threadId:'thread-1',callId:'parallel',tool:'workspace_documents',arguments:{action:'search',query:'기준'}}});assert.match(f.responses.at(-1).error,/사용자 인계/);assert.equal(f.writes.some(call=>call.method==='workspace.runtime.document'),false);
  release({});await handoff;await f.runtime.close();
});

test('account change during browser handoff preparation prevents a stale card and pauses that handoff',async()=>{
  for(const method of ['account/updated','account/login/completed']){
    const f=fixture(),packets=[];let release,entered;
    const ready=new Promise(resolve=>{entered=resolve;});
    f.runtime.browserWorkspace=params=>{packets.push(params);if(params.action==='handoff')return new Promise(resolve=>{release=resolve;entered();});return Promise.resolve({userControl:true});};
    await f.runtime.execute(message('account-handoff-race'));
    try{
      const handoff=f.runtime.serverRequest({id:'account-handoff',method:'item/tool/call',params:{threadId:'thread-1',callId:'account-handoff',tool:'workspace_browser',arguments:{action:'handoff'}}});await ready;
      f.server.emit('notification',{method,params:{loginId:'new-login',success:true}});
      release({});await handoff;await settle();
      assert.equal(f.runtime.pendingApprovals().length,0);assert.deepEqual(packets.map(packet=>packet.action),['handoff','pause']);assert.equal(packets[0].handoffId,packets[1].handoffId);
      const response=f.responses.find(item=>item.id==='account-handoff');assert.equal(response.result.success,false);assert.match(response.result.contentItems[0].text,/계정 상태가 변경/);
      await f.runtime.serverRequest({id:'fresh-account-command',method:'item/commandExecution/requestApproval',params:{threadId:'thread-1',command:'echo current'}});
      const current=f.runtime.pendingApprovals()[0];assert.ok(current);assert.equal(f.runtime.approvalCurrent(f.runtime.approvals.get(current.id)),true);f.runtime.resolveApproval(current.id,{approved:false});
    }finally{release?.({});await f.runtime.close();}
  }
});

test('publishing an approval cannot replace its earlier account epoch with the current one',async()=>{
  const f=fixture();await f.runtime.execute(message('stale-publish'));
  try{
    const context=f.runtime.threads.get('thread-1'),accountEpoch=f.runtime.accountEpoch||0;
    f.server.emit('notification',{method:'account/updated',params:{}});
    assert.throws(()=>f.runtime.publishApproval('stale-card',{server:f.server,context,accountEpoch,request:{id:'stale-request',method:'item/commandExecution/requestApproval',params:{threadId:'thread-1',command:'echo old'}}}),/계정 상태가 변경/);
    assert.equal(f.runtime.pendingApprovals().length,0);assert.equal(f.events.some(event=>event.type==='workspace.approval'&&event.id==='stale-card'),false);
  }finally{await f.runtime.close();}
});

test('handoff preparation failures revoke only the same host-generated handoff ID',async()=>{
  const f=fixture(),packets=[];f.runtime.browserWorkspace=async params=>{packets.push(params);if(params.action==='handoff')throw new Error('window changed');return {userControl:true};};await f.runtime.execute(message('handoff-prepare-failed'));
  await f.runtime.serverRequest({id:'failed-handoff',method:'item/tool/call',params:{threadId:'thread-1',callId:'prepare-failed',tool:'workspace_browser',arguments:{action:'handoff'}}});await settle();
  assert.deepEqual(packets.map(item=>item.action),['handoff','pause']);assert.match(packets[0].handoffId,/^[a-f0-9-]{36}$/);assert.equal(packets[0].handoffId,packets[1].handoffId);assert.equal(f.runtime.pendingApprovals().length,0);assert.equal(f.responses.find(item=>item.id==='failed-handoff').result.success,false);await f.runtime.close();
});

test('ownership approval begun before handoff cannot resume after handoff has already completed',async()=>{
  const f=fixture();f.runtime.browserWorkspace=async()=>({});await f.runtime.execute(message('browser-ownership-race'));
  f.server.emit('notification',{method:'item/started',params:{threadId:'thread-1',item:{id:'patch',type:'fileChange',changes:[{path:'a.py',kind:'update'}]}}});
  await f.runtime.serverRequest({id:'file-before-handoff',method:'item/fileChange/requestApproval',params:{threadId:'thread-1',itemId:'patch'}});const previous=f.runtime.pendingApprovals()[0];
  const request=f.runtime.backend.request.bind(f.runtime.backend);let release;f.runtime.backend.request=async(method,params)=>method==='workspace.runtime.files.check'?new Promise(resolve=>{release=resolve;}):request(method,params);
  const approval=f.runtime.resolveApproval(previous.id,{approved:true});const rejected=assert.rejects(approval,/사용자 인계/);await settle();
  await f.runtime.serverRequest({id:'handoff-race',method:'item/tool/call',params:{threadId:'thread-1',callId:'handoff-race',tool:'workspace_browser',arguments:{action:'handoff'}}});
  const pending=f.runtime.pendingApprovals().find(item=>item.method==='workspace/browser/handoff');await f.runtime.resolveApproval(pending.id,{action:'resume'});release({allowed:true});await rejected;
  assert.equal(f.responses.some(response=>response.id==='file-before-handoff'),false);await f.runtime.close();
});

test('expired and provider-resolved browser handoffs pause automation once and block work until cleanup finishes',async()=>{
  for(const mode of ['expired','resolved','not-live']){
    const f=fixture(),browser=[];let release;f.runtime.browserWorkspace=async params=>{browser.push(params.action);if(params.action==='pause')await new Promise(resolve=>{release=resolve;});return {userControl:true};};await f.runtime.execute(message('expired-browser-'+mode));
    await f.runtime.serverRequest({id:'handoff-expiry',method:'item/tool/call',params:{threadId:'thread-1',callId:'expiry',tool:'workspace_browser',arguments:{action:'handoff'}}});
    const pending=f.runtime.pendingApprovals()[0];
    if(mode==='expired')f.server.emit('input-expired',{threadId:'thread-1',requestId:'handoff-expiry'});
    else if(mode==='resolved')f.server.emit('notification',{method:'serverRequest/resolved',params:{threadId:'thread-1',requestId:'handoff-expiry'}});
    else{f.server.inputLive=()=>false;f.runtime.pendingApprovals();}
    assert.deepEqual(browser,['handoff','pause']);assert.equal(f.runtime.pendingApprovals().length,0);assert.throws(()=>f.runtime.resolveApproval(pending.id,{action:'resume'}),/만료/);
    f.server.emit('input-expired',{threadId:'thread-1',requestId:'handoff-expiry'});assert.deepEqual(browser,['handoff','pause']);
    await f.runtime.serverRequest({id:'while-pausing',method:'item/tool/call',params:{threadId:'thread-1',callId:'paused-doc',tool:'workspace_documents',arguments:{action:'search',query:'기준'}}});assert.match(f.responses.at(-1).error,/사용자 인계/);
    release();await settle();await f.runtime.close();
  }
});

test('failed browser revocation keeps new work blocked until a new handoff succeeds',async()=>{
  const f=fixture();f.runtime.browserWorkspace=async params=>{if(params.action==='pause')throw new Error('browser unavailable');return {};};await f.runtime.execute(message('failed-browser-pause'));
  const request={id:'handoff-failed-pause',method:'item/tool/call',params:{threadId:'thread-1',callId:'failed-pause',tool:'workspace_browser',arguments:{action:'handoff'}}};await f.runtime.serverRequest(request);
  f.server.emit('input-expired',{threadId:'thread-1',requestId:request.id});await settle();
  await f.runtime.serverRequest({id:'unsafe-after-failure',method:'item/tool/call',params:{threadId:'thread-1',callId:'doc',tool:'workspace_documents',arguments:{action:'search',query:'기준'}}});assert.match(f.responses.at(-1).error,/사용자 인계/);assert.equal(f.events.some(event=>event.type==='workspace.error'&&/차단을 확인하지 못/.test(event.message)),true);
  f.runtime.browserWorkspace=async()=>({userControl:true});await f.runtime.serverRequest({...request,id:'new-handoff'});const pending=f.runtime.pendingApprovals()[0];await f.runtime.resolveApproval(pending.id,{action:'cancel'});
  await f.runtime.serverRequest({id:'after-safe-cancel',method:'item/tool/call',params:{threadId:'thread-1',callId:'doc-after',tool:'workspace_documents',arguments:{action:'search',query:'기준'}}});assert.equal(f.responses.at(-1).result.success,true);await f.runtime.close();
});

test('vault authority rechecks all current request roots and invalidates its guard when inputs change',async()=>{
  const f=fixture();await f.runtime.execute(message('vault-root'));const context=[...f.runtime.contexts.values()][0];context.messages.add('peer-source');context.requestSources.set('peer-source','other-root');
  const roots=[],request=f.runtime.backend.request.bind(f.runtime.backend);f.runtime.backend.request=async(method,params)=>{if(method==='workspace.runtime.team.check'){roots.push(params.rootId);return {allowed:true};}return request(method,params);};
  const active=await f.runtime.verifyVaultRequests('workspace:chat:research','research');assert.deepEqual(new Set(roots),new Set(['vault-root','other-root']));assert.equal(active(),true);
  const scope=f.runtime.vaultAuditScope('workspace:chat:research','research');assert.deepEqual(Object.keys(scope).sort(),['agentId','conversationId','sources']);assert.deepEqual(scope.sources,[{sourceMessageId:'vault-root',rootId:'vault-root'},{sourceMessageId:'peer-source',rootId:'other-root'}]);
  context.requestSources.set('peer-source','changed-root');assert.equal(active(),false);assert.equal(scope.sources[1].rootId,'other-root');await f.runtime.close();
});

test('vault role policy is sent only to the host authority route with the actual request scope',async()=>{
  const f=fixture(),request=f.runtime.backend.request.bind(f.runtime.backend),checks=[];await f.runtime.execute(message('team-vault-policy'));f.runtime.backend.request=async(method,params)=>{if(method==='workspace.runtime.team.check')return {allowed:true};if(method==='workspace.runtime.team.vault.authorize'){checks.push(params);return {allowed:true};}return request(method,params);};
  const allowedTeams=[{teamId:'a'.repeat(32),roles:['member']}],attempt=await f.runtime.prepareVaultUse('workspace:chat:research','research',allowedTeams);assert.equal(attempt.current(),true);assert.deepEqual(checks,[{conversationId:'chat',agentId:'research',sources:[{sourceMessageId:'team-vault-policy',rootId:'team-vault-policy'}],allowedTeams}]);await f.runtime.close();
});

test('a vault use stays bound to its initial request set and initial manual-operation state',async()=>{
  const f=fixture(),request=f.runtime.backend.request.bind(f.runtime.backend);f.runtime.backend.request=async(method,params)=>method==='workspace.runtime.team.check'?{allowed:true}:request(method,params);
  const manual=await f.runtime.prepareVaultUse('workspace:chat:research','research');assert.equal(manual.scope,null);assert.equal(manual.current(),true);
  await f.runtime.execute(message('vault-initial'));assert.equal(manual.current(),false);
  const attempt=await f.runtime.prepareVaultUse('workspace:chat:research','research'),context=[...f.runtime.contexts.values()][0];assert.equal(attempt.current(),true);
  context.messages.add('additional-input');context.requestSources.set('additional-input','additional-root');assert.equal(attempt.current(),false);assert.deepEqual(attempt.scope.sources,[{sourceMessageId:'vault-initial',rootId:'vault-initial'}]);
  await f.runtime.close();
});

test('vault authority rejects revoked permissions and request changes during asynchronous checks',async()=>{
  const f=fixture();await f.runtime.execute(message('vault-boundary'));const context=[...f.runtime.contexts.values()][0],request=f.runtime.backend.request.bind(f.runtime.backend);let release;
  f.runtime.backend.request=async(method,params)=>method==='workspace.runtime.team.check'?new Promise(resolve=>{release=resolve;}):request(method,params);
  const checking=f.runtime.verifyVaultRequests('workspace:chat:research','research'),rejected=assert.rejects(checking,/작업이 변경/);context.requestSources.set('vault-boundary','new-root');release({allowed:true});await rejected;
  f.runtime.backend.request=async(method,params)=>method==='workspace.runtime.team.check'?{allowed:false}:request(method,params);await assert.rejects(f.runtime.verifyVaultRequests('workspace:chat:research','research'),/권한을 확인하지 못/);
  f.runtime.backend.request=async(method,params)=>{if(method==='workspace.runtime.team.check')throw new Error('팀 권한 회수');return request(method,params);};await assert.rejects(f.runtime.verifyVaultRequests('workspace:chat:research','research'),/팀 권한 회수/);await f.runtime.close();
});

test('routine draft tools expose bounded calendar exclusions in both schedule modes',async()=>{
  const f=fixture();await f.runtime.execute(message('calendar-tools'));
  const tool=f.calls.find(call=>call.method==='thread/start').params.dynamicTools.find(tool=>tool.name==='draft_routine');
  for(const mode of ['weekly','monthly']){
    const exclusions=tool.inputSchema.properties[mode].anyOf[1].properties.excludeDates;
    assert.equal(exclusions.maxItems,366);assert.equal(exclusions.uniqueItems,true);assert.equal(new RegExp(exclusions.items.pattern).test('2026-12-31'),true);
  }
  await f.runtime.close();
});

test('agent deletion waits for related execution interruption and final cleanup',async()=>{
  const f=fixture();await f.runtime.execute(message('delete-boundary'));
  assert.throws(()=>f.runtime.assertAgentIdle('research'),/끝난 뒤/);
  assert.throws(()=>f.runtime.assertAgentIdle('review'),/끝난 뒤/);
  assert.doesNotThrow(()=>f.runtime.assertAgentIdle('unrelated'));
  await f.runtime.stop('chat');assert.throws(()=>f.runtime.assertAgentIdle('research'),/끝난 뒤/);
  f.server.emit('notification',{method:'turn/completed',params:{threadId:'thread-1',turn:{id:'turn-1',status:'interrupted'}}});await settle();await settle();
  assert.doesNotThrow(()=>f.runtime.assertAgentIdle('research'));await f.runtime.close();
});

test('document tools bind conversation and author to the active execution',async()=>{
  const f=fixture();await f.runtime.execute(message('documents'));
  const tools=f.calls.find(call=>call.method==='thread/start').params.dynamicTools;
  assert.ok(tools.some(tool=>tool.name==='workspace_documents'));
  const argumentsValue={action:'search',query:'결정'};
  await f.runtime.serverRequest({id:'docs',method:'item/tool/call',params:{threadId:'thread-1',callId:'doc-call',tool:'workspace_documents',arguments:argumentsValue}});
  const call=f.writes.find(call=>call.method==='workspace.runtime.document');
  assert.deepEqual(call.params,{conversationId:'chat',agentId:'research',rootId:'documents',operationId:'doc-call',arguments:argumentsValue});
  assert.equal(f.responses.at(-1).result.success,true);
  await f.runtime.close();
});

test('app question tools return structured answers while tool history never echoes private values',async()=>{
  const f=fixture();await f.runtime.execute(message('ask'));
  await f.runtime.serverRequest({id:'ask-call',method:'item/tool/call',params:{threadId:'thread-1',callId:'ask',tool:'ask_user',arguments:{questions:[{id:'q',question:'비공개 질문',isSecret:true}]}}});
  const pending=f.runtime.pendingApprovals()[0];assert.equal(pending.method,'item/tool/requestUserInput');
  assert.equal(f.runtime.executions()[0].status,'waiting');
  f.runtime.resolveApproval(pending.id,{answers:{q:{answers:['temporary-test-secret']}}});
  assert.equal(f.runtime.executions()[0].status,'running');
  assert.equal(f.responses.at(-1).result.success,true);
  f.server.emit('notification',{method:'item/completed',params:{threadId:'thread-1',item:{id:'ask-item',type:'dynamicToolCall',tool:'ask_user',status:'completed',success:true,contentItems:[{type:'inputText',text:'temporary-test-secret'}]}}});
  await settle();
  assert.equal(f.writes.filter(call=>call.method==='workspace.runtime.message').some(call=>call.params.body.includes('temporary-test-secret')),false);
  await f.runtime.close();
});

test('question answers validate exact IDs and choices, mask secrets and cannot be submitted twice',async()=>{
  const f=fixture();await f.runtime.execute(message('questions'));
  const params={threadId:'thread-1',turnId:'turn-1',questions:[{id:'choice',question:'선택하세요',options:[{label:'선택 A',description:'첫 방식'}]},{id:'secret',question:'비공개 내용',isSecret:true}]};
  await f.runtime.serverRequest({id:'question-request',method:'item/tool/requestUserInput',params});
  const id=f.runtime.pendingApprovals()[0].id;
  for(const answers of [{},{choice:{answers:['임의 선택']},secret:{answers:['temporary-test-secret']}},{choice:{answers:['선택 A']},secret:{answers:['value']},extra:{answers:['x']}}])assert.throws(()=>f.runtime.resolveApproval(id,{answers}));
  f.runtime.resolveApproval(id,{answers:{choice:{answers:['선택 A']},secret:{answers:['temporary-test-secret']}}});
  assert.throws(()=>f.runtime.resolveApproval(id,{answers:{}}),/처리/);await settle();
  const record=f.writes.find(call=>call.method==='workspace.runtime.message'&&call.params.details?.type==='questionAnswered').params;
  assert.match(record.body,/선택 A/);assert.match(record.body,/비공개 답변/);assert.equal(record.body.includes('temporary-test-secret'),false);
  assert.equal(f.responses.filter(response=>response.id==='question-request').length,1);await f.runtime.close();
});

test('provider resolution removes pending questions and malformed or stale questions are rejected',async()=>{
  const f=fixture();await f.runtime.execute(message('questions'));
  await f.runtime.serverRequest({id:'bad',method:'item/tool/requestUserInput',params:{threadId:'thread-1',questions:[]}});
  assert.equal(f.runtime.pendingApprovals().length,0);assert.ok(f.responses.at(-1).error);
  await f.runtime.serverRequest({id:'question-request',method:'item/tool/requestUserInput',params:{threadId:'thread-1',turnId:'turn-1',questions:[{id:'free',question:'입력하세요',isOther:true}]}});
  const pending=f.runtime.pendingApprovals()[0];f.server.emit('notification',{method:'serverRequest/resolved',params:{threadId:'thread-1',requestId:'question-request'}});
  assert.equal(f.runtime.pendingApprovals().length,0);assert.throws(()=>f.runtime.resolveApproval(pending.id,{answers:{}}),/만료/);
  await f.runtime.serverRequest({id:'stale',method:'item/tool/requestUserInput',params:{threadId:'thread-1',turnId:'turn-old',questions:[{id:'q',question:'늦은 질문'}]}});
  assert.equal(f.runtime.pendingApprovals().length,0);await f.runtime.close();
});

test('multiple choice questions enforce selection bounds and preserve every answer',async()=>{
  const f=fixture();await f.runtime.execute(message('multi'));
  const question={id:'items',question:'출력 항목',multiple:true,minSelections:2,maxSelections:2,isOther:true,options:['요약','근거','다음 단계'].map(label=>({label,description:label}))};
  await f.runtime.serverRequest({id:'multi-call',method:'item/tool/call',params:{threadId:'thread-1',tool:'ask_user',arguments:{questions:[question]}}});
  const id=f.runtime.pendingApprovals()[0].id;
  for(const values of [[],['요약'],['요약','근거','다음 단계'],['요약','요약'],['임의 A','임의 B'],['요약',' ']])assert.throws(()=>f.runtime.resolveApproval(id,{answers:{items:{answers:values}}}));
  f.runtime.resolveApproval(id,{answers:{items:{answers:['근거','위험 요인']}}});await settle();
  const result=JSON.parse(f.responses.at(-1).result.contentItems[0].text);
  assert.deepEqual(result.answers.items.answers,['근거','위험 요인']);
  const record=f.writes.find(call=>call.method==='workspace.runtime.message'&&call.params.details?.type==='questionAnswered');
  assert.match(record.params.body,/근거, 위험 요인/);await f.runtime.close();
});

test('native questions reject multiple choice extensions and invalid app bounds are rejected',async()=>{
  const f=fixture();await f.runtime.execute(message('invalid-multi'));
  const base={id:'items',question:'선택',multiple:true,options:[{label:'A',description:'A'},{label:'B',description:'B'}]};
  await f.runtime.serverRequest({id:'native-multi',method:'item/tool/requestUserInput',params:{threadId:'thread-1',questions:[base]}});
  assert.equal(f.runtime.pendingApprovals().length,0);assert.ok(f.responses.at(-1).error);
  for(const question of [{...base,minSelections:3,maxSelections:2},{...base,maxSelections:3},{...base,options:[]},{...base,options:[base.options[0],base.options[0]]}]){
    await f.runtime.serverRequest({id:'invalid',method:'item/tool/call',params:{threadId:'thread-1',tool:'ask_user',arguments:{questions:[question]}}});
    assert.equal(f.runtime.pendingApprovals().length,0);assert.ok(f.responses.at(-1).error);
  }
  await f.runtime.close();
});

test('permission opt-in changes only its thread config and migrates both enable and disable tool catalogs',async()=>{
  const f=fixture(),request=f.server.request.bind(f.server);let checks=0;
  f.server.request=async(method,params)=>{if(method==='experimentalFeature/list'){checks++;return {data:[{name:'request_permissions_tool',stage:'underDevelopment',enabled:false}]};}return request(method,params);};
  await f.runtime.execute(message('default'));assert.deepEqual(f.calls.find(call=>call.method==='thread/start').params.config,{'features.request_permissions_tool':false});assert.equal(checks,0);
  await f.runtime.finish(f.runtime.contexts.get('chat:research'),'completed');f.agents.research.requestPermissions=true;
  await f.runtime.execute(message('enabled'));assert.equal(checks,1);assert.deepEqual(f.calls.filter(call=>call.method==='thread/start').at(-1).params.config,{'features.request_permissions_tool':true});assert.equal(f.calls.filter(call=>call.method==='thread/start').length,2);
  await f.runtime.finish(f.runtime.contexts.get('chat:research'),'completed');f.agents.research.requestPermissions=false;
  await f.runtime.execute(message('disabled'));assert.deepEqual(f.calls.filter(call=>call.method==='thread/start').at(-1).params.config,{'features.request_permissions_tool':false});assert.equal(f.calls.filter(call=>call.method==='thread/start').length,3);await f.runtime.close();
});

test('unsupported permission opt-in fails before inference rather than silently ignoring the setting',async()=>{
  const f=fixture(),request=f.server.request.bind(f.server);f.agents.research.requestPermissions=true;
  f.server.request=async(method,params)=>method==='experimentalFeature/list'?{data:[]}:request(method,params);
  await f.runtime.execute(message('unsupported-feature'));assert.equal(f.calls.some(call=>call.method==='thread/start'),false);assert.ok(f.writes.some(call=>call.method==='workspace.runtime.delivery'&&call.params.status==='failed'&&/지원하지 않습니다/.test(call.params.error)));await f.runtime.close();
});

test('legacy profiles without confirmed providers never start inference',async()=>{
  const f=fixture();f.agents.research.legacy={providerUnconfirmed:true};
  await f.runtime.execute(message('unconfirmed'));
  assert.equal(f.calls.some(call=>call.method==='thread/start'),false);
  assert.ok(f.writes.some(call=>call.method==='workspace.runtime.delivery'&&call.params.status==='failed'&&/제공자/.test(call.params.error)));await f.runtime.close();
});

test('restored legacy conversations import their saved context without reusing native CLI threads',async()=>{
  const f=fixture();f.conversation.legacy={runId:'old'};f.conversation.messages=[{id:'historic',senderId:'research',kind:'message',body:'이전 결과의 검증 문구'}];
  await f.runtime.execute(message('continue'));
  assert.match(f.calls.find(call=>call.method==='turn/start').params.input[0].text,/이전 결과의 검증 문구/);
  assert.equal(f.calls.some(call=>call.method==='thread/resume'),false);await f.runtime.close();
});

test('MCP inventories paginate and expose only display metadata without schemas or resource contents',async()=>{
  const f=fixture(),request=f.server.request.bind(f.server);
  f.server.request=async(method,params)=>method==='mcpServerStatus/list'?(params.cursor?{data:[{name:'local',authStatus:'unsupported',tools:{read:{}},resources:[{text:'private'}]}]}:{data:[{name:'remote',authStatus:'notLoggedIn',httpOrigin:'https://user:password@example.test/path?token=private',tools:{search:{inputSchema:{private:'secret'}}},toolsError:'private detail'}],nextCursor:'next'}):request(method,params);
  const items=await f.runtime.mcpServers();assert.equal(items.length,2);assert.equal(items[0].origin,'https://example.test');assert.deepEqual(items[0].tools,['search']);assert.equal(items[0].discoveryFailed,true);assert.equal(JSON.stringify(items).includes('private'),false);assert.equal(JSON.stringify(items).includes('password'),false);assert.equal('resources' in items[1],false);
  await f.runtime.close();
});

test('MCP thread inventory binds to a loaded participant and never accepts raw thread IDs',async()=>{
  const f=fixture(),request=f.server.request.bind(f.server);let native=0;
  f.server.request=async(method,params)=>{if(method==='mcpServerStatus/list'){native++;assert.equal(params.threadId,'thread-1');return {data:[{name:'current',authStatus:'unsupported',runtimeStatus:'connected',tools:{read:{}}}]};}return request(method,params);};
  for(const scope of [{threadId:'foreign'},{conversationId:'chat',agentId:'outsider'},{conversationId:'chat',agentId:'research'}])await assert.rejects(f.runtime.mcpServers(scope));assert.equal(native,0);
  await f.runtime.execute(message('scope'));const result=await f.runtime.mcpServers({conversationId:'chat',agentId:'research'});assert.equal(result[0].runtimeStatus,'connected');assert.equal(native,1);
  f.runtime.contexts.get('chat:research').loaded=false;await assert.rejects(f.runtime.mcpServers({conversationId:'chat',agentId:'research'}),/아직/);assert.equal(native,1);await f.runtime.close();
});

test('MCP thread inventory rejects a changed thread midway through discovery',async()=>{
  const f=fixture(),request=f.server.request.bind(f.server);await f.runtime.execute(message('scope'));
  f.server.request=async(method,params)=>{if(method==='mcpServerStatus/list'){f.runtime.contexts.get('chat:research').threadId='replacement';return {data:[]};}return request(method,params);};
  await assert.rejects(f.runtime.mcpServers({conversationId:'chat',agentId:'research'}),/바뀌었습니다/);await f.runtime.close();
});

test('MCP inventory repeated cursors fail instead of returning a partial successful list',async()=>{
  const f=fixture();f.server.request=async()=>({data:[],nextCursor:'same'});await assert.rejects(f.runtime.mcpServers(),/끝까지/);await f.runtime.close();
});

test('MCP OAuth restricts configured servers, validates URLs and matches completion IDs',async()=>{
  const f=fixture(),request=f.server.request.bind(f.server);let logins=0;
  f.server.request=async(method,params)=>{if(method==='mcpServerStatus/list')return {data:[{name:'remote',authStatus:'notLoggedIn',tools:{}},{name:'local',authStatus:'unsupported',tools:{}}]};if(method==='mcpServer/oauth/login'){logins++;return {authorizationUrl:'https://auth.example.test/authorize?state=opaque',loginId:'login-1'};}return request(method,params);};
  await assert.rejects(f.runtime.mcpLogin('foreign'),/설정/);await assert.rejects(f.runtime.mcpLogin('local'),/지원/);assert.equal(logins,0);
  await f.runtime.mcpLogin('remote');await assert.rejects(f.runtime.mcpLogin('remote'),/이미/);assert.equal(logins,1);
  f.server.emit('notification',{method:'mcpServer/oauthLogin/completed',params:{name:'remote',loginId:'old',success:true}});assert.equal(f.runtime.mcpLogins.has('remote'),true);
  f.server.emit('notification',{method:'mcpServer/oauthLogin/completed',params:{name:'remote',loginId:'login-1',success:false,error:'private token'}});assert.equal(f.runtime.mcpLogins.size,0);assert.equal(JSON.stringify(f.events).includes('private token'),false);assert.equal(f.events.at(-1).success,false);
  f.server.request=async(method,params)=>method==='mcpServer/oauth/login'?{authorizationUrl:'javascript:alert(1)'}:method==='mcpServerStatus/list'?{data:[{name:'remote',authStatus:'notLoggedIn',tools:{}}]}:request(method,params);
  await assert.rejects(f.runtime.mcpLogin('remote'),/HTTPS/);assert.equal(f.runtime.mcpLogins.size,0);await f.runtime.close();
});

test('project MCP OAuth uses the validated participant thread and ignores another thread completion',async()=>{
  const f=fixture(),request=f.server.request.bind(f.server);await f.runtime.execute(message('project-oauth'));
  f.server.request=async(method,params)=>{
    if(method==='mcpServerStatus/list'){assert.equal(params.threadId,'thread-1');return {data:[{name:'project-only',authStatus:'notLoggedIn',tools:{}}]};}
    if(method==='mcpServer/oauth/login'){assert.equal(params.threadId,'thread-1');return {loginId:'project-login',authorizationUrl:'https://auth.example.test/start'};}
    return request(method,params);
  };
  await f.runtime.mcpLogin('project-only',{conversationId:'chat',agentId:'research'});
  f.server.emit('notification',{method:'mcpServer/oauthLogin/completed',params:{name:'project-only',threadId:'other-thread',loginId:'project-login',success:true}});assert.equal(f.runtime.mcpLogins.size,1);
  f.server.emit('notification',{method:'mcpServer/oauthLogin/completed',params:{name:'project-only',threadId:'thread-1',loginId:'project-login',success:true}});assert.equal(f.runtime.mcpLogins.size,0);await f.runtime.close();
});

test('MCP OAuth early completion is matched after acknowledgement and disconnect clears pending state',async()=>{
  const f=fixture(),request=f.server.request.bind(f.server);
  f.server.request=async(method,params)=>{if(method==='mcpServerStatus/list')return {data:[{name:'remote',authStatus:'notLoggedIn',tools:{}}]};if(method==='mcpServer/oauth/login'){f.server.emit('notification',{method:'mcpServer/oauthLogin/completed',params:{name:'remote',loginId:'login-early',success:true}});return {authorizationUrl:'https://auth.example.test/start',loginId:'login-early'};}return request(method,params);};
  await f.runtime.mcpLogin('remote');assert.equal(f.runtime.mcpLogins.size,0);assert.equal(f.events.at(-1).success,true);
  f.runtime.mcpLogins.set('remote',{loginId:'pending',expiresAt:Date.now()+30000});f.server.emit('disconnected');assert.equal(f.runtime.mcpLogins.size,0);assert.equal(f.runtime.mcpStates.size,0);await f.runtime.close();
});

test('MCP reload uses null params, coalesces requests and does not claim connection success',async()=>{
  const f=fixture(),request=f.server.request.bind(f.server);let release,count=0;
  const gate=new Promise(resolve=>{release=resolve;});
  f.server.request=async(method,params)=>{if(method==='config/mcpServer/reload'){assert.equal(params,null);count++;await gate;return {};}return request(method,params);};
  f.runtime.mcpStates.set('old',{status:'failed'});const first=f.runtime.mcpReload(),second=f.runtime.mcpReload();await settle();assert.equal(count,1);release();
  assert.deepEqual(await first,{requested:true});assert.deepEqual(await second,{requested:true});assert.equal(f.runtime.mcpStates.size,0);assert.equal(f.events.filter(event=>event.type==='workspace.mcp.reloaded').length,1);assert.equal(f.events.some(event=>event.type==='workspace.mcp.reloaded'&&event.connected),false);await f.runtime.close();
});

test('MCP reload blocks pending OAuth, permits retry after failure and rejects retired acknowledgements',async()=>{
  const f=fixture();await f.runtime.server();f.runtime.mcpLogins.set('remote',{expiresAt:Date.now()+100000});await assert.rejects(f.runtime.mcpReload(),/인증/);f.runtime.mcpLogins.clear();
  f.server.request=async()=>{throw new Error('reload failed');};await assert.rejects(f.runtime.mcpReload(),/reload failed/);assert.equal(f.runtime.mcpReloading,null);
  f.server.request=async()=>({});assert.deepEqual(await f.runtime.mcpReload(),{requested:true});
  let release;f.server.request=()=>new Promise(resolve=>{release=resolve;});const old=f.runtime.mcpReload();await settle();f.server.emit('disconnected');release({});await assert.rejects(old,/연결이 변경/);await f.runtime.close();
});

test('model catalogs paginate and selected effort reaches turn settings without silent fallback',async()=>{
  const f=fixture(),request=f.server.request.bind(f.server);f.agents.research.model='chosen';f.agents.research.effort='high';
  f.server.request=async(method,params)=>{const result=await request(method,params);if(method==='model/list')return params.cursor?{data:[{model:'chosen',displayName:'선택 모델',supportedReasoningEfforts:[{reasoningEffort:'high',description:'깊게'}]}],nextCursor:null}:{data:[{model:'hidden',hidden:true}],nextCursor:'next'};return result;};
  assert.deepEqual((await f.runtime.models()).map(item=>item.id),['chosen']);
  await f.runtime.execute(message('selected'));const turn=f.calls.find(call=>call.method==='turn/start').params;
  assert.equal(turn.effort,'high');assert.equal(turn.collaborationMode.settings.reasoning_effort,'high');
  await f.runtime.finish(f.runtime.contexts.get('chat:research'),'completed');
  f.agents.research.effort='unsupported';await f.runtime.execute(message('unsupported'));
  assert.equal(f.calls.filter(call=>call.method==='turn/start').length,1);
  assert.ok(f.writes.some(call=>call.method==='workspace.runtime.delivery'&&call.params.id==='unsupported'&&call.params.status==='failed'));
  f.agents.research.effort='';await f.runtime.execute(message('default'));
  assert.equal(f.calls.filter(call=>call.method==='turn/start').at(-1).params.effort,null);await f.runtime.close();
});

test('model catalogs reject repeated cursors instead of silently truncating choices',async()=>{
  const f=fixture(),request=f.server.request.bind(f.server);
  f.server.request=async(method,params)=>method==='model/list'?{data:[],nextCursor:'same'}:request(method,params);
  await assert.rejects(f.runtime.models(),/끝까지/);await f.runtime.close();
});

test('an unowned file change interrupts its agent and persists failed delivery',async()=>{
  const f=fixture(),request=f.runtime.backend.request.bind(f.runtime.backend);
  f.runtime.backend.request=async(method,params)=>{if(method==='workspace.runtime.files.check')throw new Error('미배정 파일 변경');return request(method,params);};
  await f.runtime.execute(message('violation',['review']));
  f.server.emit('notification',{method:'item/completed',params:{threadId:'thread-1',item:{id:'file',type:'fileChange',status:'completed',changes:[{path:'unowned.py',kind:'update'}]}}});
  await settle();assert.equal(f.calls.filter(call=>call.method==='turn/interrupt').length,1);
  f.server.emit('notification',{method:'turn/completed',params:{threadId:'thread-1',turn:{id:'turn-1',status:'completed'}}});
  await f.runtime.contexts.get('chat:review').finishing;
  assert.ok(f.writes.some(call=>call.method==='workspace.runtime.delivery'&&call.params.status==='failed'&&/미배정/.test(call.params.error)));
  assert.ok(f.writes.some(call=>call.method==='workspace.runtime.message'&&call.params.details?.type==='ownershipViolation'));
  assert.equal(f.writes.some(call=>call.method==='workspace.runtime.handoff'),false);await f.runtime.close();
});

test('completion waits for pending file validation and the next turn waits for cleanup',async()=>{
  const f=fixture(),request=f.runtime.backend.request.bind(f.runtime.backend);let rejectCheck;
  const gate=new Promise((resolve,reject)=>{rejectCheck=reject;});
  f.runtime.backend.request=async(method,params)=>method==='workspace.runtime.files.check'?gate:request(method,params);
  await f.runtime.execute(message('first'));
  f.server.emit('notification',{method:'item/completed',params:{threadId:'thread-1',item:{id:'file',type:'fileChange',status:'completed',changes:[{path:'unowned.py',kind:'update'}]}}});
  f.server.emit('notification',{method:'turn/completed',params:{threadId:'thread-1',turn:{id:'turn-1',status:'completed'}}});
  const next=f.runtime.execute(message('next'));await settle();
  assert.equal(f.calls.filter(call=>call.method==='turn/start').length,1);
  rejectCheck(new Error('미배정 파일 변경'));await next;
  assert.equal(f.calls.filter(call=>call.method==='turn/start').length,2);
  assert.equal(f.runtime.contexts.get('chat:research').fileViolation,null);
  assert.equal(f.writes.some(call=>call.method==='workspace.runtime.delivery'&&call.params.id==='first'&&call.params.status==='completed'),false);
  f.server.emit('notification',{method:'turn/completed',params:{threadId:'thread-1',turn:{id:'turn-1',status:'completed'}}});
  assert.equal(f.runtime.contexts.get('chat:research').turnId,'turn-2');await f.runtime.close();
});

test('late file events from a completed turn cannot invalidate the next turn',async()=>{
  const f=fixture();await f.runtime.execute(message('first'));await f.runtime.finish(f.runtime.contexts.get('chat:research'),'completed');
  await f.runtime.execute(message('next'));
  f.server.emit('notification',{method:'item/completed',params:{threadId:'thread-1',turnId:'turn-1',item:{id:'late-file',type:'fileChange',status:'completed',changes:[{path:'old.py',kind:'update'}]}}});
  await settle();assert.equal(f.writes.some(call=>call.method==='workspace.runtime.files.check'),false);
  assert.equal(f.runtime.contexts.get('chat:research').turnId,'turn-2');await f.runtime.close();
});

test('file ownership tools bind caller identity and release only finished message scopes',async()=>{
  const f=fixture();await f.runtime.execute(message('own'));
  await f.runtime.serverRequest({id:'claim',method:'item/tool/call',params:{threadId:'thread-1',callId:'claim',tool:'project_files',arguments:{action:'claim',files:['a.py'],agentId:'review',messageId:'foreign',expectedProjectRoot:'/outside'}}});
  assert.deepEqual(f.writes.find(call=>call.method==='workspace.runtime.files.claim').params,{conversationId:'chat',agentId:'research',expectedProjectRoot:'C:/work',messageId:'own',files:['a.py']});
  await f.runtime.finish(f.runtime.contexts.get('chat:research'),'completed');
  assert.deepEqual(f.writes.find(call=>call.method==='workspace.runtime.files.release').params,{conversationId:'chat',agentId:'research',messageIds:['own']});
  await f.runtime.close();
});

test('dynamic tool completion preserves text output and failed tool status',async()=>{
  const f=fixture();await f.runtime.execute(message('tool-result'));
  f.server.emit('notification',{method:'item/completed',params:{threadId:'thread-1',item:{id:'claim-failed',type:'dynamicToolCall',tool:'project_files',status:'completed',success:false,contentItems:[{type:'inputText',text:'{"error":"다른 실행이 소유한 파일"}'},{type:'inputImage',imageUrl:'ignored'}]}}});
  await settle();
  const result=f.writes.find(call=>call.method==='workspace.runtime.message'&&call.params.id.endsWith(':claim-failed')).params;
  assert.equal(result.status,'failed');assert.match(result.body,/다른 실행이 소유한 파일/);
  await f.runtime.close();
});

test('MCP tool records retain text and structured output or errors without private metadata',async()=>{
  const f=fixture();await f.runtime.execute(message('mcp-output'));
  const emit=item=>f.server.emit('notification',{method:'item/completed',params:{threadId:'thread-1',item:{type:'mcpToolCall',server:'docs',tool:'read',status:'completed',...item}}});
  emit({id:'text',result:{content:[null,{type:'text',text:'본문 결과'},{type:'image',data:'private-image-bytes'}],_meta:{private:'metadata'}}});
  emit({id:'structured',result:{content:[],structuredContent:{answer:'구조화 결과'},_meta:{private:'metadata'}}});
  emit({id:'error',error:{message:'도구 요청 실패'}});await settle();
  const record=id=>f.writes.find(call=>call.method==='workspace.runtime.message'&&call.params.id.endsWith(':'+id)).params;
  assert.equal(record('text').body,'본문 결과');assert.match(record('structured').body,/구조화 결과/);assert.equal(record('error').body,'도구 요청 실패');assert.equal(record('error').status,'failed');assert.equal(JSON.stringify([record('text'),record('structured')]).includes('private'),false);await f.runtime.close();
});

test('completion record failures still attempt file ownership release',async()=>{
  const f=fixture();await f.runtime.execute(message('release-on-failure'));
  const request=f.runtime.backend.request.bind(f.runtime.backend);
  f.runtime.backend.request=async(method,params)=>{if(method==='workspace.runtime.delivery')throw new Error('기록 실패');return request(method,params);};
  await f.runtime.finish(f.runtime.contexts.get('chat:research'),'completed');
  assert.ok(f.writes.some(call=>call.method==='workspace.runtime.files.release'&&call.params.messageIds.includes('release-on-failure')));
  await f.runtime.close();
});

test('delete proposals retain runtime identity and catalog details stay scoped to the agent',async()=>{
  const f=fixture(),request=f.runtime.backend.request.bind(f.runtime.backend);
  f.runtime.backend.request=async(method,params)=>{
    if(method==='workspace.skill.list')return [{id:'allowed',name:'허용',instructions:'원본',enabledAgentIds:['research']},{id:'private',name:'별도',instructions:'다른 원본',enabledAgentIds:['review']}];
    if(method==='workspace.routine.list')return [];
    return request(method,params);
  };
  await f.runtime.execute(message('root'));
  await f.runtime.serverRequest({id:'read',method:'item/tool/call',params:{threadId:'thread-1',callId:'read',tool:'workspace_catalog',arguments:{kind:'skill',id:'private'}}});
  assert.equal(f.responses.at(-1).result.success,false);
  await f.runtime.serverRequest({id:'delete',method:'item/tool/call',params:{threadId:'thread-1',callId:'delete-call',tool:'draft_delete',arguments:{kind:'skill',targetId:'allowed',conversationId:'foreign',agentId:'review'}}});
  const proposal=f.writes.find(call=>call.method==='workspace.runtime.proposal').params;
  assert.deepEqual(proposal,{conversationId:'chat',agentId:'research',rootId:'root',operationId:'delete-call',kind:'skill',payload:{action:'delete',targetId:'allowed'}});
  assert.equal(f.writes.some(call=>call.method==='workspace.skill.delete'),false);
  await f.runtime.close();
});

test('routine catalog retains weekly and monthly calendars without exposing other conversations or run history',async()=>{
  const f=fixture(),request=f.runtime.backend.request.bind(f.runtime.backend);
  const weekly={weekdays:[0,4],time:'09:30',timeZone:'Asia/Seoul'};
  const monthly={day:'last',time:'10:00',timeZone:'Asia/Seoul'};
  f.runtime.backend.request=async(method,params)=>{
    if(method==='workspace.skill.list')return [];
    if(method==='workspace.routine.list')return [{id:'weekly',conversationId:'chat',title:'주간',enabled:false,nextAt:2000,intervalSeconds:0,weekly,history:[{error:'private history'}]},{id:'once',conversationId:'chat',title:'일회',enabled:false,nextAt:3000,intervalSeconds:0},{id:'monthly',conversationId:'chat',title:'월간',enabled:false,nextAt:4000,intervalSeconds:0,monthly},{id:'foreign',conversationId:'other',title:'다른 대화',weekly}];
    return request(method,params);
  };
  await f.runtime.execute(message('catalog'));
  await f.runtime.serverRequest({id:'catalog',method:'item/tool/call',params:{threadId:'thread-1',tool:'workspace_catalog',arguments:{}}});
  const result=JSON.parse(f.responses.at(-1).result.contentItems[0].text);
  assert.deepEqual(result.routines.map(item=>item.id),['weekly','once','monthly']);assert.deepEqual(result.routines[0].weekly,weekly);assert.equal(result.routines[1].weekly,null);assert.equal('history' in result.routines[0],false);assert.deepEqual(result.routines[2].monthly,monthly);assert.equal(result.routines[0].monthly,null);
  const tool=f.calls.find(call=>call.method==='thread/start').params.dynamicTools.find(tool=>tool.name==='draft_routine');assert.deepEqual(tool.inputSchema.properties.monthly.anyOf[1].required,['day','time','timeZone']);
  await f.runtime.close();
});

test('connection loss during memory recall never submits an old thread to a replacement server',async()=>{
  const f=fixture(),request=f.runtime.backend.request.bind(f.runtime.backend);let release;
  const gate=new Promise(resolve=>{release=resolve;});
  f.runtime.backend.request=async(method,params)=>method==='workspace.memory.search'?gate:request(method,params);
  const pending=f.runtime.execute(message('reconnect'));await settle();
  const replacement=new f.server.constructor();f.runtime.createServer=()=>replacement;
  f.server.emit('disconnected');release([]);await pending;
  assert.equal(f.calls.some(call=>call.method==='turn/start'),false);
  assert.ok(f.writes.some(call=>call.method==='workspace.runtime.delivery'&&call.params.status==='failed'&&/실행 연결/.test(call.params.error)));
  await f.runtime.close();
});

test('lost execution connection expires approvals and explicit retry resumes the saved thread once',async()=>{
  const f=fixture();await f.runtime.execute(message('lost'));
  await f.runtime.serverRequest({id:'approval-before-loss',method:'item/commandExecution/requestApproval',params:{threadId:'thread-1',turnId:'turn-1'}});
  const approval=f.runtime.pendingApprovals()[0].id;
  const replacement=new f.server.constructor();f.runtime.createServer=()=>replacement;
  f.server.emit('failure',new Error('실행 응답 유실'));await settle();await settle();
  assert.equal(f.runtime.pendingApprovals().length,0);
  assert.throws(()=>f.runtime.resolveApproval(approval,{approved:true}),/만료/);
  assert.equal(f.calls.filter(call=>call.method==='turn/start').length,1);
  await f.runtime.execute(message('explicit-retry'));
  assert.equal(f.calls.filter(call=>call.method==='thread/start').length,1);
  assert.equal(f.calls.filter(call=>call.method==='thread/resume').length,1);
  const starts=f.calls.filter(call=>call.method==='turn/start');
  assert.deepEqual(starts.map(call=>call.params.clientUserMessageId),['lost','explicit-retry']);
  f.server.emit('notification',{method:'turn/completed',params:{threadId:'thread-1',turn:{id:'turn-1',status:'completed'}}});
  assert.equal(f.runtime.contexts.get('chat:research').turnId,'turn-2');
  await f.runtime.close();
});

test('replacement execution waits for retired provider cleanup before starting',async()=>{
  const f=fixture();await f.runtime.execute(message('retired'));
  let release;const cleanup=new Promise(resolve=>{release=resolve;});
  f.server.close=async()=>{f.server.ready=false;await cleanup;};
  const replacement=new f.server.constructor();f.runtime.createServer=()=>replacement;
  f.server.emit('failure',new Error('transport lost'));await settle();
  const retry=f.runtime.execute(message('cleanup-retry'));await settle();
  assert.equal(f.runtime.connection,f.server);
  assert.equal(f.calls.filter(call=>call.method==='turn/start').length,1);
  release();await retry;
  assert.equal(f.runtime.connection,replacement);
  assert.equal(f.calls.filter(call=>call.method==='turn/start').length,2);
  await f.runtime.close();
});

test('expired subscription never submits work and a later signed-in retry can start it',async()=>{
  const f=fixture(),request=f.server.request.bind(f.server);let signedIn=false;
  f.server.request=async(method,params)=>method==='account/read'&&!signedIn?{account:null}:request(method,params);
  await f.runtime.execute(message('expired-auth'));
  assert.equal(f.calls.some(call=>call.method==='turn/start'),false);
  assert.ok(f.writes.some(call=>call.method==='workspace.runtime.delivery'&&call.params.id==='expired-auth'&&call.params.status==='failed'&&/로그인/.test(call.params.error)));
  signedIn=true;await f.runtime.execute(message('after-login'));
  assert.deepEqual(f.calls.filter(call=>call.method==='turn/start').map(call=>call.params.clientUserMessageId),['after-login']);
  await f.runtime.close();
});

test('result delivery failures persist an error and release execution state',async()=>{
  const f=fixture(),request=f.runtime.backend.request.bind(f.runtime.backend);
  f.runtime.backend.request=async(method,params)=>{if(method==='workspace.runtime.handoff')throw new Error('대화가 보관됐습니다.');return request(method,params);};
  await f.runtime.execute(message('review',['review']));
  f.server.emit('notification',{method:'item/completed',params:{threadId:'thread-1',item:{id:'answer',type:'agentMessage',text:'검토 결과'}}});
  f.server.emit('notification',{method:'turn/completed',params:{threadId:'thread-1',turn:{id:'turn-1',status:'completed'}}});
  await settle();await settle();await settle();
  assert.equal(f.runtime.executions()[0].status,'failed');assert.equal(f.runtime.contexts.get('chat:review').items.size,0);
  assert.ok(f.writes.some(call=>call.method==='workspace.runtime.message'&&call.params.details?.type==='deliveryError'));
  await f.runtime.close();
});

test('retired connection events cannot invalidate or mutate a new provider session',async()=>{
  const f=fixture();await f.runtime.execute(message('old'));
  const previous=f.server,replacement=new f.server.constructor();f.runtime.createServer=()=>replacement;
  previous.emit('failure',new Error('malformed protocol'));await settle();
  assert.equal(f.runtime.contexts.get('chat:research').turnId,null);assert.equal(previous.ready,false);
  await f.runtime.execute(message('new'));const connecting=f.runtime.connecting,context=f.runtime.contexts.get('chat:research'),turn=context.turnId;
  previous.emit('notification',{method:'turn/started',params:{threadId:context.threadId,turn:{id:'zombie'}}});previous.emit('disconnected');
  assert.equal(context.turnId,turn);assert.equal(f.runtime.connecting,connecting);assert.equal(f.runtime.connection,replacement);
  await f.runtime.close();
});

test('cancelled work rejects approvals and new handoffs and never returns a specialist result',async()=>{
  const f=fixture();await f.runtime.execute(message('root',['review']));
  f.server.emit('notification',{method:'item/completed',params:{threadId:'thread-1',item:{id:'answer',type:'agentMessage',text:'결과'}}});
  await f.runtime.serverRequest({id:'approval',method:'item/commandExecution/requestApproval',params:{threadId:'thread-1'}});
  const pending=f.runtime.pendingApprovals()[0];await f.runtime.stop('chat');
  assert.equal(f.runtime.executions()[0].status,'stopping');assert.throws(()=>f.runtime.resolveApproval(pending.id,{approved:true}),/중단/);
  await f.runtime.serverRequest({id:'late-tool',method:'item/tool/call',params:{threadId:'thread-1',tool:'send_message',arguments:{targetId:'research',body:'늦은 인계'}}});
  assert.ok(f.responses.at(-1).error);
  f.server.emit('notification',{method:'turn/completed',params:{threadId:'thread-1',turn:{id:'turn-1',status:'completed'}}});await settle();await settle();
  assert.equal(f.writes.some(call=>call.method==='workspace.runtime.handoff'),false);assert.equal(f.runtime.executions()[0].status,'interrupted');
  await f.runtime.close();
});

test('failed interrupts expose a retry and cancelled persisted messages never start a provider',async()=>{
  const f=fixture();await f.runtime.execute(message('first'));const request=f.server.request.bind(f.server);let attempts=0;
  f.server.request=async(method,params)=>{if(method==='turn/interrupt'&&++attempts===1)throw new Error('일시 오류');return request(method,params);};
  await assert.rejects(f.runtime.stop('chat'),/일시 오류/);assert.equal(f.runtime.executions()[0].status,'stop_failed');
  await f.runtime.stop('chat');assert.equal(attempts,2);await f.runtime.close();
  const g=fixture();g.conversation.messages=[{...message('delayed'),status:'interrupted',cancelledAt:1}];
  await g.runtime.execute(message('delayed'));assert.equal(g.calls.length,0);await g.runtime.close();
});

test('stop before start acknowledgement interrupts the late turn and never restores running delivery',async()=>{
  const f=fixture(),request=f.server.request.bind(f.server);let release;
  const gate=new Promise(resolve=>{release=resolve;});
  f.server.request=async(method,params)=>{const result=await request(method,params);if(method==='turn/start')await gate;return result;};
  const pending=f.runtime.execute(message('late'));await settle();await f.runtime.stop('chat');release();await pending;
  assert.equal(f.calls.filter(call=>call.method==='turn/interrupt').length,1);
  assert.equal(f.writes.some(call=>call.method==='workspace.runtime.delivery'&&call.params.id==='late'&&call.params.status==='running'),false);
  await f.runtime.close();
});

test('project memory reaches only its bound agent and cancellation during recall prevents inference',async()=>{
  const f=fixture(),request=f.runtime.backend.request.bind(f.runtime.backend);
  f.runtime.backend.request=async(method,params)=>{if(method==='workspace.memory.search'){assert.equal(params.agentId,'research');assert.equal(params.expectedProjectRoot,'C:/work');return [{key:'decision',body:'프로젝트 기록입니다.'}];}return request(method,params);};
  await f.runtime.execute(message('with-memory'));
  assert.match(f.calls.find(call=>call.method==='turn/start').params.input[0].text,/프로젝트 기록입니다/);
  await f.runtime.close();
  const g=fixture(),original=g.runtime.backend.request.bind(g.runtime.backend);let release;
  const gate=new Promise(resolve=>{release=resolve;});
  g.runtime.backend.request=async(method,params)=>method==='workspace.memory.search'?gate:original(method,params);
  const executing=g.runtime.execute(message('stopped'));await settle();await g.runtime.stop('chat');release([]);await executing;
  assert.equal(g.calls.filter(call=>call.method==='turn/start').length,0);
  assert.ok(g.writes.some(call=>call.method==='workspace.runtime.delivery'&&call.params.status==='interrupted'));
  await g.runtime.close();
});

test('old tool sessions migrate once with stored context and immutable tool-call identity',async()=>{
  const f=fixture();f.conversation.threadIds.research='old-thread';
  f.conversation.messages=[{id:'previous',senderId:'user',body:'이전 요구사항'},message('new')];
  await f.runtime.execute(message('new'));
  const start=f.calls.find(call=>call.method==='thread/start');
  assert.ok(start.params.dynamicTools.some(tool=>tool.name==='draft_skill'));
  const input=f.calls.find(call=>call.method==='turn/start').params.input[0].text;assert.match(input,/이전 요구사항/);
  const session=f.writes.find(call=>call.method==='workspace.runtime.session');assert.equal(session.params.toolVersion,2);
  await f.runtime.serverRequest({id:99,method:'item/tool/call',params:{threadId:'thread-1',callId:'proposal-1',tool:'draft_skill',arguments:{name:'절차',instructions:'검증',agentId:'fake',conversationId:'other'}}});
  const proposal=f.writes.find(call=>call.method==='workspace.runtime.proposal');assert.equal(proposal.params.agentId,'research');assert.equal(proposal.params.conversationId,'chat');assert.equal(proposal.params.rootId,'new');
  assert.equal(f.responses.at(-1).result.success,true);await f.runtime.close();
});

test('selected skill snapshots reach the agent while later ordinary messages do not silently reuse them',async()=>{
  const f=fixture();await f.runtime.execute({...message('skill'),body:'',skills:[{id:'skill-1',name:'확인 절차',description:'연결 검증',instructions:'첫 문장을 확인하고 승인 경계를 지키세요.'}]});
  const input=f.calls.find(call=>call.method==='turn/start').params.input[0].text;
  assert.match(input,/선택한 스킬을 실행/);assert.match(input,/첫 문장을 확인/);assert.match(input,/현재 사용자의 금지/);
  await f.runtime.execute(message('ordinary'));
  assert.doesNotMatch(f.calls.find(call=>call.method==='turn/steer').params.input[0].text,/첫 문장을 확인/);
  await f.runtime.close();
});

test('edited agent settings are applied on resume while active turns reject stale steering',async()=>{
  const f=fixture();await f.runtime.execute(message('first'));
  f.agents.research.instructions='변경한 역할';f.agents.research.projectRoot='C:/changed';f.agents.research.model='selected-model';
  await f.runtime.execute(message('blocked'));
  assert.equal(f.calls.filter(call=>call.method==='turn/steer').length,0);
  assert.ok(f.writes.some(call=>call.method==='workspace.runtime.delivery'&&call.params.id==='blocked'&&call.params.status==='failed'&&call.params.error.includes('설정이 변경')));
  f.server.emit('notification',{method:'turn/completed',params:{threadId:'thread-1',turn:{id:'turn-1',status:'completed'}}});
  await settle();await f.runtime.execute(message('next'));
  const resume=f.calls.find(call=>call.method==='thread/resume');
  assert.equal(resume.params.threadId,'thread-1');assert.equal(resume.params.cwd,'C:/changed');assert.equal(resume.params.model,'selected-model');
  assert.match(resume.params.developerInstructions,/변경한 역할/);assert.equal(f.calls.filter(call=>call.method==='thread/start').length,1);
  const turn=f.calls.filter(call=>call.method==='turn/start').at(-1);
  assert.equal(turn.params.collaborationMode.settings.model,'selected-model');
  assert.match(turn.params.collaborationMode.settings.developer_instructions,/변경한 역할/);
  assert.match(turn.params.input[0].text,/변경한 역할/);
  assert.match(turn.params.input[0].text,/현재 사용자 메시지를 우선/);
  await f.runtime.close();
});

test('pending approval snapshots survive UI reconnection and cannot mutate live requests',async()=>{
  const f=fixture();await f.runtime.execute(message('first'));
  await f.runtime.serverRequest({id:42,method:'item/commandExecution/requestApproval',params:{threadId:'thread-1',turnId:'turn-1',command:'example'}});
  const pending=f.runtime.pendingApprovals();assert.equal(pending.length,1);assert.equal(pending[0].conversationId,'chat');
  pending[0].params.command='modified';assert.equal(f.runtime.pendingApprovals()[0].params.command,'example');
  f.runtime.resolveApproval(pending[0].id,{approved:false});assert.deepEqual(f.runtime.pendingApprovals(),[]);
  assert.deepEqual(f.responses.at(-1).result,{decision:'decline'});await f.runtime.close();
});

test('tool output is recorded separately and file registration finishes before shutdown',async()=>{
  const f=fixture();await f.runtime.execute(message('tools'));
  f.server.emit('notification',{method:'item/started',params:{threadId:'thread-1',item:{id:'command',type:'commandExecution',command:'echo result'}}});
  f.server.emit('notification',{method:'item/commandExecution/outputDelta',params:{threadId:'thread-1',itemId:'command',delta:'result'}});
  f.server.emit('notification',{method:'item/completed',params:{threadId:'thread-1',item:{id:'command',type:'commandExecution',command:'echo result',aggregatedOutput:'result',status:'completed'}}});
  let release;const ready=new Promise(resolve=>{release=resolve;});
  f.runtime.registerArtifact=async(agent,files)=>{assert.deepEqual(files,['result.txt']);await ready;return [{id:'file-1',path:'C:/work/result.txt',name:'result.txt',kind:'file'}];};
  f.server.emit('notification',{method:'item/completed',params:{threadId:'thread-1',item:{id:'edit',type:'fileChange',changes:[{path:'result.txt',kind:{type:'add'}},{path:'old.txt',kind:{type:'delete'}}],status:'completed'}}});
  let closed=false;const closing=f.runtime.close().then(()=>{closed=true;});
  await settle();assert.equal(closed,false);release();await closing;
  assert.ok(f.writes.some(call=>call.method==='workspace.runtime.message'&&call.params.kind==='tool'&&call.params.body==='result'&&call.params.details.description==='echo result'));
  assert.ok(f.writes.some(call=>call.method==='workspace.runtime.artifact'&&call.params.attachment.id==='file-1'));
});

test('persistent agent thread accepts an in-flight message through steer',async()=>{
  const f=fixture();await f.runtime.execute(message('one'));await f.runtime.execute(message('two'));
  assert.equal(f.calls.filter(call=>call.method==='thread/start').length,1);
  const steer=f.calls.find(call=>call.method==='turn/steer');
  assert.equal(steer.params.expectedTurnId,'turn-1');assert.equal(steer.params.clientUserMessageId,'two');
  f.server.emit('notification',{method:'item/agentMessage/delta',params:{threadId:'thread-1',itemId:'answer',delta:'조사 결과'}});
  f.server.emit('notification',{method:'item/completed',params:{threadId:'thread-1',item:{type:'agentMessage',id:'answer',text:'조사 결과입니다.'}}});
  f.server.emit('notification',{method:'turn/completed',params:{threadId:'thread-1',turn:{id:'turn-1',status:'completed'}}});
  await settle();await settle();
  const final=f.writes.filter(call=>call.method==='workspace.runtime.delivery'&&call.params.status==='completed');
  assert.deepEqual(final.map(call=>call.params.id).sort(),['one','two']);
  assert.ok(f.writes.some(call=>call.method==='workspace.runtime.message'&&call.params.body==='조사 결과입니다.'));
  await f.runtime.close();
});

test('group agents start separate threads and handoff identity cannot be overridden',async()=>{
  const f=fixture();await f.runtime.execute(message('group',['research','review']));
  assert.equal(f.calls.filter(call=>call.method==='thread/start').length,2);
  await f.runtime.serverRequest({id:12,method:'item/tool/call',params:{threadId:'thread-1',callId:'call-1',tool:'send_message',arguments:{targetId:'review',body:'이 근거 확인',senderId:'fake',conversationId:'other'}}});
  const handoff=f.writes.find(call=>call.method==='workspace.runtime.handoff');
  assert.equal(handoff.params.senderId,'research');assert.equal(handoff.params.conversationId,'chat');assert.equal(handoff.params.rootId,'group');
  assert.equal(f.responses.at(-1).result.success,true);await f.runtime.close();
});

test('approval previews use matching tool items, cap diffs and remain immutable on reconnect',async()=>{
  const f=fixture();await f.runtime.execute(message('preview'));
  const changes=[{path:'a.py',kind:{type:'update'},diff:'x'.repeat(100001)},{path:'b.py',kind:{type:'add'},diff:'new'}];
  f.server.emit('notification',{method:'item/started',params:{threadId:'thread-1',item:{id:'file-preview',type:'fileChange',changes}}});
  await f.runtime.serverRequest({id:'file-approval',method:'item/fileChange/requestApproval',params:{threadId:'thread-1',turnId:'turn-1',itemId:'file-preview',reason:'변경 검토'}});
  const pending=f.runtime.pendingApprovals()[0];assert.equal(pending.params.preview.changes[0].diff.length,100000);assert.equal(pending.params.preview.changes[0].truncated,true);assert.equal(pending.params.preview.changes[1].diff,'');
  pending.params.preview.changes[0].path='mutated';assert.equal(f.runtime.pendingApprovals()[0].params.preview.changes[0].path,'a.py');
  f.server.emit('notification',{method:'serverRequest/resolved',params:{threadId:'thread-1',requestId:'file-approval'}});
  assert.equal(f.runtime.pendingApprovals().length,0);assert.throws(()=>f.runtime.resolveApproval(pending.id,{approved:true}),/만료/);await f.runtime.close();
});

test('file approval checks current ownership before sending acceptance and failed checks grant nothing',async()=>{
  const f=fixture();await f.runtime.execute(message('owned-edit'));
  f.server.emit('notification',{method:'item/started',params:{threadId:'thread-1',item:{id:'patch',type:'fileChange',changes:[{path:'src/a.py',kind:'update',diff:'change'}]}}});
  await f.runtime.serverRequest({id:'owned-file',method:'item/fileChange/requestApproval',params:{threadId:'thread-1',turnId:'turn-1',itemId:'patch'}});
  const id=f.runtime.pendingApprovals()[0].id,request=f.runtime.backend.request.bind(f.runtime.backend);
  f.runtime.backend.request=async(method,params)=>{if(method==='workspace.runtime.files.check')throw new Error('다른 실행 소유 파일');return request(method,params);};
  await assert.rejects(f.runtime.resolveApproval(id,{approved:true}),/소유/);
  assert.equal(f.responses.length,0);assert.equal(f.runtime.pendingApprovals().length,1);
  f.runtime.backend.request=request;
  await f.runtime.resolveApproval(id,{approved:true});
  assert.deepEqual(f.writes.find(call=>call.method==='workspace.runtime.files.check').params,{conversationId:'chat',agentId:'research',expectedProjectRoot:'C:/work',messageIds:['owned-edit'],files:['src/a.py']});
  assert.deepEqual(f.responses.at(-1),{id:'owned-file',result:{decision:'accept'}});
  await f.runtime.close();
});

test('declined or failed patches never register proposed paths as written artifacts',async()=>{
  const f=fixture(),captured=[];f.runtime.registerArtifact=async(_agent,files)=>{captured.push(...files);return [];};
  await f.runtime.execute(message('no-write'));
  for(const status of ['declined','failed'])f.server.emit('notification',{method:'item/completed',params:{threadId:'thread-1',item:{id:status,type:'fileChange',status,changes:[{path:'unwritten.py',kind:{type:'add'}}]}}});
  await settle();assert.deepEqual(captured,[]);assert.equal(f.writes.filter(call=>call.method==='workspace.runtime.files.check').length,1);await f.runtime.close();
});

test('rename approval checks both source and destination and captures only the destination artifact',async()=>{
  const f=fixture(),captured=[];f.runtime.registerArtifact=async(_agent,files)=>{captured.push(...files);return [];};
  await f.runtime.execute(message('rename'));
  const item={id:'rename-patch',type:'fileChange',changes:[{path:'old.py',kind:{type:'update',move_path:'other/new.py'},diff:'renamed content'}]};
  f.server.emit('notification',{method:'item/started',params:{threadId:'thread-1',item}});
  await f.runtime.serverRequest({id:'rename-approval',method:'item/fileChange/requestApproval',params:{threadId:'thread-1',itemId:item.id}});
  const pending=f.runtime.pendingApprovals()[0];assert.deepEqual(pending.params.preview.changes.map(change=>[change.path,change.kind]),[['old.py','delete'],['other/new.py','add']]);
  await f.runtime.resolveApproval(pending.id,{approved:true});
  assert.deepEqual(f.writes.find(call=>call.method==='workspace.runtime.files.check').params.files,['old.py','other/new.py']);
  f.server.emit('notification',{method:'item/completed',params:{threadId:'thread-1',item:{...item,status:'completed'}}});await settle();
  assert.deepEqual(captured,['other/new.py']);await f.runtime.close();
});

test('file approval rejects changes to requests project turn or preview during ownership lookup',async()=>{
  for(const change of ['requests','project','turn','preview']){
    const f=fixture();await f.runtime.execute(message('scope-file'));
    const context=f.runtime.threads.get('thread-1'),messages=new Set(context.messages),project=context.agent.projectRoot,turn=context.turnId;
    f.server.emit('notification',{method:'item/started',params:{threadId:'thread-1',item:{id:'scope-patch',type:'fileChange',changes:[{path:'a.py',kind:'update'}]}}});
    await f.runtime.serverRequest({id:'scope-file-approval',method:'item/fileChange/requestApproval',params:{threadId:'thread-1',itemId:'scope-patch'}});
    const id=f.runtime.pendingApprovals()[0].id,pending=f.runtime.approvals.get(id),request=f.runtime.backend.request.bind(f.runtime.backend);let release,entered;
    const ready=new Promise(resolve=>{entered=resolve;});
    f.runtime.backend.request=async(method,params)=>method==='workspace.runtime.files.check'?new Promise(resolve=>{release=resolve;entered();}):request(method,params);
    try{
      const approval=f.runtime.resolveApproval(id,{approved:true});await ready;const rejected=assert.rejects(approval,/만료|범위|프로젝트/);
      if(change==='requests')context.messages.add('new-request');
      if(change==='project')context.agent.projectRoot='C:/different';
      if(change==='turn')context.turnId='different-turn';
      if(change==='preview')pending.request.params.preview.changes[0].path='different.py';
      release({allowed:true});await rejected;
      assert.equal(f.responses.some(response=>response.id==='scope-file-approval'),false);assert.equal(pending.checkingOwnership,undefined);assert.equal(pending.ownershipChecked,undefined);
    }finally{release?.({allowed:true});context.messages=messages;context.agent.projectRoot=project;context.turnId=turn;await f.runtime.close();}
  }
});

test('combined write permission lists are checked in a single ownership request before granting',async()=>{
  const f=fixture();await f.runtime.execute(message('combined-permission-files'));
  const write=Array.from({length:100},(_,index)=>'C:/work/direct-'+index+'.py'),entries=Array.from({length:100},(_,index)=>({access:'write',path:{type:'path',path:'C:/work/entry-'+index+'.py'}}));
  const permissions={fileSystem:{write,entries}};
  try{
    await f.runtime.serverRequest({id:'combined-permission-approval',method:'item/permissions/requestApproval',params:{threadId:'thread-1',turnId:'turn-1',permissions}});
    const id=f.runtime.pendingApprovals()[0].id;
    await f.runtime.resolveApproval(id,{approved:true,permissions,scope:'turn'});
    const checks=f.writes.filter(call=>call.method==='workspace.runtime.files.check');
    assert.equal(checks.length,1);assert.equal(checks[0].params.files.length,200);assert.deepEqual(checks[0].params.files,[...write,...entries.map(entry=>entry.path.path)]);
    assert.deepEqual(f.responses.find(response=>response.id==='combined-permission-approval').result,{permissions,scope:'turn'});
  }finally{await f.runtime.close();}
});

test('write permission approval rejects request project or turn changes during ownership lookup',async()=>{
  for(const change of ['requests','project','turn']){
    const f=fixture();await f.runtime.execute(message('scope-permissions'));
    const context=f.runtime.threads.get('thread-1'),messages=new Set(context.messages),project=context.agent.projectRoot,turn=context.turnId;
    await f.runtime.serverRequest({id:'scope-permission-approval',method:'item/permissions/requestApproval',params:{threadId:'thread-1',permissions:{fileSystem:{write:['C:/work/a.py']}}}});
    const id=f.runtime.pendingApprovals()[0].id,pending=f.runtime.approvals.get(id),request=f.runtime.backend.request.bind(f.runtime.backend);let release,entered;
    const ready=new Promise(resolve=>{entered=resolve;});
    f.runtime.backend.request=async(method,params)=>method==='workspace.runtime.files.check'?new Promise(resolve=>{release=resolve;entered();}):request(method,params);
    try{
      const approval=f.runtime.resolveApproval(id,{approved:true,permissions:{fileSystem:{write:['C:/work/a.py']}},scope:'turn'});await ready;const rejected=assert.rejects(approval,/만료/);
      if(change==='requests')context.messages.add('new-request');
      if(change==='project')context.agent.projectRoot='C:/different';
      if(change==='turn')context.turnId='different-turn';
      release({allowed:true});await rejected;
      assert.equal(f.responses.some(response=>response.id==='scope-permission-approval'),false);assert.equal(pending.checkingOwnership,undefined);assert.equal(pending.permissionsOwnershipSignature,undefined);
    }finally{release?.({allowed:true});context.messages=messages;context.agent.projectRoot=project;context.turnId=turn;await f.runtime.close();}
  }
});

test('file approval cannot survive cancellation during ownership lookup or missing change evidence',async()=>{
  const f=fixture();await f.runtime.execute(message('cancel-edit'));
  await f.runtime.serverRequest({id:'missing-preview',method:'item/fileChange/requestApproval',params:{threadId:'thread-1',itemId:'missing'}});
  const missing=f.runtime.pendingApprovals()[0].id;
  await assert.rejects(f.runtime.resolveApproval(missing,{approved:true}),/전체/);
  f.runtime.resolveApproval(missing,{approved:false});
  f.server.emit('notification',{method:'item/started',params:{threadId:'thread-1',item:{id:'patch',type:'fileChange',changes:[{path:'a.py',kind:'update'}]}}});
  await f.runtime.serverRequest({id:'cancel-file',method:'item/fileChange/requestApproval',params:{threadId:'thread-1',itemId:'patch'}});
  const id=f.runtime.pendingApprovals()[0].id,request=f.runtime.backend.request.bind(f.runtime.backend);let release;
  f.runtime.backend.request=async(method,params)=>method==='workspace.runtime.files.check'?new Promise(resolve=>{release=resolve;}):request(method,params);
  const approval=f.runtime.resolveApproval(id,{approved:true});await settle();await f.runtime.stop('chat');release({allowed:true});
  await assert.rejects(approval,/중단/);
  assert.equal(f.responses.some(response=>response.id==='cancel-file'),false);await f.runtime.close();
});

test('approval decisions honor provider choices and rejected tools never appear completed',async()=>{
  const f=fixture();await f.runtime.execute(message('choices'));
  await f.runtime.serverRequest({id:'restricted',method:'item/commandExecution/requestApproval',params:{threadId:'thread-1',command:'example',availableDecisions:['acceptForSession','cancel']}});
  const id=f.runtime.pendingApprovals()[0].id;assert.throws(()=>f.runtime.resolveApproval(id,{approved:true}),/허용하지 않은/);
  assert.equal(f.responses.length,0);f.runtime.resolveApproval(id,{approved:false});assert.equal(f.responses.at(-1).result.decision,'cancel');await settle();
  const audit=f.writes.find(call=>call.method==='workspace.runtime.message'&&call.params.details?.type==='approvalAnswered');assert.equal(audit.params.details.decision,'cancel');assert.match(audit.params.body,/작업 중단/);
  f.server.emit('notification',{method:'item/completed',params:{threadId:'thread-1',item:{id:'declined-command',type:'commandExecution',status:'declined',command:'example'}}});await settle();
  assert.equal(f.writes.find(call=>call.method==='workspace.runtime.message'&&call.params.id.endsWith(':declined-command')).params.status,'failed');await f.runtime.close();
});

test('permission subsets retain deny rules and never expand paths, access modes or network grants',()=>{
  const read={access:'read',path:{type:'glob_pattern',pattern:'C:/project/**'}},deny={access:'deny',path:{type:'path',path:'C:/project/private'}};
  const request={network:{enabled:true},fileSystem:{read:['C:/extra/a','C:/extra/b'],entries:[read,deny],globScanMaxDepth:3}};
  const granted=grantPermissions(request,{fileSystem:{read:['C:/extra/a'],entries:[read]}});
  assert.deepEqual(granted,{fileSystem:{read:['C:/extra/a'],entries:[read,deny],globScanMaxDepth:3}});assert.deepEqual(grantPermissions(request,{}),{});
  for(const choice of [{fileSystem:{read:['C:/']}},{fileSystem:{write:['C:/extra/a']}},{fileSystem:{entries:[{...read,access:'write'}]}},{fileSystem:{entries:[read,read]}},{fileSystem:{globScanMaxDepth:10}}])assert.throws(()=>grantPermissions(request,choice));
  assert.throws(()=>grantPermissions({network:{enabled:false}},{network:{enabled:true}}));
  assert.equal(validPermissions({network:{enabled:'true'}}),false);assert.equal(validPermissions({fileSystem:{entries:[{access:'write',path:{type:'unknown'}}]}}),false);assert.equal(validPermissions({fileSystem:{read:['a','a']}}),false);
});

test('native permission approval waits for a selected turn subset and records the exact grant',async()=>{
  const f=fixture();await f.runtime.execute(message('permissions'));
  await f.runtime.serverRequest({id:'permissions',method:'item/permissions/requestApproval',params:{threadId:'thread-1',turnId:'turn-1',cwd:'C:/work',permissions:{network:{enabled:true},fileSystem:{read:['C:/reference'],write:['C:/output']}}}});
  const pending=f.runtime.pendingApprovals()[0];assert.equal(f.runtime.executions()[0].status,'waiting');assert.equal(f.responses.length,0);
  assert.throws(()=>f.runtime.resolveApproval(pending.id,{approved:true,permissions:{network:{enabled:true}},scope:'session'}));
  assert.throws(()=>f.runtime.resolveApproval(pending.id,{approved:true,permissions:{fileSystem:{write:['C:/']}}}));
  f.runtime.resolveApproval(pending.id,{approved:true,permissions:{fileSystem:{read:['C:/reference']}},scope:'turn'});await settle();
  assert.deepEqual(f.responses.at(-1).result,{permissions:{fileSystem:{read:['C:/reference']}},scope:'turn'});
  const record=f.writes.find(call=>call.method==='workspace.runtime.message'&&call.params.details?.type==='permissionsAnswered');assert.deepEqual(record.params.details.permissions,{fileSystem:{read:['C:/reference']}});assert.equal(f.runtime.executions()[0].status,'running');assert.throws(()=>f.runtime.resolveApproval(pending.id,{approved:false}));await f.runtime.close();
});

test('permission denial grants nothing and malformed or expired permission requests cannot be approved',async()=>{
  const f=fixture();await f.runtime.execute(message('permissions-deny'));
  const params={threadId:'thread-1',turnId:'turn-1',permissions:{network:{enabled:true}}};
  await f.runtime.serverRequest({id:'deny',method:'item/permissions/requestApproval',params});let pending=f.runtime.pendingApprovals()[0];f.runtime.resolveApproval(pending.id,{approved:false,permissions:{network:{enabled:true}}});assert.deepEqual(f.responses.at(-1).result,{permissions:{},scope:'turn'});
  await f.runtime.serverRequest({id:'expired',method:'item/permissions/requestApproval',params});pending=f.runtime.pendingApprovals()[0];f.server.emit('notification',{method:'serverRequest/resolved',params:{threadId:'thread-1',requestId:'expired'}});assert.throws(()=>f.runtime.resolveApproval(pending.id,{approved:true,permissions:{}}),/만료/);
  await f.runtime.serverRequest({id:'invalid',method:'item/permissions/requestApproval',params:{...params,permissions:{network:{enabled:'yes'}}}});assert.equal(f.runtime.pendingApprovals().length,0);assert.ok(f.responses.at(-1).error);await f.runtime.close();
});

test('MCP forms enforce primitive types, required fields, Unicode lengths and choice constraints',()=>{
  const form=normalizeElicitation({serverName:'test',mode:'form',message:'입력',requestedSchema:{type:'object',required:['name','count','agree','topics'],properties:{name:{type:'string',minLength:1,maxLength:2},count:{type:'integer',minimum:1,maximum:3},agree:{type:'boolean'},topics:{type:'array',items:{anyOf:[{const:'a',title:'A'},{const:'b',title:'B'}]},minItems:1,maxItems:2},optional:{type:'string',enum:['','yes'],enumNames:['빈 값','예']},date:{type:'string',format:'date'}}}});
  const valid={name:'😀',count:2,agree:false,topics:['a'],optional:'',date:'2024-02-29'};assert.deepEqual(elicitationContent(form,valid),valid);
  for(const change of [{name:'abc'},{count:'2'},{count:4},{agree:'true'},{topics:['a','a']},{topics:['unknown']},{date:'2025-02-29'},{extra:'x'}])assert.throws(()=>elicitationContent(form,{...valid,...change}));
  assert.throws(()=>elicitationContent(form,{name:'a'}));
  assert.throws(()=>normalizeElicitation({serverName:'test',mode:'form',message:'입력',requestedSchema:{type:'object',properties:{nested:{type:'object'}}}}));
});

test('MCP form responses are typed, explicit and do not persist submitted values or private metadata',async()=>{
  const f=fixture();await f.runtime.execute(message('mcp-form'));
  await f.runtime.serverRequest({id:'form',method:'mcpServer/elicitation/request',params:{threadId:'thread-1',turnId:'turn-1',serverName:'profile',mode:'form',message:'입력',_meta:{token:'private-metadata'},requestedSchema:{type:'object',required:['name'],properties:{name:{type:'string',minLength:1}}}}});
  const pending=f.runtime.pendingApprovals()[0];assert.equal(f.runtime.executions()[0].status,'waiting');assert.equal(JSON.stringify(pending).includes('private-metadata'),false);
  assert.throws(()=>f.runtime.resolveApproval(pending.id,{action:'accept',content:{wrong:'value'}}));assert.equal(f.responses.length,0);
  f.runtime.resolveApproval(pending.id,{action:'accept',content:{name:'temporary-private-value'}});await settle();assert.deepEqual(f.responses.at(-1).result,{action:'accept',content:{name:'temporary-private-value'}});
  const record=f.writes.find(call=>call.method==='workspace.runtime.message'&&call.params.details?.type==='elicitationAnswered');assert.equal(record.params.body.includes('temporary-private-value'),false);assert.equal(record.params.details.action,'accept');await f.runtime.close();
});

test('MCP URL prompts keep full URLs in the host and require explicit opening before confirmation',async()=>{
  const f=fixture();await f.runtime.execute(message('mcp-url'));
  await f.runtime.serverRequest({id:'url',method:'mcpServer/elicitation/request',params:{threadId:'thread-1',serverName:'service',mode:'url',message:'웹 절차',url:'https://service.example.test/flow?token=temporary-private-value',elicitationId:'flow'}});
  const pending=f.runtime.pendingApprovals()[0];assert.equal(pending.params.form.origin,'https://service.example.test');assert.equal(JSON.stringify(pending).includes('temporary-private-value'),false);
  assert.throws(()=>f.runtime.resolveApproval(pending.id,{action:'accept'}),/먼저/);assert.match(f.runtime.elicitationUrl(pending.id),/temporary-private-value/);f.runtime.markElicitationOpened(pending.id);assert.equal(f.runtime.pendingApprovals()[0].params.opened,true);
  f.runtime.resolveApproval(pending.id,{action:'accept'});assert.deepEqual(f.responses.at(-1).result,{action:'accept',content:null});assert.throws(()=>f.runtime.elicitationUrl(pending.id),/만료/);await f.runtime.close();
});

test('completed turn requests cannot become approvals while the next message is preparing',async()=>{
  const f=fixture();await f.runtime.execute(message('first'));
  const context=f.runtime.threads.get('thread-1');context.endedTurns=new Set(['turn-1']);context.turnId=null;context.messages.add('next');
  for(const method of ['mcpServer/elicitation/request','item/commandExecution/requestApproval','item/permissions/requestApproval']){
    await f.runtime.serverRequest({id:method,method,params:{threadId:'thread-1',turnId:'turn-1',serverName:'fixture',mode:'form',message:'old request',requestedSchema:{type:'object',properties:{}}}});
    assert.match(f.responses.at(-1).error,/종료한 턴/);
  }
  assert.equal(f.runtime.pendingApprovals().length,0);await f.runtime.close();
});

test('MCP elicitation decline, cancel, expiry and unsupported modes never forward input',async()=>{
  const f=fixture();await f.runtime.execute(message('mcp-decline'));const params={threadId:'thread-1',serverName:'service',mode:'form',message:'입력',requestedSchema:{type:'object',properties:{}}};
  for(const action of ['decline','cancel']){await f.runtime.serverRequest({id:action,method:'mcpServer/elicitation/request',params});f.runtime.resolveApproval(f.runtime.pendingApprovals()[0].id,{action,content:{private:'value'}});assert.deepEqual(f.responses.at(-1).result,{action,content:null});}
  await f.runtime.serverRequest({id:'expired',method:'mcpServer/elicitation/request',params});const id=f.runtime.pendingApprovals()[0].id;f.server.emit('notification',{method:'serverRequest/resolved',params:{threadId:'thread-1',requestId:'expired'}});assert.throws(()=>f.runtime.resolveApproval(id,{action:'accept',content:{}}),/만료/);
  for(const change of [{mode:'openai/userVerification'},{mode:'url',url:'javascript:alert(1)',elicitationId:'x'}]){await f.runtime.serverRequest({id:'invalid',method:'mcpServer/elicitation/request',params:{...params,...change}});assert.ok(f.responses.at(-1).error);assert.equal(f.runtime.pendingApprovals().length,0);}await f.runtime.close();
});

test('command approvals require explicit action and unknown requests are rejected',async()=>{
  const f=fixture();await f.runtime.execute(message('one'));
  await f.runtime.serverRequest({id:'approve',method:'item/commandExecution/requestApproval',params:{threadId:'thread-1',command:'echo example'}});
  assert.equal(f.responses.length,0);const event=f.events.find(event=>event.type==='workspace.approval');
  f.runtime.resolveApproval(event.id,{approved:false});assert.deepEqual(f.responses.at(-1),{id:'approve',result:{decision:'decline'}});
  assert.throws(()=>f.runtime.resolveApproval(event.id,{approved:true}),/만료/);
  await f.runtime.serverRequest({id:'unknown',method:'unsupported',params:{threadId:'thread-1'}});
  assert.equal(f.responses.at(-1).id,'unknown');assert.ok('error' in f.responses.at(-1));await f.runtime.close();
});

test('provider failures become delivery failures rather than simulated success',async()=>{
  const f=fixture();f.agents.research.provider='claude';await f.runtime.execute(message('one'));
  assert.equal(f.calls.filter(call=>call.method==='turn/start').length,0);
  assert.ok(f.writes.some(call=>call.method==='workspace.runtime.delivery'&&call.params.status==='failed'));
  await f.runtime.close();
});

test('completion arriving before turn acknowledgement cannot resurrect a running turn',async()=>{
  const f=fixture(),request=f.server.request.bind(f.server);
  f.server.request=async(method,params)=>{
    const result=await request(method,params);
    if(method==='turn/start')f.server.emit('notification',{method:'turn/completed',params:{threadId:params.threadId,turn:{id:result.turn.id,status:'completed'}}});
    return result;
  };
  await f.runtime.execute(message('fast'));await settle();
  assert.equal(f.runtime.contexts.get('chat:research').turnId,null);
  assert.equal(f.writes.some(call=>call.method==='workspace.runtime.delivery'&&call.params.status==='running'),false);
  await f.runtime.close();
});

test('stop while a thread is loading prevents the pending message from starting inference',async()=>{
  const f=fixture(),request=f.server.request.bind(f.server);let release;
  const gate=new Promise(resolve=>{release=resolve;});
  f.server.request=async(method,params)=>{const result=await request(method,params);if(method==='thread/start')await gate;return result;};
  const pending=f.runtime.execute(message('cancelled'));await settle();await f.runtime.stop('chat');release();await pending;
  assert.equal(f.calls.filter(call=>call.method==='turn/start').length,0);
  assert.ok(f.writes.some(call=>call.method==='workspace.runtime.delivery'&&call.params.status==='interrupted'));
  await f.runtime.close();
});

test('specialist completion returns evidence to the result owner without a coordinator process',async()=>{
  const f=fixture();await f.runtime.execute(message('shared',['review']));
  f.server.emit('notification',{method:'item/completed',params:{threadId:'thread-1',item:{type:'agentMessage',id:'review-answer',text:'검증 결과입니다.'}}});
  f.server.emit('notification',{method:'turn/completed',params:{threadId:'thread-1',turn:{id:'turn-1',status:'completed'}}});
  await settle();await settle();
  const handoff=f.writes.find(call=>call.method==='workspace.runtime.handoff');
  assert.equal(handoff.params.targetId,'research');assert.equal(handoff.params.senderId,'review');assert.equal(handoff.params.rootId,'shared');
  assert.match(handoff.params.body,/검증 결과입니다/);await f.runtime.close();
});
