const test=require('node:test');
const assert=require('node:assert/strict');
const {WorkspaceMcpConfig}=require('../app/src/main/workspace-mcp-config.cjs');

function fixture(source){
  const values=structuredClone(source),writes=[],config=new WorkspaceMcpConfig();let lost=false;
  const server={async request(method,params){
    if(method==='config/read')return {config:{mcp_servers:structuredClone(values)}};
    assert.equal(method,'config/batchWrite');writes.push(structuredClone(params));
    for(const edit of params.edits){const parts=edit.keyPath.split('.');assert.equal(parts[0],'mcp_servers');if(parts.length===2){assert.equal(edit.mergeStrategy,'replace');values[parts[1]]=structuredClone(edit.value);}else values[parts[1]][parts[2]]=structuredClone(edit.value);}
    if(lost)throw new Error('response lost');return {};
  }};
  return {config,server,values,writes,loseResponse(){lost=true;}};
}

test('simple HTTP and STDIO entries can explicitly replace transport while remaining disabled',async()=>{
  for(const source of [{url:'https://mcp.example/tool',enabled:true},{command:'original',args:['old-private-argument'],enabled:true}]){
    const f=fixture({sample:source,untouched:{url:'https://other.example/mcp',enabled:true}}),item=(await f.config.list(f.server)).items.find(item=>item.name==='sample');assert.equal(item.canReplaceTransport,true);
    const transport=source.url?'stdio':'http',params={name:'sample',editToken:item.editToken,transport,replaceTransport:true,enabled:false,command:'new-program',args:['new-argument'],replaceArgs:true,url:'https://new.example/mcp'};
    const result=await f.config.save(f.server,params);assert.equal(result.transportReplaced,true);assert.equal(f.values.sample.enabled,false);assert.deepEqual(f.values.untouched,{url:'https://other.example/mcp',enabled:true});
    assert.equal(f.writes.length,1);assert.equal(f.writes[0].edits.length,1);assert.equal(JSON.stringify(f.writes).includes('old-private-argument'),false);
    assert.deepEqual(f.values.sample,transport==='stdio'?{enabled:false,command:'new-program',args:['new-argument']}:{enabled:false,url:'https://new.example/mcp'});
    await assert.rejects(f.config.save(f.server,params),/만료/);
  }
});

test('implicit changes, enabled replacements and hidden options never write configuration',async()=>{
  for(const [source,extra]of [[{url:'https://old.example/mcp'},{}],[{url:'https://old.example/mcp'},{replaceTransport:true,enabled:true}],[{url:'https://old.example/mcp',http_headers:{Authorization:'private-header'}},{replaceTransport:true}],[{command:'old-program',env:{TOKEN:'private-env'}},{transport:'http',replaceTransport:true}],[{command:'old-program',startup_timeout_sec:30},{transport:'http',replaceTransport:true}],[{url:'https://old.example/mcp?token=private-query'},{replaceTransport:true}]]){
    const f=fixture({sample:source}),item=(await f.config.list(f.server)).items[0];
    const params={name:'sample',editToken:item.editToken,transport:'stdio',enabled:false,command:'new-program',args:[],replaceArgs:true,url:'https://new.example/mcp',...extra};
    await assert.rejects(f.config.save(f.server,params));assert.equal(f.writes.length,0);assert.deepEqual(f.values.sample,source);
  }
});

test('list retains only hashed comparison tokens and ordinary same-transport edits preserve hidden settings',async()=>{
  const source={url:'https://old.example/mcp',http_headers:{Authorization:'private-header'},enabled:true},f=fixture({sample:source}),listed=await f.config.list(f.server),item=listed.items[0];
  assert.equal(item.canReplaceTransport,false);assert.equal(JSON.stringify(listed).includes('private-header'),false);assert.match([...f.config.tokens.values()][0].fingerprint,/^[a-f0-9]{64}$/);
  await f.config.save(f.server,{name:'sample',editToken:item.editToken,transport:'http',url:'',enabled:false});assert.deepEqual(f.values.sample,{...source,enabled:false});
});

test('lost replacement responses require fresh inspection and do not replay a stale edit token',async()=>{
  const f=fixture({sample:{url:'https://old.example/mcp'}}),item=(await f.config.list(f.server)).items[0],params={name:'sample',editToken:item.editToken,transport:'stdio',enabled:false,replaceTransport:true,command:'new-program',args:[],replaceArgs:true};f.loseResponse();
  await assert.rejects(f.config.save(f.server,params),/미확인/);assert.equal(f.values.sample.enabled,false);assert.equal(f.writes.length,1);
  await assert.rejects(f.config.save(f.server,params),/미확인/);assert.equal(f.writes.length,1);assert.equal((await f.config.list(f.server)).items[0].transport,'stdio');
  await assert.rejects(f.config.save(f.server,params),/설정이 변경/);assert.equal(f.writes.length,1);
});

test('successful RPC replies with an unchanged effective setting remain uncertain until a new list read',async()=>{
  let writes=0,reads=0;const config=new WorkspaceMcpConfig(),server={async request(method){if(method==='config/read'){reads++;return {config:{mcp_servers:{sample:{url:'https://mcp.example/tool',enabled:true}}}};}writes++;return {};}};
  const item=(await config.list(server)).items[0],params={name:'sample',editToken:item.editToken,transport:'http',url:'',enabled:false};
  await assert.rejects(config.save(server,params),/미확인/);assert.equal(writes,1);assert.equal(reads,3);
  await assert.rejects(config.save(server,params),/목록/);assert.equal(writes,1);assert.equal(reads,3);
  await config.list(server);await assert.rejects(config.save(server,params),/미확인/);assert.equal(writes,2);
});

test('a list read begun before a failed write cannot clear uncertainty with its stale result',async()=>{
  const f=fixture({sample:{url:'https://mcp.example/tool',enabled:true}}),item=(await f.config.list(f.server)).items[0],request=f.server.request.bind(f.server);let release,holding=true;
  f.server.request=async(method,params)=>{if(method==='config/read'&&holding){holding=false;return new Promise(resolve=>{release=()=>resolve({config:{mcp_servers:{sample:{url:'https://mcp.example/tool',enabled:true}}}});});}return request(method,params);};
  const list=f.config.list(f.server),rejected=assert.rejects(list,/목록 조회 중/);f.loseResponse();
  const params={name:'sample',editToken:item.editToken,transport:'http',url:'',enabled:false};await assert.rejects(f.config.save(f.server,params),/미확인/);release();await rejected;
  await assert.rejects(f.config.save(f.server,params),/미확인/);assert.equal(f.writes.length,1);assert.equal((await f.config.list(f.server)).items[0].enabled,false);
});
