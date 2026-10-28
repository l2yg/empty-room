(() => {
  const node=(tag,cls,text)=>{const element=document.createElement(tag);element.className=cls||'';if(text!==undefined)element.textContent=text;return element;};
  window.WorkspacePermissionForm=(item,send)=>{
    const root=node('div','execution-approval'),requested=item.params.permissions,fs=requested.fileSystem||{},choices=[];
    root.append(node('h4','','추가 접근 권한 요청'));
    if(item.params.reason)root.append(node('p','',item.params.reason));
    if(item.params.cwd)root.append(node('p','detail-path','작업 위치 · '+item.params.cwd));
    root.append(node('p','field-help','허용할 항목을 선택하세요. 이번 작업에만 적용하며 다음 작업이나 세션 전체에는 저장하지 않습니다.'));
    function choice(label,kind,value){const row=node('label','question-choice'),input=node('input');input.type='checkbox';row.append(input,node('span','',label));root.append(row);choices.push({input,kind,value});input.onchange=sync;}
    if(requested.network?.enabled===true)choice('네트워크 접근','network',true);
    for(const key of ['read','write'])for(const path of fs[key]||[])choice((key==='read'?'읽기':'쓰기')+' · '+path,key,path);
    function pathLabel(path){if(path.type==='path')return path.path;if(path.type==='glob_pattern')return '패턴 '+path.pattern;const value=path.value,labels={root:'전체 파일 시스템',minimal:'실행에 필요한 최소 파일',project_roots:'프로젝트 폴더',tmpdir:'운영체제 임시 폴더',slash_tmp:'/tmp 폴더'};return labels[value.kind]?(labels[value.kind]+(value.subpath?' / '+value.subpath:'')):'특수 범위 '+JSON.stringify(value);}
    for(const entry of fs.entries||[]){if(entry.access==='deny')root.append(node('p','detail-path','유지되는 접근 제한 · '+pathLabel(entry.path)));else choice((entry.access==='read'?'읽기':'쓰기')+' · '+pathLabel(entry.path),'entries',entry);}
    if(fs.globScanMaxDepth!=null)root.append(node('p','detail-path','파일 패턴 검색 깊이 · '+fs.globScanMaxDepth));
    const error=node('p','form-error'),actions=node('div','approval-actions'),decline=node('button','secondary-button','모두 거절'),accept=node('button','primary-button','선택한 권한 허용');error.setAttribute('role','alert');decline.type='button';accept.type='button';let busy=false;
    function sync(){decline.disabled=busy;accept.disabled=busy||!choices.some(choice=>choice.input.checked);for(const choice of choices)choice.input.disabled=busy;}
    async function submit(approved){if(busy)return;const permissions={};
      if(approved)for(const {input,kind,value}of choices){if(!input.checked)continue;if(kind==='network')permissions.network={enabled:true};else{permissions.fileSystem||={};(permissions.fileSystem[kind]||=[]).push(value);}}
      busy=true;error.textContent='';sync();try{await send({approved,permissions,scope:'turn'});}catch(reason){busy=false;error.textContent=String(reason.message||reason).replace(/^Error invoking remote method '[^']+': (?:Error: )?/,'');sync();}
    }
    decline.onclick=()=>submit(false);accept.onclick=()=>submit(true);actions.append(decline,accept);root.append(error,actions);sync();return root;
  };
})();
