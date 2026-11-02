(() => {
  window.WorkspaceOfficeTextPreview=({id})=>{
    const node=(tag,cls,text)=>{const value=document.createElement(tag);if(cls)value.className=cls;if(text!==undefined)value.textContent=text;return value;};
    const root=node('section','document-editor'),tools=node('div','detail-actions'),label=node('label','','읽을 부분'),part=node('select'),status=node('p','field-help'),error=node('p','form-error'),notice=node('p','field-help'),text=node('textarea');
    const names={body:'본문',footnotes:'각주',endnotes:'미주',headers:'머리말',footers:'꼬리말',comments:'댓글'};for(const [value,name]of Object.entries(names)){const option=node('option','',name);option.value=value;part.append(option);}label.append(part);text.readOnly=true;text.rows=18;text.setAttribute('aria-label','DOCX 텍스트');status.setAttribute('role','status');error.setAttribute('role','alert');
    let revision=null,loaded=null,pending=false,closed=false,version=0,editor=null;
    const button=(title,handler)=>{const value=node('button','secondary-button',title);value.type='button';value.onclick=handler;return value;};
    const previous=button('이전 12,000자',()=>load(loaded.part,Math.max(0,loaded.startOffset-12000))),next=button('다음 12,000자',()=>load(loaded.part,loaded.nextOffset)),refresh=button('원본 새로고침',()=>load(part.value,0,true));tools.append(label,previous,next,refresh);root.append(node('p','field-help','텍스트 보기 · 페이지 배치·서식·이미지는 표시하지 않습니다. 각주·미주의 ID는 문서 내부 연결 번호이며 화면의 자동 번호와 다릅니다.'),tools,status,error,text,notice);
    function sync(){root.setAttribute('aria-busy',String(pending));part.disabled=refresh.disabled=pending;previous.disabled=pending||!loaded||loaded.startOffset===0;next.disabled=pending||!loaded||loaded.nextOffset===null;}
    async function load(selected,offset=0,fresh=false){
      if(pending||closed)return;const current=++version;pending=true;error.textContent='';status.textContent=names[selected]+'을 불러오는 중…'+(loaded?' 직전에 읽은 내용을 표시합니다.':'');sync();
      try{
        const value=await window.room.request('workspace.officeText.read',{id,part:selected,offset,...(!fresh&&revision?{revision}:{})});
        if(closed||current!==version||!root.isConnected)return;
        loaded=value;revision=value.revision;part.value=value.part;text.value=value.text;text.setAttribute('aria-label','DOCX '+names[value.part]+' 텍스트');
        status.textContent=value.partAvailable===false?names[value.part]+' 연결이 없습니다.':value.totalCharacters?names[value.part]+' · '+(value.startOffset+1)+'–'+value.endOffset+' / '+value.totalCharacters+'자 · '+value.paragraphCount+'문단':names[value.part]+'에 표시할 텍스트가 없습니다.';
        notice.textContent=(['headers','footers'].includes(value.part)?'구역에 명시된 연결을 파일별로 묶었습니다. 구역 상속과 실제 페이지별 표시·페이지 번호 계산은 재현하지 않습니다. ':'')+(value.part==='comments'?'댓글은 내부 ID로 본문과 대조하세요. 본문에서 참조하지 않는 댓글도 포함합니다. 작성자·시각·답글 계층·해결 여부·범위 강조는 표시하지 않습니다. ':'')+(value.omittedAlternateContent?'호환 대체 콘텐츠 '+value.omittedAlternateContent+'개는 표시하지 않았습니다. 원본에서 확인해주세요.':'');
      }catch(reason){if(closed||current!==version||!root.isConnected)return;error.textContent=reason.message;status.textContent=loaded?'직전에 읽은 내용을 유지합니다. 원본이 바뀌었다면 새로고침해주세요.':'문서를 읽지 못했습니다. 원본 새로고침으로 다시 시도하세요.';if(loaded)part.value=loaded.part;}
      finally{if(current===version){pending=false;sync();}}
    }
    part.onchange=()=>load(part.value);sync();queueMicrotask(()=>load('body'));
    const editing=node('details'),editingTitle=node('summary','','문서 텍스트 편집');editing.append(editingTitle);root.append(editing);
    editing.addEventListener('toggle',()=>{if(editing.open&&!editor&&!closed){editor=window.WorkspaceOfficeEditor({id});editing.append(editor.element);}});
    return {element:root,dirty:()=>editor?.dirty()||false,busy:()=>editor?.busy()||false,beforeClose:async()=>{if(editor&&!await editor.beforeClose())return false;closed=true;version++;return true;}};
  };
})();
