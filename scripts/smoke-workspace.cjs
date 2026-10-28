const {_electron:electron}=require('playwright');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');

async function main(){
  const root=path.resolve(__dirname,'..'),data=fs.mkdtempSync(path.join(os.tmpdir(),'empty-room-packaged-workspace-'));
  const executablePath=path.join(root,'dist/win-unpacked/empty-room.exe');
  const env={...process.env,EMPTY_ROOM_PYTHON:path.join(data,'python-must-not-run.exe')};delete env.ELECTRON_RUN_AS_NODE;
  let app,page;const errors=[];
  async function launch(){
    app=await electron.launch({executablePath,args:['--user-data-dir='+data],env,timeout:30000});
    page=await app.firstWindow();page.on('pageerror',error=>errors.push(error.message));
    page.setDefaultTimeout(10000);
    await page.waitForSelector('#agents-manage');
    await page.waitForFunction(()=>typeof window.markdownit==='function'&&document.querySelector('#new-chat svg'),null,{timeout:10000});
    await page.evaluate(()=>window.room.request('workspace.snapshot'));
  }
  const rpc=(method,params={})=>page.evaluate(({method,params})=>window.room.request(method,params),{method,params});
  try{
    await launch();
    const nativePty=await app.evaluate(({app})=>new Promise((resolve,reject)=>{
      const pty=process.getBuiltinModule('module').createRequire(app.getAppPath()+'/package.json')('node-pty');
      let output='';const marker='EMPTY_ROOM_PACKAGED_PTY_OK';
      const child=pty.spawn(process.env.ComSpec,['/d','/q','/c','echo '+marker],{cwd:app.getPath('temp'),cols:80,rows:24,env:process.env,useConpty:true});
      const timer=setTimeout(()=>{child.kill();reject(new Error('Packaged PTY output timed out'));},10000);
      child.onData(data=>output+=data);child.onExit(({exitCode})=>{clearTimeout(timer);resolve(exitCode===0&&output.includes(marker));});
    }));
    assert.equal(nativePty,true);
    assert.equal((await rpc('workspace.snapshot')).agents.length,0);
    const agent=await rpc('workspace.agent.save',{name:'배포 검증 담당',instructions:'검증 전용 · 실행하지 않습니다.'});
    const chat=await rpc('workspace.conversation.create',{members:[agent.id]});
    const document=await rpc('workspace.document.save',{conversationId:chat.id,title:'배포 문서',body:'동봉 백엔드 원문'});
    const monthly={day:'last',time:'09:00',timeZone:'Asia/Seoul',excludeDates:['2026-12-31']};
    const routine=await rpc('workspace.routine.save',{conversationId:chat.id,title:'배포 예약',instructions:'검증 전용',monthly,enabled:false});
    await page.locator('#documents-open').click();
    await page.locator('#documents-dialog .document-row').filter({hasText:'배포 문서'}).click();
    await page.locator('#document-body').fill('패키징 후 UI에서 저장한 본문');
    await page.locator('#document-save').click();
    await page.waitForFunction(()=>document.getElementById('document-status').textContent.includes('버전 2'));
    await page.locator('#documents-dialog').getByRole('button',{name:'닫기',exact:true}).click();
    const template=await rpc('workspace.template.save',{sourceAgentId:agent.id,name:'배포 양식'});
    const output=path.join(data,'exported-template.json');
    await app.evaluate(({dialog},filePath)=>{dialog.showSaveDialog=async()=>({canceled:false,filePath});},output);
    await page.locator('#agents-manage').click();
    await page.locator('#agents-dialog').getByRole('combobox',{name:'관리 대상',exact:true}).selectOption('templates');
    await page.locator('#agents-dialog .routine-row').filter({hasText:'배포 양식'}).getByRole('button',{name:'내보내기',exact:true}).click();
    await page.locator('#template-export-download').click();
    await page.waitForFunction(()=>document.querySelector('[aria-label="템플릿 가져오기·내보내기"]').textContent.includes('JSON 파일을 저장했습니다.'));
    const bundle=JSON.parse(fs.readFileSync(output,'utf8'));
    assert.equal(bundle.template.name,'배포 양식');assert.equal(bundle.template.settings.projectRoot,undefined);
    assert.equal(bundle.template.settings.requestPermissions,undefined);
    const imported=await rpc('workspace.template.import',{content:JSON.stringify(bundle),operationId:'packaged-import'});
    assert.notEqual(imported.id,template.id);
    const presets=await rpc('workspace.template.builtins');assert.equal(presets.length,2);
    await rpc('workspace.agent.delete',{id:agent.id});
    assert.equal((await rpc('workspace.conversation.get',{id:chat.id})).archived,true);
    await rpc('workspace.agent.restore',{id:agent.id});
    await app.close();app=null;
    await launch();
    const restored=await rpc('workspace.document.get',{id:document.id});
    assert.equal(restored.body,'패키징 후 UI에서 저장한 본문');assert.equal(restored.revision,2);
    const routines=await rpc('workspace.routine.list');
    assert.deepEqual(routines.find(item=>item.id===routine.id).monthly,monthly);assert.equal(routines[0].enabled,false);
    assert.equal((await rpc('workspace.template.list')).length,2);
    assert.equal((await rpc('workspace.conversation.get',{id:chat.id})).archived,true);
    assert.equal((await rpc('workspace.snapshot')).agents[0].deletedAt,undefined);
    fs.mkdirSync(path.join(root,'test-results'),{recursive:true});
    await page.screenshot({path:path.join(root,'test-results/workspace-packaged.png'),fullPage:true});
    assert.deepEqual(errors,[]);
    console.log('Packaged workspace passed: bundled Python without a system fallback, document UI/revision, timezone/exclusions, native export route with injected chooser, import, deletion/restore, restart persistence, renderer errors. No model inference.');
  }catch(error){
    console.error('Packaged renderer errors:',errors);
    if(page&&!page.isClosed()){
      console.error('Packaged document dialog:',await page.locator('#documents-dialog').innerText().catch(()=>'(unavailable)'));
      fs.mkdirSync(path.join(root,'test-results'),{recursive:true});
      await page.screenshot({path:path.join(root,'test-results/workspace-packaged-failure.png'),fullPage:true}).catch(()=>{});
    }
    throw error;
  }finally{if(app)await app.close();}
}
main().catch(error=>{console.error(error);process.exitCode=1;});
