(() => {
  const node=(tag,cls,text)=>{const element=document.createElement(tag);element.className=cls||'';if(text!==undefined)element.textContent=text;return element;};
  window.WorkspaceApprovalForm=(item,send)=>{
    const root=node('div','execution-approval'),params=item.params,preview=params.preview||{},network=params.networkApprovalContext,file=item.method==='item/fileChange/requestApproval';
    root.append(node('h4','',network?'네트워크 접근 요청':file?'파일 변경 요청':params.kind==='stdin'?'실행 중인 명령 입력 요청':'명령 실행 요청'));
    if(params.reason)root.append(node('p','',params.reason));
    const cwd=params.cwd||preview.cwd;if(cwd)root.append(node('p','detail-path','작업 위치 · '+cwd));
    if(network){root.append(node('p','detail-path','대상 · '+[network.protocol,network.host,network.port].filter(value=>value!==undefined&&value!==null).join(' · ')));}
    else if(!file){const command=params.command||preview.command;root.append(node('pre','file-text',command||'제공자가 명령 본문을 전달하지 않았습니다.'));}
    if(file){
      if(params.grantRoot)root.append(node('p','detail-path','추가 쓰기 요청 범위 · '+params.grantRoot));
      const changes=preview.changes||[];
      for(const change of changes){const detail=node('details'),summary=node('summary','',({add:'추가',update:'수정',delete:'삭제'}[change.kind]||change.kind)+' · '+change.path);detail.append(summary);if(change.diff)detail.append(node('pre','file-text',change.diff));else detail.append(node('p','detail-path','변경 내용이 제공되지 않았습니다.'));if(change.truncated)detail.append(node('p','detail-path','긴 변경 내용의 일부만 표시합니다.'));root.append(detail);}
      if(!changes.length)root.append(node('p','detail-path','변경 파일과 diff가 제공되지 않았습니다.'));
      if(preview.truncated)root.append(node('p','detail-path','처음 100개 파일만 표시합니다.'));
    }
    if(params.additionalPermissions){const detail=node('details');detail.append(node('summary','','추가 권한 요청'),node('pre','file-text',JSON.stringify(params.additionalPermissions,null,2)));root.append(detail);}
    if(params.scopedPermissionsRequired)root.append(node('p','field-help','읽기 전용 실행: 추가 권한 범위가 없는 명령은 허용할 수 없습니다. 거절한 뒤 필요한 개별 파일·네트워크 권한을 명시해 다시 요청하세요.'));
    root.append(node('p','field-help',params.grantRoot?'제공자가 요청한 추가 쓰기 범위를 확인하세요. 세션 전체 허용·영구 규칙 추가 응답은 보내지 않습니다.':'이번 요청에만 응답합니다. 세션 전체 허용이나 영구 규칙은 추가하지 않습니다.'));
    const error=node('p','form-error');error.setAttribute('role','alert');const actions=node('div','approval-actions'),buttons=[];
    const available=params.availableDecisions,canAccept=!params.scopedPermissionsRequired&&(!Array.isArray(available)||available.includes('accept')),canDecline=!Array.isArray(available)||available.includes('decline')||available.includes('cancel');
    for(const [approved,label,allowed]of [[false,Array.isArray(available)&&!available.includes('decline')&&available.includes('cancel')?'거절 · 작업 중단':'거절',canDecline],[true,'이번 요청 허용',canAccept]]){
      const button=node('button',approved?'primary-button':'secondary-button',label);button.type='button';button.disabled=!allowed;buttons.push({button,allowed});
      button.onclick=async()=>{for(const entry of buttons)entry.button.disabled=true;error.textContent='';try{await send(approved);}catch(reason){error.textContent=reason.message;for(const entry of buttons)entry.button.disabled=!entry.allowed;}};actions.append(button);
    }
    if(!canAccept&&!params.scopedPermissionsRequired)root.append(node('p','detail-path','제공자가 이번 요청 허용을 지원하지 않습니다. 필요한 경우 대화에서 작업을 중단하세요.'));
    root.append(error,actions);return root;
  };
})();
