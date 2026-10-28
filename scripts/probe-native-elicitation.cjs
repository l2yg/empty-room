const os=require('node:os');
const path=require('node:path');
const {CodexAppServer}=require('../app/src/main/codex-app-server.cjs');
const {WorkspaceRuntime}=require('../app/src/main/workspace-runtime.cjs');

async function main(){
  const [executable,cwd]=process.argv.slice(2);if(!executable||!cwd||!path.isAbsolute(cwd))throw new Error('Usage: node scripts/probe-native-elicitation.cjs <codex.exe> <absolute-workspace>');
  const agent={id:'elicitation-agent',name:'입력 연결 검증',provider:'codex',projectRoot:cwd,instructions:'로컬 입력 도구 하나만 호출하세요. 셸·파일·다른 서비스는 사용하지 마세요.',canCommunicate:true};
  const chat={id:'elicitation-chat',members:[agent.id],resultOwnerId:agent.id,threadIds:{}},records=[];let complete,sawRequest=false;
  const finished=new Promise(resolve=>{complete=resolve;});
  const backend={async request(method,params){
    if(method==='workspace.conversation.get')return structuredClone(chat);if(method==='workspace.runtime.agent')return structuredClone(agent);if(method==='workspace.memory.search')return [];
    if(method==='workspace.runtime.session'){chat.threadIds[agent.id]=params.threadId;return structuredClone(chat);}
    if(method==='workspace.runtime.message')records.push(structuredClone(params));
    if(method==='workspace.runtime.delivery'&&['completed','failed','interrupted'].includes(params.status))complete(params.status);return {};
  }};
  const runtime=new WorkspaceRuntime({backend,resolveExecutable:()=>executable,home:os.homedir(),createServer:options=>{
    const server=new CodexAppServer(options),request=server.request.bind(server);
    server.request=(method,params,timeout)=>request(method,['thread/start','thread/resume'].includes(method)?{...params,config:{...params.config,'mcp_servers.elicitation_probe':{command:process.execPath,args:[path.join(__dirname,'mcp-elicitation-fixture.cjs')],startup_timeout_sec:10}}}:params,timeout);return server;
  },publish:event=>{
    if(event.type!=='workspace.approval')return;
    if(event.method==='mcpServer/elicitation/request'&&event.params.form?.mode==='form'&&event.params.serverName==='elicitation_probe'){
      sawRequest=true;runtime.resolveApproval(event.id,{action:'accept',content:{label:'검증 이름',count:2,confirm:false,topics:['docs']}});process.stdout.write(JSON.stringify({stage:'native-mcp-elicitation',fields:event.params.form.fields.length})+'\n');
    }else runtime.stop(chat.id).catch(()=>{});
  }});
  let timer;try{
    await runtime.execute({id:'elicitation-message',conversationId:chat.id,senderId:'user',targets:[agent.id],body:'elicitation_probe 서버의 collect_preferences 도구를 정확히 한 번 호출하고 결과만 알려주세요. 도구 검색이 필요하면 허용합니다. 다른 도구, 셸, 파일, 외부 서비스 호출은 금지합니다.'});
    const status=await Promise.race([finished,new Promise((_,reject)=>{timer=setTimeout(()=>reject(new Error('native elicitation probe timed out')),60000);})]);
    const record=records.find(item=>item.details?.type==='elicitationAnswered'),result=records.find(item=>item.details?.type==='mcpToolCall'&&item.body.includes('typed-response-ok'));
    process.stdout.write(JSON.stringify({status,sawRequest,recorded:!!record,typedResult:!!result,answerValueInAudit:record?.body.includes('검증 이름')||false})+'\n');if(status!=='completed'||!record||!result)process.exitCode=1;
  }finally{clearTimeout(timer);await runtime.close();}
}
main().catch(error=>{process.stderr.write(error.message+'\n');process.exitCode=1;});
