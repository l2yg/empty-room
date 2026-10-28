const {spawn}=require('node:child_process');
const os=require('node:os');
const path=require('node:path');
const {CodexAppServer}=require('../app/src/main/codex-app-server.cjs');
const {WorkspaceRuntime}=require('../app/src/main/workspace-runtime.cjs');

async function main(){
  const [executable,cwd,mode='agent-setting']=process.argv.slice(2);
  if(!executable||!cwd||!path.isAbsolute(cwd))throw new Error('Usage: node scripts/probe-native-permissions.cjs <codex.exe> <absolute-workspace>');
  if(!['agent-setting','isolated-process'].includes(mode))throw new Error('지원하지 않는 프로브 모드입니다.');
  const agent={id:'permission-probe-agent',name:'권한 연결 검증',provider:'codex',projectRoot:cwd,instructions:'권한 요청 도구 하나만 검증합니다. 실제 네트워크·파일·셸 작업은 하지 마세요.',canCommunicate:true,requestPermissions:true};
  const chat={id:'permission-probe-chat',members:[agent.id],resultOwnerId:agent.id,threadIds:{}},records=[];let sawRequest=false,complete;
  const finished=new Promise(resolve=>{complete=resolve;});
  const backend={async request(method,params){
    if(method==='workspace.conversation.get')return structuredClone(chat);
    if(method==='workspace.runtime.agent')return structuredClone(agent);
    if(method==='workspace.memory.search')return [];
    if(method==='workspace.runtime.session'){chat.threadIds[agent.id]=params.threadId;return structuredClone(chat);}
    if(method==='workspace.runtime.message')records.push(structuredClone(params));
    if(method==='workspace.runtime.delivery'&&['completed','failed','interrupted'].includes(params.status))complete(params.status);
    return {};
  }};
  const runtime=new WorkspaceRuntime({backend,resolveExecutable:()=>executable,home:os.homedir(),createServer:options=>new CodexAppServer({...options,spawnProcess:(binary,args,settings)=>spawn(binary,mode==='isolated-process'?['-c','features.request_permissions_tool=true',...args]:args,settings)}),publish:event=>{
    if(event.type!=='workspace.approval')return;
    if(event.method==='item/permissions/requestApproval'){
      sawRequest=true;const requested=event.params.permissions;
      const networkOnly=requested.network?.enabled===true&&!Object.keys(requested.fileSystem||{}).length;
      runtime.resolveApproval(event.id,{approved:networkOnly,permissions:networkOnly?{network:{enabled:true}}:{},scope:'turn'});
      process.stdout.write(JSON.stringify({stage:'native-permission-request',networkOnly})+'\n');
    }else runtime.resolveApproval(event.id,{approved:false});
  }});
  let timer;
  try{
    process.stdout.write(JSON.stringify({experimentalFeature:'request_permissions_tool',activation:mode,scope:'probe agent thread only'})+'\n');
    await runtime.execute({id:'permission-probe-message',conversationId:chat.id,senderId:'user',targets:[agent.id],body:'request_permissions 도구로 network.enabled=true 권한 하나만 요청하세요. 다른 도구, 셸, 파일 읽기/변경, 실제 네트워크 호출은 금지합니다. 응답을 받으면 승인 여부만 한 줄로 알려주세요. 해당 도구가 없으면 권한 도구 없음이라고 답하세요.'});
    const status=await Promise.race([finished,new Promise((_,reject)=>{timer=setTimeout(()=>reject(new Error('native permission probe timed out')),60000);})]);
    const record=records.find(item=>item.details?.type==='permissionsAnswered');
    process.stdout.write(JSON.stringify({status,sawRequest,recordScope:record?.details.scope,granted:record?.details.permissions,recorded:!!record})+'\n');
    if(status!=='completed'||!sawRequest||!record)process.exitCode=1;
  }finally{clearTimeout(timer);await runtime.close();}
}
main().catch(error=>{process.stderr.write(error.message+'\n');process.exitCode=1;});
