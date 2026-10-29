(() => {
  window.WorkspaceSpreadsheetPreview=({id,name})=>{
    const root=document.createElement('section'),label=document.createElement('label'),select=document.createElement('select'),status=document.createElement('p'),error=document.createElement('p'),body=document.createElement('div');
    label.textContent='시트';label.append(select);status.className='field-help';status.setAttribute('role','status');error.className='form-error';error.setAttribute('role','alert');root.append(label,status,error,body);
    const modeLabel=document.createElement('label'),mode=document.createElement('select');modeLabel.textContent='사본 저장 방식';for(const [value,text]of [['values','현재 구간의 셀 값만'],['preserve','원본 구조 보존 · 현재 구간 셀 수정']]){const option=document.createElement('option');option.value=value;option.textContent=text;mode.append(option);}modeLabel.append(mode);body.before(modeLabel);
    const navigation=document.createElement('div');navigation.className='detail-actions';navigation.setAttribute('role','group');navigation.setAttribute('aria-label','시트 구간 이동');
    const rowInput=document.createElement('input'),columnInput=document.createElement('input');
    for(const [input,text,max]of [[rowInput,'시작 행',1048576],[columnInput,'시작 열 번호 · A=1',16384]]){const field=document.createElement('label');field.textContent=text;input.type='number';input.min='1';input.max=String(max);input.step='1';input.required=true;input.value='1';field.append(input);navigation.append(field);}
    const button=(text,handler)=>{const el=document.createElement('button');el.type='button';el.className='secondary-button';el.textContent=text;el.onclick=handler;navigation.append(el);return el;};
    const move=button('구간 이동',()=>{if(rowInput.reportValidity()&&columnInput.reportValidity())load(loadedSheet,Number(rowInput.value),Number(columnInput.value));});
    const previousRows=button('이전 100행',()=>load(loadedSheet,Math.max(1,loadedResult.startRow-100),loadedResult.startColumn)),nextRows=button('다음 100행',()=>load(loadedSheet,loadedResult.endRow+1,loadedResult.startColumn)),previousColumns=button('이전 30열',()=>load(loadedSheet,loadedResult.startRow,Math.max(1,loadedResult.startColumn-30))),nextColumns=button('다음 30열',()=>load(loadedSheet,loadedResult.startRow,loadedResult.endColumn+1));
    body.before(navigation);
    let busy=false,exporting=false,revision=null,version=0,editor=null,loadedSheet=null,loadedResult=null,currentMode='values',drafts=new Map(),unsavedDrafts=false;
    let draftLoaded=false,draftRevision=0,storedSignature='',saveQueue=Promise.resolve(),storageBlocked=false,draftTimer=null;
    const storageStatus=document.createElement('p');storageStatus.className='field-help';storageStatus.setAttribute('role','status');navigation.before(storageStatus);
    const draftStatus=document.createElement('p');draftStatus.className='field-help';draftStatus.setAttribute('role','status');navigation.before(draftStatus);
    const clearDrafts=button('누적 편집 버리기',async()=>{if(busy||exporting||!confirm('모든 시트의 보관 초안과 현재 구간 편집을 버리고 원본으로 되돌릴까요? 저장한 사본은 유지합니다.'))return;const previous=drafts,previousUnsaved=unsavedDrafts;busy=true;body.inert=true;drafts=new Map();unsavedDrafts=false;clearTimeout(draftTimer);sync();try{await persistDraft(false);error.textContent='';renderEditor();}catch(reason){drafts=previous;unsavedDrafts=previousUnsaved;error.textContent=reason.message;}finally{busy=false;body.inert=false;sync();}});
    function sync(){const disabled=busy||exporting;select.disabled=disabled;mode.disabled=disabled||!loadedResult;rowInput.disabled=columnInput.disabled=move.disabled=disabled||!loadedResult;clearDrafts.disabled=disabled||!loadedResult||currentMode!=='preserve';previousRows.disabled=disabled||!loadedResult||loadedResult.startRow<=1;nextRows.disabled=disabled||!loadedResult||loadedResult.endRow>=loadedResult.totalRows;previousColumns.disabled=disabled||!loadedResult||loadedResult.startColumn<=1;nextColumns.disabled=disabled||!loadedResult||loadedResult.endColumn>=loadedResult.totalColumns;if(loadedResult&&!disabled){rowInput.value=String(loadedResult.startRow);columnInput.value=String(loadedResult.startColumn);}draftStatus.textContent=drafts.size?'보존 사본 누적 편집 '+drafts.size+'셀 · '+(unsavedDrafts?'사본 저장 전':'사본 저장 완료 · 초안 유지')+' · 원본은 바꾸지 않습니다.':'보존 방식에서는 구간·시트를 이동해도 편집을 모아 한 사본으로 저장합니다. 최대 5,000셀·200,000자·20개 구간이며 유효한 편집을 앱에 자동 보관합니다. 셀 값 사본 방식의 편집은 자동 보관하지 않습니다.';}
    const identity=(sheet,row,column)=>JSON.stringify([sheet,row,column]);
    let historyBusy=false,historyLoaded=false,historyCursor=null;const historySeen=new Set();
    const history=document.createElement('details'),historyTitle=document.createElement('summary'),historyHelp=document.createElement('p'),historyToolbar=document.createElement('div'),historyList=document.createElement('div'),historyError=document.createElement('p');
    historyTitle.textContent='버전별 보관 초안';historyHelp.className='field-help';historyHelp.textContent='이 첨부에 보관한 원본 버전별 편집을 확인합니다. 다른 원본 버전의 초안은 현재 파일에 적용하지 않으며 JSON 사본으로 꺼낼 수 있습니다. 원본 XLSX가 포함된 파일은 아닙니다.';historyToolbar.className='detail-actions';historyError.className='form-error';historyError.setAttribute('role','status');
    const historyRefresh=button('목록 새로고침',()=>loadHistory(true)),historyMore=button('20개 더 보기',()=>loadHistory(false));historyMore.hidden=true;historyToolbar.append(historyRefresh,historyMore);history.append(historyTitle,historyHelp,historyToolbar,historyError,historyList);body.before(history);
    function historyLock(value){historyBusy=value;for(const el of history.querySelectorAll('button'))el.disabled=value;}
    async function historyAction(action){if(historyBusy||busy||exporting||editor?.busy())return;historyLock(true);historyError.className='field-help';historyError.textContent='';try{await action();}catch(reason){if(root.isConnected){historyError.className='form-error';historyError.textContent=reason.message;}}finally{historyLock(false);}}
    async function loadHistory(reset){
      if(!revision){historyError.textContent='원본을 읽은 다음 목록을 새로고침해주세요.';return;}
      if(!reset&&!historyCursor)return;
      await historyAction(async()=>{
        const result=await window.room.request('workspace.spreadsheet.draft.list',{id,revision,...(!reset?{cursor:historyCursor}:{})});if(!root.isConnected)return;
        if(reset){historyList.replaceChildren();historySeen.clear();}historyLoaded=true;historyCursor=result.nextCursor;historyMore.hidden=!historyCursor;
        for(const item of result.items){
          if(historySeen.has(item.baseRevision))continue;historySeen.add(item.baseRevision);
          const entry=document.createElement('details'),title=document.createElement('summary'),actions=document.createElement('div'),content=document.createElement('pre');actions.className='detail-actions';content.className='file-text';content.hidden=true;
          title.textContent=(item.baseRevision===revision?'현재 원본':'이전 원본')+' · '+item.baseRevision.slice(0,12)+' · '+item.count+'셀 · 초안 '+item.draftRevision+' · '+new Date(item.updatedAt*1000).toLocaleString()+' · '+(item.unsaved?'사본 저장 전':'사본 저장 완료');
          const view=button('초안 내용 보기',()=>historyAction(async()=>{const result=await window.room.request('workspace.spreadsheet.draft.get',{id,revision:item.baseRevision});if(!result.draft||result.draft.draftRevision!==item.draftRevision)throw new Error('초안이 변경됐습니다. 목록을 새로고침해주세요.');if(!root.isConnected)return;content.textContent=JSON.stringify({baseRevision:result.draft.baseRevision,view:result.draft.view,edits:result.draft.edits},null,2);content.hidden=false;}));
          const download=button('초안 JSON 사본 저장',()=>historyAction(async()=>{const result=await window.room.request('workspace.spreadsheet.draft.export',{id,revision:item.baseRevision,expectedRevision:item.draftRevision});if(root.isConnected)historyError.textContent=result.saved?'초안 JSON 사본을 저장했습니다. XLSX 원본과 현재 편집은 유지합니다.':'초안 사본 저장을 취소했습니다.';}));
          actions.append(view,download);entry.append(title,actions,content);historyList.append(entry);
        }
        if(!historySeen.size)historyError.textContent='이 첨부에 보관된 셀 편집 초안이 없습니다.';
      });
    }
    history.ontoggle=()=>{if(history.open&&!historyLoaded)loadHistory(true);};
    let pendingImport=null;
    const importReview=document.createElement('section'),importTitle=document.createElement('h3'),importBody=document.createElement('pre'),importActions=document.createElement('div');importReview.hidden=true;importTitle.textContent='가져올 초안 검토';importBody.className='file-text';importActions.className='detail-actions';
    const importOpen=button('초안 JSON 가져오기',()=>historyAction(async()=>{const result=await window.room.request('workspace.spreadsheet.draft.import',{id,revision});if(!root.isConnected||!result.selected)return;pendingImport=result;importBody.textContent=JSON.stringify({baseRevision:result.baseRevision,edits:result.edits},null,2);importReview.hidden=false;historyError.textContent='내용을 검토한 뒤 초안에 합치기를 누르세요. 같은 셀의 기존 초안은 가져온 값으로 바뀝니다. 원본 XLSX는 바꾸지 않습니다.';}));historyToolbar.append(importOpen);
    const importApply=button('초안에 합치기',()=>historyAction(async()=>{
      if(!pendingImport||pendingImport.baseRevision!==revision)throw new Error('현재 원본과 같은 버전의 초안을 다시 선택해주세요.');
      if(currentMode==='values'&&editor?.dirty()&&!confirm('현재 구간의 셀 값 편집을 버리고 가져온 초안을 보존 방식으로 합칠까요?'))return;
      collect();const next=new Map(drafts);let conflicts=0;
      for(const item of pendingImport.edits){const key=identity(item.sheet,item.row,item.column);if(next.has(key)&&next.get(key).text!==item.text)conflicts++;next.set(key,item);}
      checkDraftLimits(next);
      if(!confirm(pendingImport.edits.length+'셀을 초안에 합칠까요? 기존 초안과 값이 다른 '+conflicts+'셀은 가져온 값으로 바꿉니다. 원본 파일에는 적용하지 않습니다.'))return;
      drafts=next;unsavedDrafts=true;currentMode='preserve';mode.value='preserve';pendingImport=null;importReview.hidden=true;renderEditor();sync();
      try{await persistDraft(false);historyError.textContent='가져온 편집을 현재 초안에 합쳐 보관했습니다. XLSX 사본 저장은 별도로 진행하세요.';}
      catch(reason){throw new Error('가져온 편집은 현재 초안에 합쳤지만 앱 보관에 실패했습니다. 현재 편집은 유지합니다. '+reason.message);}
    }));
    const importCancel=button('가져오기 취소',()=>{pendingImport=null;importBody.textContent='';importReview.hidden=true;});importActions.append(importApply,importCancel);importReview.append(importTitle,importBody,importActions);history.append(importReview);
    async function persistDraft(capture=true){
      clearTimeout(draftTimer);
      if(!draftLoaded||!loadedResult)return;
      if(!draftRevision&&!drafts.size&&currentMode==='values')return;
      if(storageBlocked)throw new Error('초안 보관 충돌 또는 실패로 덮어쓰기를 중지했습니다. 현재 편집을 유지하며 미리보기를 다시 열어 저장된 초안을 확인해주세요.');
      if(capture)collect();
      const view={sheet:loadedSheet,startRow:loadedResult.startRow,startColumn:loadedResult.startColumn},edits=[...drafts.values()],unsaved=unsavedDrafts,signature=JSON.stringify([edits,unsaved,view]);
      const job=saveQueue.catch(()=>{}).then(async()=>{
        if(storageBlocked)throw new Error('초안 보관을 중지했습니다. 기존 초안은 유지합니다.');
        if(signature===storedSignature)return;
        storageStatus.textContent='편집 초안을 앱에 보관하는 중…';
        try{const saved=await window.room.request('workspace.spreadsheet.draft.save',{id,revision,expectedRevision:draftRevision,edits,unsaved,view});draftRevision=saved.draftRevision;storedSignature=signature;storageStatus.textContent='편집 초안을 앱에 보관했습니다. 같은 첨부와 원본 버전에서 다시 엽니다. 원본 파일은 바꾸지 않습니다.';}
        catch(reason){storageBlocked=true;storageStatus.textContent='초안을 보관하지 못했습니다. 현재 편집과 기존 보관본은 유지합니다.';throw reason;}
      });
      saveQueue=job;return job;
    }
    body.addEventListener('input',()=>{if(currentMode!=='preserve'||busy||exporting)return;clearTimeout(draftTimer);storageStatus.textContent='셀 입력이 완성되면 초안을 보관합니다.';draftTimer=setTimeout(()=>{persistDraft().catch(reason=>{storageStatus.textContent=reason.message;});},400);});
    function literals(text){const rows=JSON.parse(text),tokens=text.match(/"(?:\\[\s\S]|[^"\\])*"|true|false|null|-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/g)||[];let index=0;return rows.map(row=>row.map(()=>tokens[index++]));}
    function draftText(result){const rows=literals(result.text);return '['+rows.map((row,r)=>'['+row.map((text,c)=>drafts.get(identity(result.sheet,result.startRow+r,result.startColumn+c))?.text??text).join(',')+']').join(',')+']';}
    function collect(){
      if(!loadedResult||currentMode!=='preserve')return;
      const original=literals(loadedResult.text),cells=editor.snapshot().cells,next=new Map(drafts);
      if(cells.length!==original.length||cells.some((row,r)=>row.length!==original[r].length))throw new Error('보존 사본의 행·열 수는 변경할 수 없습니다.');
      cells.forEach((row,r)=>row.forEach((text,c)=>{const actualRow=loadedResult.startRow+r,column=loadedResult.startColumn+c,key=identity(loadedSheet,actualRow,column);if(text===original[r][c])next.delete(key);else next.set(key,{sheet:loadedSheet,row:actualRow,column,text});}));
      checkDraftLimits(next);
      if(next.size!==drafts.size||[...next].some(([key,item])=>drafts.get(key)?.text!==item.text))unsavedDrafts=true;
      drafts=next;sync();
    }
    function checkDraftLimits(next){let length=0;const groups=new Set();for(const item of next.values()){length+=item.text.length;groups.add(identity(item.sheet,Math.floor((item.row-1)/100),Math.floor((item.column-1)/30)));}if(next.size>5000||length>200000||groups.size>20)throw new Error('누적 편집은 최대 5,000셀·200,000자·20개 구간입니다. 현재 편집을 줄이거나 사본을 저장한 뒤 그 사본을 첨부해주세요.');}
    function columnName(number){let result='';for(let n=number;n>0;n=Math.floor((n-1)/26))result=String.fromCharCode(65+(n-1)%26)+result;return result;}
    function renderEditor(){
      const result=loadedResult,preserve=currentMode==='preserve';
      editor=window.WorkspaceTableEditor({text:preserve?draftText(result):result.text,name:name+'.json',truncated:result.truncated,fixedShape:preserve,rowStart:result.startRow,columnStart:result.startColumn,exportLabel:preserve?'누적 편집 보존 사본 저장':'현재 구간 셀 값 XLSX 사본 저장',onExport:async({text})=>{exporting=true;sync();try{if(preserve){collect();try{await persistDraft(false);}catch(reason){storageStatus.textContent='초안 보관 실패. 사본 저장은 계속합니다. '+reason.message;}}const saved=await window.room.request('workspace.spreadsheet.download',{id,sheet:loadedSheet,revision,text,mode:currentMode,startRow:result.startRow,startColumn:result.startColumn,...(preserve?{edits:[...drafts.values()]}:{})});if(preserve&&saved.saved){unsavedDrafts=false;try{await persistDraft(false);}catch(reason){storageStatus.textContent='사본은 저장했지만 초안 상태 갱신에 실패했습니다. '+reason.message;}}return saved;}finally{exporting=false;sync();}}});body.replaceChildren(editor.element);
      status.textContent=preserve?'원본 패키지의 다른 시트·서식·차트/이미지 자료를 유지하며 현재 구간에서 수정한 셀을 반영합니다. 행·열 삽입/삭제는 하지 않습니다. 기존 날짜는 ISO 형식, 기존 수식 셀의 =로 시작하는 수정은 수식으로 저장합니다. 수정한 공유 수식 그룹은 A1 참조의 개별 수식으로 변환합니다. 계산 체인은 사본에서 제거하며 저장 후 스프레드시트 앱에서 다시 계산해야 합니다. 수동 계산 설정은 유지합니다. 보호·전자 서명·비정상 계산 체인·이름/외부 참조 공유 수식·배열 수식 편집 등 미지원 요소는 저장 오류로 알립니다.':'한 번에 최대 100행·30열을 읽습니다. 셀 값 사본은 현재 구간만 새 파일로 만들며 다른 구간·시트·서식·병합·차트·이미지를 포함하지 않습니다. 수식과 날짜는 텍스트로 저장합니다. 원본은 유지합니다.';
      status.textContent=columnName(result.startColumn)+result.startRow+'–'+columnName(result.endColumn)+result.endRow+' · 시트 사용 범위 '+result.totalRows+'행 × '+result.totalColumns+'열. '+status.textContent;
      if(result.dimensionsRecovered)status.textContent+=' 파일의 사용 범위 정보가 실제 좌표와 달라 셀·행·병합 좌표를 기준으로 복구했습니다.';
      if(preserve)status.textContent+=' 이번 미리보기에서 모은 모든 시트의 편집을 함께 저장합니다. 초안은 저장 후에도 유지하며 원본은 바꾸지 않습니다.';
      else status.textContent+=' 현재 구간만 새 시트의 A1부터 저장합니다. 표시하지 않은 구간은 포함하지 않습니다.';
    }
    async function load(sheet,startRow=1,startColumn=1){
      if(busy||editor?.busy()){select.value=loadedSheet||'';return;}
      busy=true;body.inert=true;sync();
      if(currentMode==='preserve'){try{await persistDraft();}catch(reason){busy=false;body.inert=false;error.textContent=reason.message;select.value=loadedSheet;sync();return;}}
      else if(editor?.dirty()&&!confirm('저장하지 않은 셀 값 편집을 버리고 다른 시트 또는 구간을 열까요?')){busy=false;body.inert=false;select.value=loadedSheet;sync();return;}
      busy=true;body.inert=true;root.setAttribute('aria-busy','true');sync();error.textContent='';status.textContent='스프레드시트 구간을 읽는 중…';const current=++version;
      try{
        let result=await window.room.request('workspace.spreadsheet.read',{id,startRow,startColumn,...(sheet?{sheet}:{}),...(revision?{revision}:{})});if(current!==version||!root.isConnected)return;
        revision=result.revision;
        if(!draftLoaded){
          const saved=await window.room.request('workspace.spreadsheet.draft.get',{id,revision});if(current!==version||!root.isConnected)return;
          if(saved.draft){
            draftRevision=saved.draft.draftRevision;drafts=new Map(saved.draft.edits.map(item=>[identity(item.sheet,item.row,item.column),item]));unsavedDrafts=saved.draft.unsaved;
            if(drafts.size){currentMode='preserve';mode.value='preserve';storageStatus.textContent='이 원본 버전에 보관된 편집 초안을 복원했습니다.';const view=saved.draft.view;if(result.sheets.includes(view.sheet)&&(view.sheet!==result.sheet||view.startRow!==result.startRow||view.startColumn!==result.startColumn)){try{result=await window.room.request('workspace.spreadsheet.read',{id,revision,...view});}catch(reason){storageStatus.textContent='초안은 복원했지만 이전 표시 구간을 열지 못했습니다. '+reason.message;}if(current!==version||!root.isConnected)return;}}
          }else if(saved.otherVersions)storageStatus.textContent='원본이 달라 이전 버전의 초안을 적용하지 않았습니다. 이전 초안은 보관되어 있습니다.';
          draftLoaded=true;
        }
        loadedSheet=result.sheet;select.replaceChildren();for(const name of result.sheets){const option=document.createElement('option');option.value=option.textContent=name;select.append(option);}select.value=result.sheet;
        loadedResult=result;renderEditor();
      }catch(reason){if(current===version&&root.isConnected){if(loadedSheet)select.value=loadedSheet;error.textContent=reason.message;status.textContent='스프레드시트를 표시하지 못했습니다. 원본과 현재 편집은 유지합니다.';}}
      finally{busy=false;body.inert=false;root.removeAttribute('aria-busy');sync();}
    }
    select.onchange=()=>load(select.value);sync();queueMicrotask(()=>load());
    mode.onchange=async()=>{if(busy||editor?.busy()||!loadedResult){mode.value=currentMode;return;}const nextMode=mode.value;if(currentMode==='preserve'){busy=true;body.inert=true;sync();try{await persistDraft();}catch(reason){error.textContent=reason.message;mode.value=currentMode;return;}finally{busy=false;body.inert=false;sync();}}else if(editor?.dirty()&&!confirm('현재 구간의 셀 값 편집을 버리고 보존 방식으로 바꿀까요?')){mode.value=currentMode;return;}currentMode=nextMode;error.textContent='';renderEditor();sync();};
    return {element:root,dirty:()=>unsavedDrafts||!!editor?.dirty(),busy:()=>busy||exporting||historyBusy||!!editor?.busy(),beforeClose:async()=>{if(busy||exporting||historyBusy||editor?.busy())return false;if(currentMode==='values'&&editor?.dirty()&&!confirm('현재 구간의 셀 값 편집을 버릴까요? 보존 방식의 보관 초안은 유지합니다.'))return false;busy=true;body.inert=true;sync();try{await persistDraft();return true;}catch(reason){error.textContent=reason.message;return confirm('현재 초안을 보관하지 못했습니다. 기존 보관본은 유지하지만 마지막 편집을 버리고 닫을까요? 취소하면 사본으로 저장할 수 있습니다.');}finally{busy=false;body.inert=false;sync();}}};
  };
})();
