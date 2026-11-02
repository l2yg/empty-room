const { app, BrowserWindow, ipcMain, dialog, shell, Menu, clipboard, nativeImage, protocol, safeStorage } = require('electron');
const { installMediaProtocol } = require('./workspace-media.cjs');
const { AudioAnalysis,writeAudioCopy } = require('./workspace-audio-trim.cjs');
const { WorkspaceVideoEdits } = require('./workspace-video-edits.cjs');
const { exportOfficeText } = require('./workspace-office-export.cjs');
const { captureToolResult } = require('./workspace-tool-results.cjs');
const { WorkspaceVault } = require('./workspace-vault.cjs');
const { WorkspaceVaultAuditOutbox } = require('./workspace-vault-audit-outbox.cjs');
const { WorkspaceMcpConfig } = require('./workspace-mcp-config.cjs');
const { WorkspaceCommandRules } = require('./workspace-command-rules.cjs');
const { WorkspaceTerminalHistory } = require('./workspace-terminal-history.cjs');
const { WorkspaceArtifactOutbox } = require('./workspace-artifact-outbox.cjs');
const { verificationFile, verificationFiles } = require('./workspace-verification-files.cjs');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { performance } = require('node:perf_hooks');
const { findCodex } = require('./cli-discovery.cjs');
const { validateMethod, validateTerminalRequest, externalUrl } = require('./ipc-policy.cjs');
const { Backend } = require('./backend.cjs');
const { AgentRegistry } = require('./agent-registry.cjs');
const { TerminalSessions } = require('./terminal-sessions.cjs');
const { ChatAttachments } = require('./chat-attachments.cjs');
const { TerminalOrchestrator } = require('./terminal-orchestrator.cjs');
const { WorkspaceRuntime } = require('./workspace-runtime.cjs');
const { registerProjectFiles } = require('./workspace-files.cjs');
const { exportTemplate } = require('./workspace-template-export.cjs');
const { exportDocument,downloadAttachment,exportTable,exportSpreadsheet,exportSpreadsheetDraft,importSpreadsheetDraft,exportPresentation,exportPresentationDraft,importPresentationDraft } = require('./workspace-exports.cjs');
const { WorkspaceWebhooks } = require('./workspace-webhooks.cjs');
const { WorkspaceRemote } = require('./workspace-remote.cjs');
const { readRemoteDownload } = require('./workspace-remote-files.cjs');
const { WorkspaceRemoteUploads } = require('./workspace-remote-uploads.cjs');
const { WorkspaceRemoteUploadBridge } = require('./workspace-remote-upload-bridge.cjs');
const { WorkspaceWebhookSignatures } = require('./workspace-webhook-signatures.cjs');
const { WorkspaceSpeech } = require('./workspace-speech.cjs');
const { WorkspaceSpeechWav } = require('./workspace-speech-wav.cjs');
const { EmbeddedBrowsers, prepareBrowserProcess, openBrowserWindow } = require('./embedded-browser.cjs');

const browserProcess = process.argv.includes('--room-browser');
let commandRules,commandRulesSaving=false,commandRulesReloading=false;
let terminalHistory;
let artifactOutbox;
let vaultAuditOutbox;
const artifactRelinks=new Set();
const browserPrepared = browserProcess ? prepareBrowserProcess(app) : false;
const primaryInstance = browserProcess || app.requestSingleInstanceLock();
if (!browserProcess) protocol.registerSchemesAsPrivileged([{ scheme: 'room-media', privileges: { standard: true, secure: true, stream: true } }]);

let window;
let backend;
let workspaceRemote;
let workspaceRemoteUploads;
let workspaceRemoteUploadBridge;
let startupError = null;
let closing = false;
let preparingWindowClose=false,windowCloseApproved=false,ignoreUnload=false,closePreparation=null,pageReloading=false;

function cancelWindowClose(){windowCloseApproved=false;ignoreUnload=false;pageReloading=false;if(window&&!window.isDestroyed())window.webContents.send('room:close-cancelled');}
function prepareWindowDrafts(){
  return new Promise(resolve=>{
    const token=crypto.randomUUID(),timer=setTimeout(()=>{if(closePreparation?.token===token){closePreparation=null;resolve({ok:false,errors:['편집 내용의 저장 응답을 확인하지 못했습니다.']});}},15000);
    closePreparation={token,resolve:result=>{clearTimeout(timer);closePreparation=null;resolve(result);}};
    window.webContents.send('room:prepare-close',token);
  });
}
async function requestWindowClose(action='close'){
  if(preparingWindowClose||closing||action==='reload'&&pageReloading)return;
  if(!window||window.isDestroyed()){app.quit();return;}
  preparingWindowClose=true;
  try{
    const result=await prepareWindowDrafts();if(!window||window.isDestroyed())return;
    if(!result.ok){
      const answer=await dialog.showMessageBox(window,{type:'warning',title:'편집 내용을 보관하지 못했습니다',message:'화면을 유지하고 저장 상태를 확인할까요?',detail:(result.errors||[]).join('\n').slice(0,3000),buttons:['화면 유지',action==='reload'?'저장하지 않고 새로고침':'저장하지 않고 종료'],defaultId:0,cancelId:0,noLink:true});
      if(answer.response!==1){cancelWindowClose();return;}
      ignoreUnload=true;
    }
    if(action==='reload'){pageReloading=true;window.webContents.reload();}else{windowCloseApproved=true;window.close();}
  }catch(error){cancelWindowClose();if(window&&!window.isDestroyed())publishRoom('room:event',{type:'workspace.error',message:'종료 전 편집 보관을 확인하지 못했습니다. 창을 유지합니다. '+error.message});}
  finally{preparingWindowClose=false;}
}
let shutdownComplete = false;
let agentRegistry;
let terminals;
let terminalFocused = false;
let chatAttachments;
let orchestrator;
let embeddedBrowsers;
let workspaceRuntime;
let workspaceWebhooks;
let workspaceWebhookSignatures;
let workspaceSpeech;
let workspaceSpeechWav;
let audioAnalysis;
let workspaceVideoEdits;
let mainWindowReady=false,focusRequested=false;

function focusMainWindow(){
  if(closing||!mainWindowReady||!window||window.isDestroyed())return;
  focusRequested=false;
  if(window.isMinimized())window.restore();
  window.show();window.focus();
}
if(!browserProcess&&primaryInstance)app.on('second-instance',()=>{if(closing)return;focusRequested=true;focusMainWindow();});

function trusted(event) {
  if (closing) throw new Error('앱 종료 중에는 새 요청을 처리할 수 없습니다.');
  if (!window || event.sender !== window.webContents || event.senderFrame !== window.webContents.mainFrame) throw new Error('허용되지 않은 요청입니다.');
}

function publishRoom(channel,value) {
  if(window&&!window.isDestroyed())window.webContents.send(channel,value);
}

async function nativeDialog(event,open) {
  return open(BrowserWindow.fromWebContents(event.sender));
}
function vaultScopeParams(params,vault){
  if(!params?.scopeMode)return params;
  const {scopeMode,...result}=params;
  if(!['preserve','turn','message','once','persistent'].includes(scopeMode)||!Array.isArray(params.allowedTargets)||params.allowedTargets.length>20)throw new Error('비밀의 작업 사용 범위를 확인해주세요.');
  const existing=params.id?vault.list().items.find(item=>item.id===params.id):null;
  result.allowedTargets=params.allowedTargets.map(target=>{
    if(!target||Object.keys(target).some(key=>!['runId','workerId','turnId','expiresAt','singleUse','messageScope'].includes(key))||!['runId','workerId'].every(key=>typeof target[key]==='string'&&target[key].length>0&&target[key].length<=300))throw new Error('사용할 작업 공간·에이전트를 확인해주세요.');
    const base={runId:target.runId,workerId:target.workerId};
    if(scopeMode==='persistent')return base;
    const previous=existing?.allowedTargets.find(item=>item.runId===target.runId&&item.workerId===target.workerId);
    if(scopeMode==='preserve'&&previous)return previous;
    const turnId=workspaceRuntime.vaultTurn(target.runId,target.workerId);
    if(!turnId)throw new Error('선택한 작업 공간의 진행 중인 새 에이전트 작업을 확인해주세요. 임시 범위는 현재 작업에만 설정할 수 있습니다.');
    const messageScope=scopeMode==='message'?workspaceRuntime.vaultMessage(target.runId,target.workerId):null;
    if(scopeMode==='message'&&!messageScope)throw new Error('현재 처리 중인 사용자 메시지를 확인해주세요. 동료 인계나 메시지 전송 중에는 메시지 범위를 설정할 수 없습니다.');
    return {...base,turnId,expiresAt:Date.now()+15*60*1000,...(scopeMode==='once'?{singleUse:true}:{}),...(messageScope?{messageScope}:{})};
  });return result;
}

app.whenReady().then(async () => {
  if (browserProcess) { if(browserPrepared)openBrowserWindow(app, BrowserWindow);return; }
  if(!primaryInstance){app.quit();return;}
  chatAttachments = new ChatAttachments(app);
  artifactOutbox = new WorkspaceArtifactOutbox(app);
  const workspaceVault = new WorkspaceVault(app, safeStorage);
  vaultAuditOutbox = new WorkspaceVaultAuditOutbox(app);
  const workspaceMcpConfig = new WorkspaceMcpConfig();
  ipcMain.handle('room:attachments', async (event, action, params = {}) => {
    trusted(event);
    if (action === 'choose') {
      const result = await nativeDialog(event,owner=>dialog.showOpenDialog(owner, { properties: ['openFile', 'multiSelections'], title: '첨부할 파일', ...(params.imagesOnly ? { filters: [{ name: '이미지', extensions: ['png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp'] }] } : {}) }));
      return result.canceled ? [] : chatAttachments.register(result.filePaths);
    }
    if (action === 'register') return chatAttachments.register(params.paths);
    if (action === 'text') return chatAttachments.pastedText(params.text);
    if (action === 'image') return chatAttachments.pastedImage(params.bytes);
    if (action === 'audio') return chatAttachments.audioMemo(params.bytes);
    if (action === 'preview') return chatAttachments.preview(params.id);
    if (action === 'thumbnail') return chatAttachments.describe(chatAttachments.get(params.id)).thumbnail || '';
    if (action === 'reveal') { shell.showItemInFolder(chatAttachments.get(params.id).path); return; }
    if (action === 'context-menu') {
      const item = chatAttachments.get(params.id);
      if (item.kind !== 'image') throw new Error('이미지 첨부를 선택해주세요.');
      const owner=BrowserWindow.fromWebContents(event.sender);
      const report = error => { if (owner && !owner.isDestroyed()) owner.webContents.send('room:event', { type: 'attachment.error', message: error.message }); };
      Menu.buildFromTemplate([
        { label: 'Add to chat', click: () => { try { owner.webContents.send('room:event', { type: 'attachment.add', item: chatAttachments.describe(chatAttachments.get(item.id)) }); } catch (error) { report(error); } } },
        { label: 'Copy image', click: () => { try { const image = nativeImage.createFromPath(chatAttachments.get(item.id).path); if (image.isEmpty()) throw new Error('이미지를 읽을 수 없습니다.'); clipboard.writeImage(image); } catch (error) { report(error); } } },
        { label: 'Open in Explorer', click: () => { try { shell.showItemInFolder(chatAttachments.get(item.id).path); } catch (error) { report(error); } } },
        { label: 'Download a copy', click: async () => { try { const source = chatAttachments.get(item.id); const result = await nativeDialog(event,parent=>dialog.showSaveDialog(parent, { defaultPath: source.name })); if (!result.canceled && result.filePath && path.resolve(result.filePath) !== path.resolve(source.path)) await fs.promises.copyFile(source.path, result.filePath); } catch (error) { report(error); } } }
      ]).popup({ window:owner });
      return;
    }
    throw new Error('허용되지 않은 첨부 작업입니다.');
  });
  terminals = new TerminalSessions();
  terminals.on('event', event => publishRoom('room:terminal-event', event));
  ipcMain.handle('room:terminal', (event, action, params = {}) => {
    trusted(event);
    validateTerminalRequest(action, params);
    if (action === 'create') { agentRegistry ||= new AgentRegistry(app, findCodex); return terminals.create(params, agentRegistry); }
    if (action === 'resume') { agentRegistry ||= new AgentRegistry(app, findCodex); return orchestrator.restore(params.id, {provider:params.provider,cwd:params.cwd,runId:params.runId,workerId:params.workerId}, params.sessionId); }
    return terminals.request(action, params);
  });
  ipcMain.on('room:terminal-focus', (event, focused) => { if (closing) return; trusted(event); terminalFocused = focused === true; });
  backend = new Backend(app);
  workspaceRemoteUploads=new WorkspaceRemoteUploads(path.join(app.getPath('userData'),'remote-uploads'));
  workspaceRemoteUploadBridge=new WorkspaceRemoteUploadBridge({backend,store:workspaceRemoteUploads,attachments:chatAttachments});
  workspaceRemote=new WorkspaceRemote(backend,{receiveWebhook:(req,res,active)=>workspaceWebhooks.handleHttps(req,res,active),uploadBridge:workspaceRemoteUploadBridge,readDownload:(id,options)=>readRemoteDownload(fileId=>chatAttachments.metadata(fileId),id,options),readAttachment:(id,options)=>{if(chatAttachments.metadata(id).path!==options.expectedPath)throw new Error('등록된 파일 경로가 변경됐습니다.');return chatAttachments.readForModel(id,options);}});
  workspaceWebhookSignatures=new WorkspaceWebhookSignatures(app,safeStorage,backend);
  workspaceSpeech=new WorkspaceSpeech();
  workspaceSpeechWav=new WorkspaceSpeechWav();
  audioAnalysis=new AudioAnalysis();
  workspaceVideoEdits=new WorkspaceVideoEdits();
  workspaceWebhooks=new WorkspaceWebhooks({backend,signatures:workspaceWebhookSignatures,publish:event=>publishRoom('room:event',event)});
  agentRegistry ||= new AgentRegistry(app, findCodex);
  embeddedBrowsers = new EmbeddedBrowsers(app);
  embeddedBrowsers.on('changed', () => publishRoom('room:event', { type: 'browser.changed' }));
  ipcMain.handle('room:browser', async (event, action, params = {}) => {
    trusted(event);
    if (action === 'list') return embeddedBrowsers.list();
    if(['demonstration-start','demonstration-stop','demonstration-discard'].includes(action)&&typeof params.runId==='string'&&typeof params.workerId==='string')return embeddedBrowsers.demonstration(params.runId,params.workerId,action.slice('demonstration-'.length));
    if(action==='capture-demonstration'&&typeof params.runId==='string'&&typeof params.workerId==='string'){
      const bytes=await embeddedBrowsers.captureDemonstration(params.runId,params.workerId);trusted(event);
      return chatAttachments.pastedImage(bytes);
    }
    if (action === 'recover' && typeof params.runId === 'string' && typeof params.workerId === 'string') return embeddedBrowsers.recover(params.runId, params.workerId);
    if (['takeover','resume'].includes(action) && typeof params.runId === 'string' && typeof params.workerId === 'string') return embeddedBrowsers.control(params.runId, params.workerId, action === 'takeover');
    if (action === 'show' && typeof params.runId === 'string' && typeof params.workerId === 'string') return embeddedBrowsers.show(params.runId, params.workerId);
    throw new Error('허용되지 않은 브라우저 요청입니다.');
  });
  orchestrator = new TerminalOrchestrator({ app, terminals, registry: agentRegistry, backend, browsers: embeddedBrowsers });
  workspaceRuntime = new WorkspaceRuntime({backend,resolveExecutable:()=>agentRegistry.terminal('codex')?.executable||findCodex(),home:app.getPath('home'),publish:event=>publishRoom('room:event',event),artifactOutbox,readAttachment:(id,options)=>chatAttachments.readForModel(id,options),browserWorkspace:packet=>embeddedBrowsers.workspace(packet),registerToolResult:result=>captureToolResult(result,chatAttachments),registerArtifact:(agent,files)=>registerProjectFiles(agent,files,{home:app.getPath('home'),attachments:chatAttachments,withStatus:true})});
  backend.on('event', event => {
    if(event.type==='workspace.execute'){workspaceRuntime.execute(event.message).catch(error=>publishRoom('room:event',{type:'workspace.error',message:error.message}));return;}
    if (event.type === 'run.updated' && ['completed', 'failed', 'stopped', 'blocked'].includes(event.run?.status)) embeddedBrowsers.closeRun(event.run.id).catch(error => console.error('내장 브라우저 종료 실패:', error.message));
    if (event.type === 'terminal.command') { orchestrator.handle(event).catch(() => {}); return; }
    publishRoom('room:event', event);
  });
  const starting = backend.start().catch(error => { startupError = error.message; });
  starting.then(()=>{if(!startupError)return vaultAuditOutbox.recover(backend);}).catch(()=>console.error('팀 비밀 감사 복구를 완료하지 못했습니다. 다음 비밀 사용 전에 다시 확인합니다.'));
  ipcMain.on('room:close-prepared',(event,packet)=>{
    try{trusted(event);if(!closePreparation||packet?.token!==closePreparation.token||typeof packet.ok!=='boolean'||!Array.isArray(packet.errors)||packet.errors.length>20||packet.errors.some(value=>typeof value!=='string'||value.length>500))return;closePreparation.resolve({ok:packet.ok,errors:packet.errors});}catch{}
  });
  ipcMain.handle('room:request', async (event, method, params) => {
    trusted(event);
    validateMethod(method);
    if(method==='workspace.remote.status')return workspaceRemote.status();
    if(method==='workspace.remote.stop')return workspaceRemote.stop();
    if(method==='workspace.remote.cleanup')return workspaceRemoteUploadBridge.maintain();
    if(method==='workspace.remote.start'){
      if(!['127.0.0.1','0.0.0.0'].includes(params?.host)||!Number.isSafeInteger(params.port)||params.port<1024||params.port>65535)throw new Error('원격 수신 주소와 포트를 확인해주세요.');
      if(params.enableWebhooks!==undefined&&typeof params.enableWebhooks!=='boolean')throw new Error('서명 웹훅 수신 설정을 확인해주세요.');
      const confirmation=await nativeDialog(event,parent=>dialog.showMessageBox(parent,{type:'warning',title:'팀 원격 HTTPS 수신 시작',message:params.host==='0.0.0.0'?'이 PC의 네트워크 주소로 팀 접속을 허용할까요?':'이 PC의 로컬 HTTPS 접속을 허용할까요?',detail:'신뢰할 수 있는 TLS 인증서와 개인 키를 선택해야 합니다. 개인 키 원문/경로를 설정에 저장하지 않습니다. 방화벽·공유기·공개 DNS·인증서 신뢰 설정은 자동 변경하지 않습니다. 멤버 접속 키와 명시적 자료 공유가 별도로 필요하며 작업 요청 허용 시 이 PC의 에이전트가 실행될 수 있습니다. 앱 종료 시 수신은 중지됩니다.',buttons:['취소','인증서 선택 후 수신 시작'],defaultId:0,cancelId:0,noLink:true}));
      if(confirmation.response!==1)return {canceled:true};
      if(params.enableWebhooks===true){const answer=await nativeDialog(event,parent=>dialog.showMessageBox(parent,{type:'warning',title:'HTTPS GitHub 웹훅 수신 허용',message:'이 HTTPS 수신기에 서명된 GitHub 이벤트 경로도 허용할까요?',detail:'허용 경로: /events/github/{루틴 ID}\n루틴별 서명 키·허용 저장소·이벤트 설정이 별도로 필요합니다. 유효한 이벤트는 기존 루틴의 작업을 실행할 수 있습니다. 팀 멤버 접속 키와 별도의 인증 경계이며 서명 없는 Bearer 웹훅은 공개하지 않습니다. 외부 주소·방화벽·GitHub 설정은 직접 준비해야 합니다. 앱 종료 또는 HTTPS 수신 중지 시 이 경로도 닫힙니다.',buttons:['취소','서명 웹훅도 허용'],defaultId:0,cancelId:0,noLink:true}));if(answer.response!==1)return {canceled:true};}
      const certificate=await nativeDialog(event,parent=>dialog.showOpenDialog(parent,{title:'TLS PEM 인증서 선택',properties:['openFile'],filters:[{name:'PEM 인증서',extensions:['pem','crt','cer']}]}));
      if(certificate.canceled)return {canceled:true};
      const key=await nativeDialog(event,parent=>dialog.showOpenDialog(parent,{title:'TLS PEM 개인 키 선택',properties:['openFile'],filters:[{name:'PEM 개인 키',extensions:['pem','key']}]}));
      if(key.canceled)return {canceled:true};
      trusted(event);return workspaceRemote.start({host:params.host,port:params.port,enableWebhooks:params.enableWebhooks===true,certificatePath:certificate.filePaths[0],keyPath:key.filePaths[0]});
    }
    if(method==='workspace.team.member.issue'){
      const answer=await nativeDialog(event,parent=>dialog.showMessageBox(parent,{type:'warning',title:'멤버 접속 키 발급',message:'기존 키를 무효화하고 새 접속 키를 발급할까요?',detail:'접속 키를 가진 사람은 해당 멤버 역할로 공유 자료를 읽거나 허용된 대화에 작업을 요청할 수 있습니다. 키는 한 번만 표시하며 원문은 저장하지 않습니다. 안전한 별도 경로로 전달하세요. 분실하면 다시 발급해 기존 키를 회수할 수 있습니다.',buttons:['취소','새 키 발급'],defaultId:0,cancelId:0,noLink:true}));
      if(answer.response!==1)return {canceled:true};trusted(event);return backend.request(method,params);
    }
    if(method==='workspace.team.share'&&params?.access!=='none'){
      const answer=await nativeDialog(event,parent=>dialog.showMessageBox(parent,{type:'warning',title:'팀 자료 공유',message:params.allowUploads===true?'팀 멤버의 대화 작업 요청과 파일 업로드를 허용할까요?':params.access==='use'?'팀 멤버의 대화 조회와 에이전트 작업 요청을 허용할까요?':params.access==='edit'?'팀 멤버의 문서 이름과 본문 편집을 허용할까요?':params.access==='download'?'조회자를 포함한 팀 멤버의 원본 파일 내려받기를 허용할까요?':'이 자료를 팀 멤버에게 공유할까요?',detail:'자료: '+String(params.kind)+' / '+String(params.resourceId)+'\n팀: '+String(params.teamId)+'\n허용 범위: '+String(params.access)+'\n파일 업로드: '+(params.allowUploads===true?'별도 허용':'허용 안 함')+'\n현재와 이후의 자료가 공유됩니다. 작업 요청은 이 PC의 에이전트/프로젝트에 영향을 줄 수 있습니다. 업로드 파일은 앱 전용 저장소와 해당 대화의 보관함에 등록되며 파일 등록만으로 모델을 실행하지 않습니다. 문서 편집은 버전 이력에 저장되고 문서 변경 루틴을 시작할 수 있습니다. 조회자는 읽기만 가능하지만 내려받기를 허용하면 원본 사본을 보관할 수 있습니다. 이미 읽거나 내려받은 내용과 실행된 외부 효과는 회수로 되돌릴 수 없습니다.',buttons:['취소','이 범위로 공유'],defaultId:0,cancelId:0,noLink:true}));
      if(answer.response!==1)return {canceled:true};trusted(event);return backend.request(method,params);
    }
    if(method==='workspace.speech.wav.select'){if(Object.keys(params).length)throw new Error('파일 선택에는 추가 항목을 지정하지 마세요.');return workspaceSpeechWav.select(event.sender,options=>nativeDialog(event,parent=>dialog.showOpenDialog(parent,options)));}
    if(method==='workspace.speech.wav.segment')return workspaceSpeechWav.segment(event.sender,params);
    if(method==='workspace.speech.wav.release'){if(Object.keys(params).some(key=>key!=='token')||typeof params.token!=='string')throw new Error('해제할 WAV 선택을 확인해주세요.');return workspaceSpeechWav.release(event.sender,params.token);}
    if(method.startsWith('workspace.speech.')&&!method.startsWith('workspace.speech.draft.')&&!method.startsWith('workspace.speech.wav.')){
      const action=method.slice('workspace.speech.'.length),keys=action==='transcribe'?['jobId','culture','bytes']:['jobId'];
      if(!params||typeof params!=='object'||Array.isArray(params)||Object.keys(params).some(key=>!keys.includes(key))||typeof params.jobId!=='string'||!/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(params.jobId))throw new Error('음성 처리 요청 항목을 확인해주세요.');
      if(action==='cancel')return workspaceSpeech.cancel(event.sender,params.jobId);
      return workspaceSpeech.run(event.sender,{...params,action});
    }
    if(method==='workspace.composer.save'&&params?.draft!==null){
      await starting;if(startupError)throw new Error(startupError);trusted(event);
      if(!params?.draft||!Array.isArray(params.draft.attachments)||params.draft.attachments.length>16)throw new Error('작성 초안의 첨부 목록을 확인해주세요.');
      const current=await backend.request('workspace.composer.get',{conversationId:params.conversationId});
      const stale=current.revision!==params.expectedRevision;
      const budget={remaining:128*1024*1024,deadline:performance.now()+10000},attachments=[];
      for(const reference of params.draft.attachments){
        const previous=current.draft?.attachments.find(file=>file.id===reference?.id&&file.name===reference.name&&file.size===reference.size);let fingerprint=previous?.fingerprint;
        if(!fingerprint&&!stale){try{const file=chatAttachments.metadata(reference.id);if(file.name!==reference.name||file.size!==reference.size)throw new Error('첨부 정보 변경');fingerprint=await artifactOutbox.fingerprint(file,budget);}catch{fingerprint={unverified:true};}}
        fingerprint||={unverified:true};
        attachments.push({id:reference?.id,name:reference?.name,size:reference?.size,fingerprint});
      }
      trusted(event);return backend.request(method,{...params,draft:{...params.draft,attachments}});
    }
    if(method==='workspace.verification.reassign'){
      if(!params||Object.keys(params).some(key=>!['id','conversationId','attempt','agentId','reason','clientOperationId'].includes(key))||typeof params.clientOperationId!=='string'||!/^[a-f0-9-]{36}$/.test(params.clientOperationId)||typeof params.reason!=='string'||!params.reason.trim()||params.reason.length>1000)throw new Error('재배정 대상·이유·전송 ID를 확인해주세요.');
      await starting;if(startupError)throw new Error(startupError);trusted(event);
      const receipt=await backend.request('workspace.message.receipt',{conversationId:params.conversationId,clientOperationId:'verification-reassign:'+params.clientOperationId});
      if(receipt)return backend.request('workspace.runtime.verification.reassign',params);
      const item=await backend.request('workspace.verification.get',{id:params.id,conversationId:params.conversationId});
      let source,expectedProjectRoot;
      const groupedPaths=item.source?.type==='verification_set'?item.source.items.filter(item=>item.type==='project_file').map(item=>item.path):null;
      if(['project_file','project_files'].includes(item.source?.type)||groupedPaths?.length){
        const agent=await backend.request('workspace.runtime.agent',{id:params.agentId});expectedProjectRoot=agent.projectRoot;
        const paths=groupedPaths|| (item.source.type==='project_files'?item.source.files.map(file=>file.path):null);
        source=await (paths?verificationFiles:verificationFile)(expectedProjectRoot,paths||item.source.path,()=>!closing&&!event.sender.isDestroyed());trusted(event);
      }
      return backend.request('workspace.runtime.verification.reassign',{...params,...(source?{source,expectedProjectRoot}:{})});
    }
    if(method==='workspace.composer.inspect'){
      await starting;if(startupError)throw new Error(startupError);trusted(event);
      const result=await backend.request('workspace.runtime.composer.inspect',{conversationId:params?.conversationId,...(params?.targets!==undefined?{targets:params.targets}:{})});
      const checks=[],budget={remaining:128*1024*1024,deadline:performance.now()+10000};
      for(const reference of result.attachments){
        try{
          const file=chatAttachments.metadata(reference.id),stat=await fs.promises.stat(file.path);
          if(!stat.isFile())throw new Error('원본이 일반 파일이 아닙니다.');
          if(stat.size!==reference.size||file.size!==reference.size||file.name!==reference.name)throw new Error('보관 이후 파일 정보가 변경됐습니다. 다시 첨부해주세요.');
          if(!reference.fingerprint?.sha256){checks.push(reference.name+' · 보관 당시 해시가 없어 파일 내용의 동일성을 확인하지 못했습니다.');continue;}
          const current=await artifactOutbox.fingerprint(file,budget);
          if(current.sha256!==reference.fingerprint.sha256||current.size!==reference.fingerprint.size)throw new Error('보관 이후 파일 내용이 변경됐습니다. 다시 첨부해주세요.');
        }catch(error){checks.push(reference.name+' · '+(error.code?'등록 정보 또는 원본 파일을 읽을 수 없습니다. 다시 첨부해주세요.':error.message));}
      }
      trusted(event);const {attachments,...summary}=result;return {...summary,issues:[...result.issues,...checks.filter(Boolean)]};
    }
    if(method==='workspace.artifact.outbox.list')return artifactOutbox.list();
    if(method==='workspace.artifact.outbox.restore'||method==='workspace.artifact.outbox.discard'){
      if(typeof params?.id!=='string'||!params.id||params.id.length>240||Object.keys(params).some(key=>!['id','allowUnverified'].includes(key))||params.allowUnverified!==undefined&&typeof params.allowUnverified!=='boolean')throw new Error('복구할 실행 기록과 확인 옵션을 확인해주세요.');
      if(artifactRelinks.has(params.id)||[...workspaceRuntime.contexts.values()].some(context=>[...context.items.values()].some(item=>item.id===params.id)))throw new Error('현재 처리 중인 실행 기록입니다. 처리 종료 뒤 다시 시도해주세요.');
      artifactRelinks.add(params.id);
      try{
        if(method.endsWith('.discard')){await artifactOutbox.complete(params.id);return {discarded:true};}
        await starting;if(startupError)throw new Error(startupError);trusted(event);
        const packet=await artifactOutbox.read(params.id);
        if(params.allowUnverified){
          const answer=await nativeDialog(event,parent=>dialog.showMessageBox(parent,{type:'warning',title:'최초 해시 없는 보관 연결',message:'최초 파일 내용을 대조할 수 없는 첨부도 연결할까요?',detail:'해시를 남기지 못한 파일과 이전 버전 기록은 현재 파일을 연결합니다. 최초 생성 내용과 같다고 보장하지 않습니다. 해시가 있는 파일의 불일치/검사 실패는 이 선택으로 우회하지 않습니다. 모델이나 외부 도구는 다시 실행하지 않습니다.',buttons:['취소','현재 파일 연결 허용'],defaultId:0,cancelId:0,noLink:true}));
          if(answer.response!==1)return {canceled:true};trusted(event);
        }
        await backend.request('workspace.runtime.artifact.recovery.restore',{id:packet.id,conversationId:packet.conversationId,senderId:packet.senderId});
        const references=packet.files.map(file=>({id:file.id,attachmentId:file.attachment.id}));
        await backend.request('workspace.runtime.artifact.recovery.prepare',{id:packet.id,references});
        const accepted=[];
        for(let offset=0;offset<packet.files.length;offset+=16){
          const batch=packet.files.slice(offset,offset+16),results=await Promise.allSettled(batch.map(async file=>{
            const attachment=chatAttachments.get(file.attachment.id);
            if(['id','path','name','kind','size','characters'].some(key=>attachment[key]!==file.attachment[key]))throw new Error('등록 첨부의 정보가 변경됐습니다.');
            await artifactOutbox.verify(file,packet.fingerprints?.[file.id],params.allowUnverified===true);
            await backend.request('workspace.runtime.artifact',{id:file.id,conversationId:packet.conversationId,senderId:packet.senderId,attachment});
          }));
          accepted.push(...batch.filter((_,index)=>results[index].status==='fulfilled').map(file=>file.id));
        }
        const result=await backend.request('workspace.runtime.artifact.recovery.ack',{id:packet.id,accepted});
        if(!result.remaining)await artifactOutbox.complete(packet.id);
        trusted(event);return {...result,attempted:packet.files.length};
      }finally{artifactRelinks.delete(params.id);}
    }
    if(method==='workspace.artifact.relink'){
      if(!params||Object.keys(params).some(key=>key!=='id')||typeof params.id!=='string'||!params.id||params.id.trim()!==params.id||params.id.length>240)throw new Error('다시 연결할 실행 기록을 선택해주세요.');
      if(artifactRelinks.has(params.id))throw new Error('이 실행 기록의 보관을 다시 연결하는 중입니다.');
      const active=()=>[...workspaceRuntime.contexts.values()].some(context=>[...context.items.values()].some(item=>item.id===params.id));
      if(active())throw new Error('현재 실행의 산출물 처리가 끝난 뒤 다시 연결해주세요.');
      artifactRelinks.add(params.id);
      try{
        await starting;if(startupError)throw new Error(startupError);trusted(event);
        const source=await backend.request('workspace.runtime.artifact.recovery.get',{id:params.id});trusted(event);
        let receipt;try{receipt=await artifactOutbox.read(params.id);}catch(error){if(error.code!=='ENOENT')throw error;}
        if(receipt&&(receipt.conversationId!==source.conversationId||receipt.senderId!==source.senderId))throw new Error('독립 복구 기록과 원래 대화/작성자가 다릅니다.');
        if(active())throw new Error('해당 실행 기록을 현재 처리 중입니다. 완료 후 다시 연결해주세요.');
        const results=[];
        for(let offset=0;offset<source.pending.length;offset+=16){
          results.push(...await Promise.allSettled(source.pending.slice(offset,offset+16).map(async ref=>{
            const attachment=chatAttachments.metadata(ref.attachmentId);
            if(receipt){
              const file=receipt.files.find(file=>file.id===ref.id&&file.attachment.id===ref.attachmentId);
              if(!file||['id','path','name','kind','size','characters'].some(key=>attachment[key]!==file.attachment[key]))throw new Error('독립 복구 기록과 등록 첨부가 다릅니다.');
              await artifactOutbox.verify(file,receipt.fingerprints?.[file.id]);
            }
            return backend.request('workspace.runtime.artifact',{id:ref.id,conversationId:source.conversationId,senderId:source.senderId,attachment});
          })));
        }
        const accepted=source.pending.filter((_,index)=>results[index].status==='fulfilled').map(ref=>ref.id);
        const result=await backend.request('workspace.runtime.artifact.recovery.ack',{id:params.id,accepted});trusted(event);
        if(receipt&&!result.remaining)await artifactOutbox.complete(params.id);
        if(results.some(result=>result.status==='rejected'))throw new Error('일부 보관 연결에 실패했습니다. 남은 항목은 실행 기록에 유지합니다. 파일 변경/해시·대화 권한을 확인하고, 해시 없는 기록은 산출물 보관 복구 화면에서 검토해주세요.');
        return result;
      }finally{artifactRelinks.delete(params.id);}
    }
    if(method==='workspace.presentation.draft.export'){
      await starting;if(startupError)throw new Error(startupError);trusted(event);
      return exportPresentationDraft({attachments:chatAttachments,backend,showSaveDialog:options=>nativeDialog(event,parent=>dialog.showSaveDialog(parent,options)),writeFile:fs.promises.writeFile},params);
    }
    if(method==='workspace.presentation.draft.import'){
      await starting;if(startupError)throw new Error(startupError);trusted(event);
      const result=await importPresentationDraft({attachments:chatAttachments,backend,showOpenDialog:options=>nativeDialog(event,parent=>dialog.showOpenDialog(parent,options))},params);trusted(event);return result;
    }
    if(['workspace.presentation.proposals','workspace.presentation.proposal.get','workspace.presentation.proposal.resolve'].includes(method)){
      if(!params||Object.keys(params).some(key=>!['id','revision','proposalId','approved','expectedRevision','selectedIndexes'].includes(key))||typeof params.id!=='string'||typeof params.revision!=='string'||!/^[a-f0-9]{64}$/.test(params.revision)||JSON.stringify(params).length>32000)throw new Error('PPTX 제안의 원본 버전을 확인해주세요.');
      const source=chatAttachments.metadata(params.id);if(!/\.pptx$/i.test(source.name))throw new Error('PPTX 첨부를 선택해주세요.');
      await starting;if(startupError)throw new Error(startupError);trusted(event);
      const {id,...data}=params;const result=await backend.request(method.replace('workspace.presentation.','workspace.runtime.presentation.'),{...data,attachmentId:id});trusted(event);return result;
    }
    if(method==='workspace.presentation.draft.get'||method==='workspace.presentation.draft.save'||method==='workspace.presentation.draft.list'){
      if(!params||Object.keys(params).some(key=>!['id','revision','expectedRevision','edits','slideIndex','slideOrder','deletedSlides','unsaved','cursor','requestId'].includes(key))||typeof params.id!=='string'||typeof params.revision!=='string'||!/^[a-f0-9]{64}$/.test(params.revision)||JSON.stringify(params).length>2000000)throw new Error('PPTX 초안의 원본과 한도를 확인해주세요.');
      const source=chatAttachments.metadata(params.id);if(!/\.pptx$/i.test(source.name))throw new Error('PPTX 첨부를 선택해주세요.');
      await starting;if(startupError)throw new Error(startupError);trusted(event);
      const {id,...data}=params;const result=await backend.request(method.replace('workspace.presentation.','workspace.runtime.presentation.'),{...data,attachmentId:id});trusted(event);return result;
    }
    if(method==='workspace.pdfText.read'){
      if(!params||Array.isArray(params)||Object.keys(params).some(key=>!['id','revision','pageIndex','offset'].includes(key))||typeof params.id!=='string'||params.pageIndex!==undefined&&(!Number.isSafeInteger(params.pageIndex)||params.pageIndex<1||params.pageIndex>200)||params.offset!==undefined&&(!Number.isSafeInteger(params.offset)||params.offset<0||params.offset>200000)||params.revision!==undefined&&(typeof params.revision!=='string'||!/^[a-f0-9]{64}$/.test(params.revision)))throw new Error('PDF 첨부·페이지·읽기 위치·원본 버전을 확인해주세요.');
      const source=chatAttachments.metadata(params.id);if(!/\.pdf$/i.test(source.name))throw new Error('등록된 PDF를 선택해주세요.');
      await starting;if(startupError)throw new Error(startupError);trusted(event);
      const {id,...selection}=params,result=await backend.request('workspace.runtime.pdfText.read',{...selection,path:source.path});trusted(event);
      if(chatAttachments.metadata(id).path!==source.path)throw new Error('PDF 첨부 연결이 변경됐습니다. 다시 열어주세요.');return result;
    }
    if(method==='workspace.officeText.read'){
      if(!params||Array.isArray(params)||Object.keys(params).some(key=>!['id','revision','part','offset'].includes(key))||typeof params.id!=='string'||params.part!==undefined&&!['body','footnotes','endnotes','headers','footers','comments'].includes(params.part)||params.offset!==undefined&&(!Number.isSafeInteger(params.offset)||params.offset<0||params.offset>2000000)||params.revision!==undefined&&(typeof params.revision!=='string'||!/^[a-f0-9]{64}$/.test(params.revision)))throw new Error('DOCX 첨부·부분·읽기 위치·원본 버전을 확인해주세요.');
      const source=chatAttachments.metadata(params.id);if(!/\.docx$/i.test(source.name))throw new Error('등록된 DOCX를 선택해주세요.');
      await starting;if(startupError)throw new Error(startupError);trusted(event);
      const {id,...selection}=params,result=await backend.request('workspace.runtime.officeText.read',{...selection,path:source.path});trusted(event);
      if(chatAttachments.metadata(id).path!==source.path)throw new Error('DOCX 첨부 연결이 변경됐습니다. 미리보기를 다시 열어주세요.');return result;
    }
    if(method==='workspace.officeEdit.read'){
      if(!params||Array.isArray(params)||Object.keys(params).some(key=>!['id','revision','offset'].includes(key))||typeof params.id!=='string')throw new Error('DOCX 편집 첨부·구간을 확인해주세요.');
      const source=chatAttachments.metadata(params.id);if(!/\.docx$/i.test(source.name))throw new Error('등록된 DOCX를 선택해주세요.');
      await starting;if(startupError)throw new Error(startupError);trusted(event);
      const {id,...selection}=params,result=await backend.request('workspace.runtime.officeEdit.read',{...selection,path:source.path});trusted(event);
      if(chatAttachments.metadata(id).path!==source.path)throw new Error('DOCX 첨부 연결이 변경됐습니다.');return result;
    }
    if(['workspace.officeEdit.draft.get','workspace.officeEdit.draft.save','workspace.officeEdit.draft.list','workspace.officeEdit.draft.discard'].includes(method)){
      const allowed=method.endsWith('.get')?['id','revision']:method.endsWith('.list')?['id','revision','cursor']:method.endsWith('.discard')?['id','revision','expectedRevision','requestId']:['id','revision','expectedRevision','requestId','edits','offset','unsaved'];
      if(!params||Array.isArray(params)||Object.keys(params).some(key=>!allowed.includes(key))||typeof params.id!=='string')throw new Error('DOCX 초안 첨부와 저장 항목을 확인해주세요.');
      const source=chatAttachments.metadata(params.id);if(!/\.docx$/i.test(source.name))throw new Error('등록된 DOCX를 선택해주세요.');
      await starting;if(startupError)throw new Error(startupError);trusted(event);
      const {id,...data}=params,result=await backend.request(method.replace('workspace.officeEdit.','workspace.runtime.officeEdit.'),{...data,attachmentId:id});trusted(event);return result;
    }
    if(method==='workspace.officeEdit.download'){
      await starting;if(startupError)throw new Error(startupError);trusted(event);
      return exportOfficeText({attachments:chatAttachments,backend,showSaveDialog:options=>nativeDialog(event,parent=>dialog.showSaveDialog(parent,options)),active:()=>!closing&&!event.sender.isDestroyed()},params);
    }
    if(['workspace.officeEdit.proposals','workspace.officeEdit.proposal.get','workspace.officeEdit.proposal.resolve'].includes(method)){
      const allowed=method.endsWith('.resolve')?['id','revision','proposalId','approved','expectedRevision','selectedIndexes']:method.endsWith('.get')?['id','revision','proposalId']:['id','revision'];
      if(!params||Array.isArray(params)||Object.keys(params).some(key=>!allowed.includes(key))||typeof params.id!=='string')throw new Error('DOCX 편집 제안 요청을 확인해주세요.');
      const source=chatAttachments.metadata(params.id);if(!/\.docx$/i.test(source.name))throw new Error('등록된 DOCX를 선택해주세요.');
      await starting;if(startupError)throw new Error(startupError);trusted(event);
      const {id,...data}=params,result=await backend.request(method.replace('workspace.officeEdit.','workspace.runtime.officeEdit.'),{...data,attachmentId:id});trusted(event);return result;
    }
    if(method==='workspace.officeEdit.review'){
      if(!params||Array.isArray(params)||Object.keys(params).some(key=>!['id','revision','edits'].includes(key))||typeof params.id!=='string'||JSON.stringify(params).length>2000000)throw new Error('DOCX 검토 원본·편집 한도를 확인해주세요.');
      const source=chatAttachments.metadata(params.id);if(!/\.docx$/i.test(source.name))throw new Error('등록된 DOCX를 선택해주세요.');
      await starting;if(startupError)throw new Error(startupError);trusted(event);
      const {id,...data}=params,result=await backend.request('workspace.runtime.officeEdit.review',{...data,path:source.path});trusted(event);
      if(chatAttachments.metadata(id).path!==source.path)throw new Error('DOCX 검토 중 첨부 연결이 변경됐습니다.');return result;
    }
    if(method==='workspace.presentation.read'){
      if(!params||Object.keys(params).some(key=>!['id','revision','slideIndex'].includes(key))||typeof params.id!=='string'||params.revision!==undefined&&(typeof params.revision!=='string'||!/^[a-f0-9]{64}$/.test(params.revision))||params.slideIndex!==undefined&&(!Number.isSafeInteger(params.slideIndex)||params.slideIndex<1||params.slideIndex>200))throw new Error('PPTX 첨부·원본 버전·슬라이드를 확인해주세요.');
      const source=chatAttachments.metadata(params.id);if(!/\.pptx$/i.test(source.name))throw new Error('PPTX 첨부를 선택해주세요.');
      await starting;if(startupError)throw new Error(startupError);trusted(event);
      const result=await backend.request('workspace.runtime.presentation.read',{path:source.path,...(params.revision!==undefined?{revision:params.revision}:{}),...(params.slideIndex!==undefined?{slideIndex:params.slideIndex}:{})});trusted(event);return result;
    }
    if(method==='workspace.presentation.download'){
      await starting;if(startupError)throw new Error(startupError);trusted(event);
      return exportPresentation({attachments:chatAttachments,backend,showSaveDialog:options=>nativeDialog(event,parent=>dialog.showSaveDialog(parent,options)),writeFile:fs.promises.writeFile},params);
    }
    if(method==='workspace.spreadsheet.draft.export'){
      await starting;if(startupError)throw new Error(startupError);trusted(event);
      return exportSpreadsheetDraft({attachments:chatAttachments,backend,showSaveDialog:options=>nativeDialog(event,parent=>dialog.showSaveDialog(parent,options)),writeFile:fs.promises.writeFile},params);
    }
    if(method==='workspace.spreadsheet.draft.import'){
      await starting;if(startupError)throw new Error(startupError);trusted(event);
      const result=await importSpreadsheetDraft({attachments:chatAttachments,backend,showOpenDialog:options=>nativeDialog(event,parent=>dialog.showOpenDialog(parent,options))},params);trusted(event);return result;
    }
    if(method==='workspace.spreadsheet.draft.get'||method==='workspace.spreadsheet.draft.save'||method==='workspace.spreadsheet.draft.list'){
      if(!params||Object.keys(params).some(key=>!['id','revision','expectedRevision','edits','unsaved','view','cursor'].includes(key))||typeof params.id!=='string'||typeof params.revision!=='string'||!/^[a-f0-9]{64}$/.test(params.revision))throw new Error('초안의 스프레드시트 원본을 확인해주세요.');
      const source=chatAttachments.metadata(params.id);if(!/\.xlsx$/i.test(source.name))throw new Error('XLSX 첨부 파일을 선택해주세요.');
      if(method.endsWith('.save')&&(!Array.isArray(params.edits)||params.edits.length>5000||JSON.stringify(params).length>2000000))throw new Error('초안의 셀 수·크기를 확인해주세요.');
      await starting;if(startupError)throw new Error(startupError);trusted(event);
      const {id,...data}=params;const result=await backend.request(method.replace('workspace.spreadsheet.','workspace.runtime.spreadsheet.'),{...data,attachmentId:id});trusted(event);return result;
    }
    if(method==='workspace.spreadsheet.download'){
      await starting;if(startupError)throw new Error(startupError);trusted(event);
      return exportSpreadsheet({attachments:chatAttachments,backend,showSaveDialog:options=>nativeDialog(event,parent=>dialog.showSaveDialog(parent,options)),writeFile:fs.promises.writeFile},params);
    }
    if(method==='workspace.spreadsheet.read'){
      if(!params||Object.keys(params).some(key=>!['id','sheet','revision','startRow','startColumn'].includes(key))||typeof params.id!=='string'||params.startRow!==undefined&&(!Number.isSafeInteger(params.startRow)||params.startRow<1||params.startRow>1048576)||params.startColumn!==undefined&&(!Number.isSafeInteger(params.startColumn)||params.startColumn<1||params.startColumn>16384))throw new Error('미리볼 스프레드시트와 시작 셀을 확인해주세요.');
      const source=chatAttachments.metadata(params.id);if(!/\.xlsx$/i.test(source.name))throw new Error('XLSX 첨부 파일을 선택해주세요.');
      await starting;if(startupError)throw new Error(startupError);trusted(event);
      const result=await backend.request('workspace.runtime.spreadsheet.read',{path:source.path,sheet:params.sheet,revision:params.revision,...(params.startRow!==undefined?{startRow:params.startRow}:{}),...(params.startColumn!==undefined?{startColumn:params.startColumn}:{})});
      trusted(event);return result;
    }
    if(method==='workspace.terminalHistory.list'||method==='workspace.terminalHistory.read')return (terminalHistory??=new WorkspaceTerminalHistory(app)).request(method.endsWith('.list')?'list':'read',params||{});
    if(method==='workspace.terminalHistory.document'){
      if(typeof params?.conversationId!=='string'||!params.conversationId||params.conversationId.length>100)throw new Error('기록을 보관할 대화를 선택해주세요.');
      const source=await (terminalHistory??=new WorkspaceTerminalHistory(app)).request('read',{id:params.id,revision:params.revision});
      trusted(event);await starting;if(startupError)throw new Error(startupError);
      return backend.request('workspace.runtime.terminal.document',{conversationId:params.conversationId,source});
    }
    if(method==='workspace.rules.list')return (commandRules??=new WorkspaceCommandRules(app)).list();
    if(method==='workspace.rules.history')return (commandRules??=new WorkspaceCommandRules(app)).history().slice().reverse();
    if(method==='workspace.rules.reload'){
      if(commandRulesSaving||commandRulesReloading)throw new Error('명령 규칙을 저장하거나 새 연결을 준비 중입니다.');
      commandRulesReloading=true;
      try{
      if(typeof params?.revision!=='string'||!/^[a-f0-9]{64}$/.test(params.revision))throw new Error('적용할 규칙 목록을 다시 확인해주세요.');
      workspaceRuntime.assertAuthIdle();
      const manager=commandRules??=new WorkspaceCommandRules(app),before=manager.managed();
      if(before.revision!==params.revision)throw new Error('명령 규칙이 변경됐습니다. 목록을 다시 확인해주세요.');
      const result=await nativeDialog(event,parent=>dialog.showMessageBox(parent,{type:'warning',title:'저장된 명령 규칙 적용',message:'유휴 실행 연결을 새로 준비할까요?',detail:'이 앱이 소유한 Codex 실행 서버만 종료하고 새로 연결합니다. 저장된 영구 명령 규칙은 새 연결에서 읽습니다. 프로젝트·대화·구독 인증·앱 창·내장 브라우저는 유지합니다. 실제 유효 정책과 명령별 적용 결과를 검사하는 동작은 아닙니다.',buttons:['취소','새 연결 준비'],defaultId:0,cancelId:0,noLink:true}));
      if(result.response!==1)return {canceled:true};
      trusted(event);
      if(commandRulesSaving||manager.managed().revision!==before.revision)throw new Error('확인하는 동안 규칙이 변경됐습니다. 목록을 다시 확인해주세요.');
      return await workspaceRuntime.reloadCommandRules();
      }finally{commandRulesReloading=false;}
    }
    if(method==='workspace.rules.save'){
      if(commandRulesSaving||commandRulesReloading)throw new Error('다른 명령 규칙을 저장하거나 새 연결을 준비 중입니다.');
      commandRulesSaving=true;
      try{
        const manager=commandRules??=new WorkspaceCommandRules(app),prepared=manager.prepare(params);
        const allows=prepared.rules.filter(rule=>rule.decision==='allow').length;
        const result=await nativeDialog(event,parent=>dialog.showMessageBox(parent,{type:'warning',title:'영구 명령 규칙 저장',message:'사용자 공통 명령 규칙 '+prepared.rules.length+'개를 저장할까요?',detail:'확인 없이 샌드박스 밖 실행을 허용하는 규칙: '+allows+'개. 같은 Codex 설정을 사용하는 다른 앱/CLI에도 적용될 수 있습니다. 다른 규칙 파일은 유지하며 겹치는 규칙은 더 제한적인 결정이 우선합니다. 실행 중 연결에는 즉시 반영되지 않을 수 있어 새 실행 연결이 필요합니다.',buttons:['취소','규칙 저장'],defaultId:0,cancelId:0,noLink:true}));
        if(result.response!==1)return {saved:false,canceled:true};
        trusted(event);return await manager.save(prepared);
      }finally{commandRulesSaving=false;}
    }
    if(method==='workspace.vault.list')return workspaceVault.list();
    if(method==='workspace.vault.team-audit.status')return vaultAuditOutbox.summary();
    if(method==='workspace.vault.team-audit.retry'){
      await starting;if(startupError)throw new Error(startupError);trusted(event);
      const result=await vaultAuditOutbox.recover(backend);return {...result,...await vaultAuditOutbox.summary()};
    }
    if(method==='workspace.external_action.execute'){
      const item=await backend.request('workspace.external_action.get',{id:params?.id});
      if(item.status!=='approved')return item;
      if(item.revision!==params.expectedRevision||item.executionMode!=='mcp'||!item.payload.execution)throw new Error('검토한 최신 MCP 실행 초안을 다시 열어주세요.');
      const draft=item.payload,plan=draft.execution;
      const prepared=await workspaceRuntime.prepareExternalAction(item);
      const result=await nativeDialog(event,parent=>dialog.showMessageBox(parent,{type:'warning',title:'외부 작업 한 번 실행',message:draft.title+' · 실제 외부 도구를 실행할까요?',detail:['서비스: '+draft.service,'계정 표시: '+draft.account,'대상 설명: '+draft.destination,...(draft.kind==='purchase'?['확인할 총액: '+draft.amount+' '+draft.currency]:[]),'실제 실행: '+plan.server+' / '+plan.tool,'실제 인수:\n'+JSON.stringify(plan.arguments,null,2),'표시 설명과 실제 인수의 수신자·본문·금액이 일치하는지 확인하세요. 해당 MCP 연결의 실제 인증 계정을 사용합니다. 전송·게시·구매 등 외부 효과가 발생할 수 있고 중단/앱 종료로 되돌릴 수 없습니다. 응답 유실 시 자동 재전송하지 않습니다.'].join('\n\n'),buttons:['취소','검토한 인수로 한 번 실행'],defaultId:0,cancelId:0,noLink:true}));
      if(result.response!==1)return {canceled:true};
      trusted(event);return workspaceRuntime.executeExternalAction(item,prepared);
    }
    if(method==='workspace.external_action.resolve'){
      if(!['approved','canceled','completed','unknown'].includes(params?.decision))throw new Error('외부 작업의 검토 결과를 확인해주세요.');
      if(params.decision==='approved'||params.decision==='completed'){
        const item=await backend.request('workspace.external_action.get',{id:params.id});
        if(item?.status===params.decision)return backend.request(method,params);
        if(!item||item.revision!==params.expectedRevision)throw new Error('최신 외부 작업 초안을 다시 열어주세요.');
        const draft=item.payload,approved=params.decision==='approved';
        const result=await nativeDialog(event,parent=>dialog.showMessageBox(parent,{type:'question',title:approved?'외부 작업 초안 검토':'사용자 직접 처리 결과',message:approved?'이 내용의 검토를 완료할까요?':'대상 서비스에서 직접 처리한 결과를 기록할까요?',detail:[draft.title,'서비스: '+draft.service,'계정: '+draft.account,'대상: '+draft.destination,...(draft.kind==='purchase'?['총액: '+draft.amount+' '+draft.currency]:[]),draft.body,approved?'승인은 검토 기록만 남깁니다. 전송·게시·구매를 실행하지 않습니다.':'이 기록은 사용자 보고이며 서비스 실행 결과를 독립 확인한 증거가 아닙니다.'].join('\n\n'),buttons:['취소',approved?'검토 완료':'직접 처리 완료 기록'],defaultId:0,cancelId:0,noLink:true}));
        if(result.response!==1)return {canceled:true};
        trusted(event);
      }
      return backend.request(method,params);
    }
    if(method==='workspace.vault.lock.recover'){
      const store=['team-audit','team-audit-recovery'].includes(params?.target)?vaultAuditOutbox:workspaceVault;
      const prepared=store.lockRecovery(params?.target);
      if(!prepared.lock)return {recovered:false,missing:true};
      const result=await nativeDialog(event,parent=>dialog.showMessageBox(parent,{type:'warning',title:'저장소 잠금 복구',message:'다른 앱과 이전 버전을 모두 종료했나요?',detail:'현재 앱을 제외하고 이 저장소를 사용하는 모든 앱을 종료한 경우에만 계속하세요. 소유자를 확인할 수 없는 구형 잠금은 다른 앱의 사용 여부를 판별할 수 없습니다. 잠금 파일은 복구용 이름으로 보존하며 비밀 값과 사용 기록은 변경하지 않습니다.',buttons:['취소','다른 앱 종료 확인 · 잠금 복구'],defaultId:0,cancelId:0,noLink:true}));
      if(result.response!==1)return {recovered:false,canceled:true};
      trusted(event);return store.recoverLock(prepared.target,prepared.lock.fingerprint);
    }
    if(['workspace.vault.save','workspace.vault.scope'].includes(method)){
      const prepared=vaultScopeParams(params,workspaceVault),previous=prepared.id?workspaceVault.list().items.find(item=>item.id===prepared.id):null;
      prepared.allowedTeams=workspaceVault.teamPolicy(prepared.allowedTeams??previous?.allowedTeams??[]);
      const grants=prepared.allowedTeams.flatMap(item=>item.roles.filter(role=>!previous?.allowedTeams?.find(team=>team.teamId===item.teamId)?.roles.includes(role)).map(role=>({teamId:item.teamId,role})));
      if(grants.length){const teams=await backend.request('workspace.team.list');if(grants.some(grant=>!teams.some(team=>team.id===grant.teamId)))throw new Error('새로 허용할 팀을 현재 목록에서 확인해주세요.');const answer=await nativeDialog(event,parent=>dialog.showMessageBox(parent,{type:'warning',title:'팀 요청의 비밀 사용 범위 허용',message:'선택한 팀 역할의 요청에서 이 비밀 항목을 사용하도록 허용할까요?',detail:grants.map(grant=>(teams.find(team=>team.id===grant.teamId)?.name||grant.teamId)+' · '+(grant.role==='admin'?'관리자':'멤버')).join('\n')+'\n비밀 원문/목록은 팀에 공개하지 않습니다. 사이트·작업 범위와 로컬 소유자의 매 사용 승인은 계속 필요합니다. 해당 역할의 이후 유효한 요청에도 적용됩니다.',buttons:['취소','이 팀/역할 범위로 저장'],defaultId:0,cancelId:0,noLink:true}));if(answer.response!==1)return {canceled:true};trusted(event);}
      return method==='workspace.vault.save'?workspaceVault.save(prepared):workspaceVault.scope(prepared);
    }
    if(method==='workspace.vault.delete')return workspaceVault.delete(params?.id,params?.expectedRevision);
    if(method==='workspace.vault.history')return workspaceVault.history().slice(-100).reverse();
    if(method==='workspace.vault.use'){
      await starting;if(startupError)throw new Error(startupError);trusted(event);
      await vaultAuditOutbox.recover(backend);
      return vaultAuditOutbox.attempt(async auditDelivery=>{
      if(!['account','value','cardNumber','cardholder','expiry'].includes(params?.field)||typeof params.runId!=='string'||typeof params.workerId!=='string')throw new Error('비밀을 입력할 브라우저와 항목을 선택해주세요.');
      const metadata=workspaceVault.list(),item=metadata.items.find(item=>item.id===params.id);
      if(!metadata.available||!item||item.revision!==params.expectedRevision)throw new Error('저장소와 항목 버전을 다시 확인해주세요.');
      const auditId=await workspaceVault.beginUse(item,params.field,params.runId,params.workerId);let inputStarted=false,origin='',teamAuditScope=null;
      const teamAudit=async phase=>{if(!teamAuditScope)return true;const packet={...teamAuditScope,operationId:auditId,phase};auditDelivery.stage(packet);const result=await backend.request('workspace.runtime.team.vault.audit',packet);if(phase==='pending'&&result.tracked===false){auditDelivery.complete(auditId);teamAuditScope=null;return true;}if(result.tracked!==true||result.phase!==phase)throw new Error('비밀 사용의 팀 감사 기록을 확인하지 못했습니다.');if(!['pending','approved'].includes(phase))auditDelivery.complete(auditId);return true;};
      try{
      if(!workspaceVault.allowsTarget(item,params.runId,params.workerId,workspaceRuntime.vaultTurn(params.runId,params.workerId),workspaceRuntime.vaultMessage(params.runId,params.workerId)))throw new Error('현재 메시지/작업의 사용을 허용한 뒤 다시 시도해주세요. 임시 범위는 대상 변경·작업 종료·앱 재시작·15분 경과 시 만료됩니다.');
      const attempt=await workspaceRuntime.prepareVaultUse(params.runId,params.workerId,item.allowedTeams||[]),scopeCurrent=()=>{trusted(event);if(!attempt.current())throw new Error('비밀 사용 시도 이후 현재 요청이 변경됐습니다. 입력을 중단하고 처음부터 검토하세요.');};scopeCurrent();
      teamAuditScope=attempt.scope;await teamAudit('pending');scopeCurrent();
      const target=await embeddedBrowsers.vaultRequest(params.runId,params.workerId,'vault-target');origin=target.origin;
      const paymentField=['cardNumber','cardholder','expiry'].includes(params.field);
      if(paymentField&&(item.kind!=='payment'||!['text','tel'].includes(target.type)))throw new Error('결제 정보는 선택한 사이트의 텍스트/전화번호 형식 입력칸에만 입력할 수 있습니다.');
      if(!item.allowedOrigins.includes(target.origin)||params.field==='value'&&target.type!=='password'||params.field==='account'&&(item.kind!=='login'||!['text','email','tel'].includes(target.type)))throw new Error('허용된 사이트의 계정/비밀번호 입력칸을 선택해주세요.');
      const fieldName={account:'계정',value:'비밀 값',cardNumber:'카드 번호',cardholder:'카드 명의',expiry:'유효기간 (MM/YY)'}[params.field];
      const result=await nativeDialog(event,parent=>dialog.showMessageBox(parent,{type:'question',title:'비밀 항목 사용 확인',message:item.label+' · '+fieldName+' 입력',detail:'대상: '+target.origin+'\n현재 선택한 입력칸에 이번 한 번 입력합니다. 자동 제출하지 않습니다. 사이트가 입력 내용을 읽을 수 있습니다. 로그인·결제 제출은 별도 사용자 조작이며, 직접 절차를 마친 뒤 자동화를 재개하세요.'+(teamAuditScope?'\n팀 요청의 시도·로컬 소유자 승인·결과 단계는 팀 감사에 기록합니다. 비밀 이름/값/사이트 주소는 팀 기록에 넣지 않습니다.':''),buttons:['취소','이번 한 번 입력'],defaultId:0,cancelId:0,noLink:true}));
      if(result.response!==1){const records=await Promise.allSettled([workspaceVault.updateUse(auditId,'canceled',origin),teamAudit('canceled')]);return {inserted:false,canceled:true,auditSaved:records.every(item=>item.status==='fulfilled')};}
      scopeCurrent();
      await workspaceVault.updateUse(auditId,'approved',origin);
      await teamAudit('approved');
      let value=await workspaceVault.useValue(item.id,item.revision,target.origin,params.field,params.runId,params.workerId,()=>{scopeCurrent();return {turnId:workspaceRuntime.vaultTurn(params.runId,params.workerId),messageScope:workspaceRuntime.vaultMessage(params.runId,params.workerId)};},()=>workspaceRuntime.verifyVaultRequests(params.runId,params.workerId,item.allowedTeams||[]));
      try{
        trusted(event);
        const authority=await workspaceRuntime.verifyVaultRequests(params.runId,params.workerId,item.allowedTeams||[]);scopeCurrent();if(authority&&!authority())throw new Error('브라우저 입력 직전 작업이 변경됐습니다.');
        const currentVault=workspaceVault.list(),currentItem=currentVault.items.find(value=>value.id===item.id),expectedInputRevision=item.revision+(item.allowedTargets.some(target=>target.runId===params.runId&&target.workerId===params.workerId&&target.singleUse)?1:0);
        if(!currentVault.available||!currentItem||currentItem.revision!==expectedInputRevision)throw new Error('복호화 후 비밀 항목 또는 사용 범위가 변경됐습니다. 입력을 중단합니다. 일회성 허용은 소진됐을 수 있습니다.');
        if(!workspaceVault.allowsTarget(item,params.runId,params.workerId,workspaceRuntime.vaultTurn(params.runId,params.workerId),workspaceRuntime.vaultMessage(params.runId,params.workerId)))throw new Error('입력 직전 사용 범위가 만료됐습니다. 일회성 허용은 소진됐을 수 있으므로 목록을 확인해주세요.');
        inputStarted=true;const result=await embeddedBrowsers.vaultRequest(params.runId,params.workerId,'vault-fill',{target,field:params.field,value});
        if(result.inserted!==true)throw new Error('입력 결과를 확인하지 못했습니다.');
        value=null;const records=await Promise.allSettled([workspaceVault.updateUse(auditId,'inserted',origin),teamAudit('inserted')]);return {inserted:true,auditSaved:records.every(item=>item.status==='fulfilled')};
      }
      finally{value=null;}
      }catch(error){
        await Promise.allSettled([workspaceVault.updateUse(auditId,inputStarted?'unknown':'failed',origin),teamAudit(inputStarted?'unknown':'failed')]);
        if(inputStarted)throw new Error('비밀 입력 결과를 확인하지 못했습니다. 중복 입력하지 말고 브라우저를 직접 확인하세요.');
        throw error;
      }
      });
    }
    if(method==='workspace.message.send'){
      await starting;if(startupError)throw new Error(startupError);trusted(event);
      const attachments=chatAttachments.resolve(params?.attachments);
      if(attachments.length){
        const saved=await backend.request('workspace.composer.get',{conversationId:params?.conversationId}),budget={remaining:128*1024*1024,deadline:performance.now()+10000};
        for(const file of attachments){
          const reference=saved.draft?.attachments.find(item=>item.id===file.id);
          if(!reference?.fingerprint?.sha256)continue;
          if(file.name!==reference.name||file.size!==reference.size)throw new Error(file.name+' · 보관 이후 첨부 정보가 변경됐습니다. 다시 첨부해주세요.');
          const current=await artifactOutbox.fingerprint(file,budget);
          if(current.sha256!==reference.fingerprint.sha256||current.size!==reference.fingerprint.size)throw new Error(file.name+' · 보관 이후 파일 내용이 변경됐습니다. 다시 첨부해주세요.');
        }
      }
      trusted(event);params={...params,attachments};
    }
    if (['run.start', 'run.message'].includes(method)) params = { ...params, attachments: chatAttachments.resolve(params?.attachments) };
    if(method==='workspace.skill.demonstration')params={...params,materials:chatAttachments.resolve(params?.materials)};
    await starting;
    if (startupError) throw new Error(startupError);
    if(method==='workspace.agent.delete')workspaceRuntime.assertAgentIdle(params?.id);
    if(method==='workspace.webhook.status')return workspaceWebhooks.status();
    if(method==='workspace.webhook.start')return workspaceWebhooks.start(params?.port);
    if(method==='workspace.webhook.stop')return workspaceWebhooks.stop();
    if(method==='workspace.routine.delete'){
      const result=await backend.request(method,params);
      try{await workspaceWebhookSignatures.cleanup(params?.id);}catch{publishRoom('room:event',{type:'workspace.error',message:'루틴은 삭제했지만 서명 수신 설정 정리를 확인하지 못했습니다. 이전 인증 키는 사용할 수 없습니다.'});}
      return result;
    }
    if(method.startsWith('workspace.webhook.signer.')){
      trusted(event);if(!params||Object.keys(params).some(key=>!['id','expectedRevision','token','events','repositories'].includes(key)))throw new Error('서명 수신 설정 항목을 확인해주세요.');
      if(method==='workspace.webhook.signer.status')return workspaceWebhookSignatures.status(params.id);
      if(method==='workspace.webhook.signer.save')return workspaceWebhookSignatures.save(params);
      return workspaceWebhookSignatures.remove(params);
    }
    if(method==='workspace.template.download')return exportTemplate({backend,showSaveDialog:options=>nativeDialog(event,parent=>dialog.showSaveDialog(parent,options)),writeFile:fs.promises.writeFile},params?.id);
    if(method==='workspace.document.download')return exportDocument({backend,showSaveDialog:options=>nativeDialog(event,parent=>dialog.showSaveDialog(parent,options)),writeFile:fs.promises.writeFile},params);
    if(method==='workspace.file.download')return downloadAttachment({attachments:chatAttachments,showSaveDialog:options=>nativeDialog(event,parent=>dialog.showSaveDialog(parent,options)),copyFile:fs.promises.copyFile},params?.id);
    if(method==='workspace.table.download')return exportTable({attachments:chatAttachments,showSaveDialog:options=>nativeDialog(event,parent=>dialog.showSaveDialog(parent,options)),writeFile:fs.promises.writeFile},params);
    if(method==='workspace.audio.inspect')return audioAnalysis.inspect(event.sender,chatAttachments,params);
    if(method==='workspace.audio.cancel'){if(Object.keys(params).some(key=>key!=='analysisId'))throw new Error('취소할 오디오 분석 식별자만 지정해주세요.');return audioAnalysis.cancel(event.sender,params.analysisId);}
    if(method==='workspace.audio.download')return audioAnalysis.download(event.sender,{attachments:chatAttachments,showSaveDialog:options=>nativeDialog(event,parent=>dialog.showSaveDialog(parent,options)),writeFile:writeAudioCopy},params);
    if(method==='workspace.video.cancel'){if(Object.keys(params).some(key=>key!=='jobId'))throw new Error('취소할 영상 요청 식별자만 지정해주세요.');return workspaceVideoEdits.cancel(event.sender,params.jobId);}
    if(method==='workspace.video.inspect'||method==='workspace.video.download'){
      if(Object.hasOwn(params,'action'))throw new Error('영상 처리 동작은 호출 메서드로 지정해주세요.');
      return workspaceVideoEdits.run(event.sender,{...params,action:method==='workspace.video.inspect'?'inspect':'trim'},{attachments:chatAttachments,showSaveDialog:options=>nativeDialog(event,parent=>dialog.showSaveDialog(parent,options))});
    }
    if(method==='workspace.provider.status')return workspaceRuntime.status();
    if(method==='workspace.provider.models')return workspaceRuntime.models();
    if(method==='workspace.mcp.list')return workspaceRuntime.mcpServers(params);
    if(method==='workspace.mcp.config.list')return workspaceMcpConfig.list(await workspaceRuntime.server());
    if(method==='workspace.mcp.config.save'){
      if(workspaceRuntime.externalExecutions.size||workspaceRuntime.mcpConfigurationChanging)throw new Error('외부 도구 실행이나 다른 연결 설정 저장이 끝난 뒤 변경해주세요.');
      workspaceRuntime.mcpConfigurationChanging=true;
      try{
      const confirmation=await nativeDialog(event,parent=>dialog.showMessageBox(parent,{type:'question',title:'외부 도구 연결 설정 저장',message:String(params?.name||'연결')+' 설정을 저장할까요?',detail:'Codex 공통 사용자 설정에 반영되므로 다른 Codex 클라이언트에도 영향을 줄 수 있습니다. '+(params?.replaceTransport===true?'방식을 바꾸면 해당 연결 항목을 새 주소/프로그램/인수로 교체하고 사용 OFF로 저장합니다. 인증·환경·추가 옵션이 있는 연결은 방식 교체를 거절합니다.':'기존 인증·환경 설정은 유지합니다.')+' 사용을 켜면 해당 프로그램 실행/서버 연결이 발생할 수 있습니다.\n'+(params?.transport==='http'?String(params.url||'기존 주소 유지'):String(params?.command||'')),buttons:['취소','저장하고 다시 불러오기'],defaultId:0,cancelId:0,noLink:true}));
      if(confirmation.response!==1)return {saved:false};trusted(event);
      const result=await workspaceMcpConfig.save(await workspaceRuntime.server(),params);
      try{await workspaceRuntime.mcpReload();return {...result,reloadQueued:true};}catch{return {...result,reloadQueued:false};}
      }finally{workspaceRuntime.mcpConfigurationChanging=false;}
    }
    if(method==='workspace.mcp.reload')return workspaceRuntime.mcpReload();
    if(method==='workspace.mcp.login'){
      const result=await workspaceRuntime.mcpLogin(params?.name,{conversationId:params?.conversationId,agentId:params?.agentId});
      const url=new URL(result.authorizationUrl);if(url.protocol!=='https:'||url.username||url.password)throw new Error('허용되지 않은 인증 주소입니다.');
      try{await shell.openExternal(url.href);}catch{throw new Error('인증 안내를 열지 못했습니다. 기본 브라우저를 확인해주세요.');}return {started:true};
    }
    if(method==='workspace.provider.login'){
      const result=await workspaceRuntime.login(params||{});
      trusted(event);
      const url=result.type==='chatgptDeviceCode'?result.verificationUrl:result.authUrl;
      try{await shell.openExternal(externalUrl(url,['auth.openai.com','chatgpt.com','openai.com'],'허용되지 않은 로그인 주소입니다.'));}
      catch{throw new Error('로그인 안내를 열지 못했습니다. 계정 화면에서 안내 다시 열기 또는 로그인 취소를 선택해주세요.');}
      return {started:true,mode:result.type==='chatgptDeviceCode'?'device':'browser',...(result.type==='chatgptDeviceCode'?{userCode:result.userCode}:{})};
    }
    if(method==='workspace.provider.login.cancel')return workspaceRuntime.cancelLogin();
    if(method==='workspace.provider.recover'){
      workspaceRuntime.assertAuthIdle();
      const result=await nativeDialog(event,parent=>dialog.showMessageBox(parent,{type:'question',title:'인증 연결 복구',message:'이 앱의 인증 실행 연결을 다시 준비할까요?',detail:'이 앱이 소유한 유휴 Codex 실행 서버를 종료하고 다음 조회에서 새로 연결합니다. 진행 중인 로그인 안내는 더 이상 사용할 수 없습니다. 프로젝트·대화·저장된 구독 인증은 삭제하지 않으며 앱 창과 내장 브라우저는 종료하지 않습니다.',buttons:['취소','연결 복구'],defaultId:0,cancelId:0,noLink:true}));
      if(result.response!==1)return {recovered:false,canceled:true};
      trusted(event);return workspaceRuntime.recoverAuthConnection();
    }
    if(method==='workspace.provider.logout'){
      workspaceRuntime.assertAuthIdle();
      const account=await workspaceRuntime.status();
      if(account.loginPending)throw new Error('진행 중인 로그인을 먼저 취소해주세요.');
      if(!account.accountType)return {signedOut:true};
      const result=await nativeDialog(event,parent=>dialog.showMessageBox(parent,{type:'question',title:'구독 계정 연결 해제',message:(account.accountLabel||'현재 Codex 계정')+' 연결을 해제할까요?',detail:'Codex가 관리하는 공통 로그인 정보가 해제되어 같은 인증을 사용하는 다른 앱/CLI에도 영향을 줄 수 있습니다. 프로젝트·대화·에이전트 설정은 유지됩니다. 이후 다른 계정으로 대화를 재개하면 기존 대화 맥락이 해당 계정으로 전송될 수 있습니다.',buttons:['취소','연결 해제'],defaultId:0,cancelId:0,noLink:true}));
      if(result.response!==1)return {signedOut:false,canceled:true};
      trusted(event);return workspaceRuntime.logout(account.accountVersion);
    }
    if(method==='workspace.execution.stop')return workspaceRuntime.stop(params?.conversationId);
    if(method==='workspace.execution.list')return workspaceRuntime.executions();
    if(method==='workspace.approval.resolve')return workspaceRuntime.resolveApproval(params?.id,params);
    if(method==='workspace.approval.list')return workspaceRuntime.pendingApprovals();
    if(method==='workspace.approval.open'){
      const url=workspaceRuntime.elicitationUrl(params?.id);try{await shell.openExternal(url);}catch{throw new Error('웹 안내를 열지 못했습니다. 기본 브라우저를 확인해주세요.');}workspaceRuntime.markElicitationOpened(params?.id);return {opened:true};
    }
    if(method==='workspace.legacy.open'){setImmediate(()=>window.loadFile(path.join(__dirname,'../renderer/index.html')));return {};}
    if(method==='workspace.open'){setImmediate(()=>window.loadFile(path.join(__dirname,'../renderer/agent-workspace.html')));return {};}
    if(method==='workspace.link.open'){
      const url=new URL(params?.url);
      if(url.protocol!=='https:'||url.username||url.password)throw new Error('HTTPS 웹 주소만 열 수 있습니다.');
      await shell.openExternal(url.href);return {};
    }
    if (method === 'cli.setup-status') {
      agentRegistry ||= new AgentRegistry(app, findCodex);
      return {providers:agentRegistry.list().agents.filter(agent=>agent.installed&&agent.enabled&&agent.orchestration).map(agent=>({id:agent.id,name:agent.name,...agentRegistry.setupStatus(agent.id)}))};
    }
    if (['cli.connect', 'cli.status'].includes(method)) {
      if (method === 'cli.connect' && params?.executable) {
        const runs = await backend.request('run.list');
        if (runs.some(run => !['completed', 'failed', 'stopped'].includes(run.status))) throw new Error('작업을 마친 뒤 CLI 경로를 변경하세요.');
        agentRegistry.save({ id: 'codex', executable: params.executable });
      }
      return backend.request('terminal.configure', await orchestrator.capabilities(params?.refreshModels === true));
    }
    if (method === 'cli.login') {
      await terminals.create({ provider: agentRegistry.list().defaultProvider, cwd: app.getPath('home') }, agentRegistry);
      return {};
    }
    if (['mcp.status', 'mcp.reload'].includes(method)) return orchestrator.status();
    if (method === 'run.start' && params?.demo !== true) {
      agentRegistry ||= new AgentRegistry(app, findCodex);
      const registry = agentRegistry.list();
      const selected = registry.agents.find(agent => agent.id === registry.defaultProvider);
      if (!selected?.enabled || !selected.orchestration) throw new Error('기본 에이전트의 구조화 실행 어댑터를 사용할 수 없습니다. 실행 가능한 활성 에이전트를 선택하세요.');
      await backend.request('terminal.configure', await orchestrator.capabilities());
      params = { ...params, provider: registry.defaultProvider };
    }
    return backend.request(method, params);
  });
  ipcMain.handle('room:bootstrap', async event => {
    trusted(event); await starting;
    if (startupError) throw new Error(startupError);
    await backend.request('terminal.configure', await orchestrator.capabilities());
    const snapshot = await backend.request('runtime.handshake');
    const detectedCli = findCodex();
    const saved = snapshot.settings.executable;
    if (saved && (!fs.existsSync(saved) || !fs.statSync(saved).isFile())) snapshot.settings.executable = '';
    return { ...snapshot, detectedCli, version: app.getVersion() };
  });
  ipcMain.handle('room:detect-cli', event => {
    trusted(event);
    return { executable: findCodex() };
  });
  ipcMain.handle('room:agents', async (event, action, params = {}) => {
    trusted(event);
    agentRegistry ||= new AgentRegistry(app, findCodex);
    if (action === 'list') return agentRegistry.list();
    if (action === 'docs') {
      const agent = agentRegistry.get(params.id);
      if (!agent?.docs) throw new Error('이 에이전트의 설치 안내는 등록되지 않았습니다.');
      await shell.openExternal(externalUrl(agent.docs, ['code.claude.com', 'geminicli.com', 'docs.github.com', 'opencode.ai'], '허용되지 않은 안내 주소입니다.')); return;
    }
    if (!['save', 'add'].includes(action)) throw new Error('허용되지 않은 에이전트 작업입니다.');
    await starting;
    if (startupError) throw new Error(startupError);
    const runs = await backend.request('run.list');
    if (runs.some(run => !['completed', 'failed', 'stopped'].includes(run.status))) throw new Error('작업을 마친 뒤 에이전트 설정을 변경하세요.');
    const result = action === 'save' ? agentRegistry.save(params) : agentRegistry.add(params);
    await backend.request('terminal.configure', await orchestrator.capabilities());
    publishRoom('room:event',{type:'agents.changed'});
    return result;
  });
  ipcMain.handle('room:choose', async (event, kind) => {
    trusted(event);
    const result = await nativeDialog(event,owner=>dialog.showOpenDialog(owner, { properties: [kind === 'project' ? 'openDirectory' : 'openFile'], title: kind === 'project' ? '작업할 프로젝트' : 'CLI 실행 파일' }));
    if(kind==='project'&&!result.canceled&&result.filePaths[0]) {
      publishRoom('room:event',{type:'project.changed',root:result.filePaths[0]});
    }
    return result.canceled ? null : result.filePaths[0];
  });
  ipcMain.handle('room:appearance', (event, colors) => {
    trusted(event);
    if (!colors || !/^#[0-9a-f]{6}$/i.test(colors.background) || !/^#[0-9a-f]{6}$/i.test(colors.foreground)) throw new Error('올바르지 않은 테마 색상입니다.');
    window.setBackgroundColor(colors.background);
    if (process.platform === 'win32') window.setTitleBarOverlay({ color: colors.background, symbolColor: colors.foreground });
  });
  ipcMain.handle('room:open-login', async (event, raw) => {
    trusted(event);
    await shell.openExternal(externalUrl(raw, ['auth.openai.com', 'chatgpt.com', 'openai.com'], '허용되지 않은 로그인 주소입니다.'));
  });
  window = new BrowserWindow({ width: 1280, height: 800, minWidth: 1080, minHeight: 720, show: false,
    backgroundColor: '#211F1C', title: 'empty-room', autoHideMenuBar: true,
    icon: path.join(__dirname, '../../resources/app-icon.png'),
    titleBarStyle: 'hidden', titleBarOverlay: { color: '#1B1917', symbolColor: '#EEE8DF', height: 38 },
    webPreferences: { preload: path.join(__dirname, '../preload/index.cjs'), contextIsolation: true, nodeIntegration: false, sandbox: true, backgroundThrottling: false } });
  installMediaProtocol(window.webContents.session.protocol, chatAttachments);
  window.once('ready-to-show', () => {mainWindowReady=true;if(focusRequested)focusMainWindow();else window.show();});
  window.on('close', event => { if (!closing&&!windowCloseApproved) { event.preventDefault();requestWindowClose(); } });
  window.webContents.on('will-prevent-unload',event=>{if(ignoreUnload){event.preventDefault();return;}cancelWindowClose();publishRoom('room:event',{type:'workspace.error',message:'다른 편집 화면에 미저장 변경이 있어 종료하지 않았습니다. 해당 편집을 저장하거나 닫은 뒤 다시 종료해주세요.'});});
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.webContents.on('did-start-loading', () => {if (terminals.child) terminals.request('list').then(sessions => Promise.all(sessions.map(session => terminals.request('detach', { id: session.id })))).catch(() => {}); });
  window.webContents.on('did-finish-load',()=>{pageReloading=false;windowCloseApproved=false;ignoreUnload=false;});
  window.webContents.on('did-fail-load',()=>{pageReloading=false;windowCloseApproved=false;ignoreUnload=false;});
  window.removeMenu();
  if (!app.isPackaged) {
    window.webContents.on('before-input-event', (event, input) => {
      if (input.type === 'keyDown' && (input.control || input.meta) && !input.alt && input.key.toLowerCase() === 'r') {
        if (terminalFocused && !input.shift) return;
        event.preventDefault();
        requestWindowClose('reload');
      }
    });
  }
  window.webContents.on('will-navigate', event => event.preventDefault());
  window.loadFile(path.join(__dirname, '../renderer/agent-workspace.html'));
});
app.on('window-all-closed', () => app.quit());
app.on('before-quit', event => {
  if (shutdownComplete) return;
  event.preventDefault();
  if (closing) return;
  if(window&&!window.isDestroyed()){requestWindowClose();return;}
  closing = true;
  audioAnalysis?.close();
  workspaceSpeechWav?.close();
  (async () => {
    const failures = [];
    for (const stop of [() => workspaceVideoEdits?.close(), () => workspaceRemote?.stop(), () => workspaceRemoteUploadBridge?workspaceRemoteUploadBridge.close():workspaceRemoteUploads?.close(), () => workspaceWebhooks?.stop(), () => workspaceWebhookSignatures?.flush(), () => workspaceSpeech?.close(), () => vaultAuditOutbox?.close(), () => workspaceRuntime?.close(), () => embeddedBrowsers?.close(), () => orchestrator?.close({ terminate: false }), () => terminals?.close(), () => backend?.close()]) {
      try { await stop(); } catch (error) { failures.push(error.message); }
    }
    if (failures.length) console.error('앱 종료 정리 실패:', failures.join('\n'));
  })().finally(() => { shutdownComplete = true; app.quit(); });
});
