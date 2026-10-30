(() => {
  window.WorkspacePdfTextPreview=({id})=>{
    const node=(tag,cls,text)=>{const value=document.createElement(tag);if(cls)value.className=cls;if(text!==undefined)value.textContent=text;return value;};
    const root=node('section','document-editor'),tools=node('div','detail-actions'),label=node('label','','페이지'),page=node('input'),status=node('p','field-help'),error=node('p','form-error'),text=node('textarea');
    page.type='number';page.min='1';page.max='200';page.value='1';page.step='1';label.append(page);text.readOnly=true;text.rows=18;text.setAttribute('aria-label','PDF 추출 텍스트');status.setAttribute('role','status');error.setAttribute('role','alert');
    let loaded=null,revision=null,pending=false,closed=false,version=0;
    const button=(title,handler)=>{const value=node('button','secondary-button',title);value.type='button';value.onclick=handler;return value;};
    const open=button('페이지 열기',()=>load(Number(page.value))),before=button('이전 페이지',()=>load(loaded.pageIndex-1)),after=button('다음 페이지',()=>load(loaded.pageIndex+1)),previous=button('이전 구간',()=>load(loaded.pageIndex,Math.max(0,loaded.startOffset-12000))),next=button('다음 구간',()=>load(loaded.pageIndex,loaded.nextOffset)),refresh=button('원본 새로고침',()=>load(1,0,true));
    tools.append(label,open,before,after,previous,next,refresh);root.append(node('p','field-help','텍스트 보기 · 파일 순서의 페이지를 선택합니다. 인쇄된 페이지 번호·배치·표·읽기 순서를 재현하지 않습니다. 스캔 이미지의 OCR은 지원하지 않으며 빈 결과가 빈 페이지를 뜻하지는 않습니다.'),tools,status,error,text);
    function sync(){root.setAttribute('aria-busy',String(pending));page.disabled=open.disabled=refresh.disabled=pending;before.disabled=pending||!loaded||loaded.pageIndex<=1;after.disabled=pending||!loaded||loaded.pageIndex>=loaded.pageCount;previous.disabled=pending||!loaded||loaded.startOffset===0;next.disabled=pending||!loaded||loaded.nextOffset===null;}
    async function load(selected,offset=0,fresh=false){
      if(pending||closed)return;if(!Number.isSafeInteger(selected)||selected<1||selected>(loaded?.pageCount||200)){error.textContent='PDF의 실제 페이지 범위를 선택하세요.';return;}
      const current=++version;pending=true;error.textContent='';status.textContent=selected+'페이지를 읽는 중…'+(loaded?' 직전에 읽은 내용을 표시합니다.':'');sync();
      try{
        const value=await window.room.request('workspace.pdfText.read',{id,pageIndex:selected,offset,...(!fresh&&revision?{revision}:{})});
        if(closed||current!==version||!root.isConnected)return;loaded=value;revision=value.revision;page.value=String(value.pageIndex);page.max=String(value.pageCount);text.value=value.text;
        status.textContent=value.pageIndex+' / '+value.pageCount+'페이지 · '+(value.totalCharacters?(value.startOffset+1)+'–'+value.endOffset+' / '+value.totalCharacters+'자':'추출된 텍스트가 없습니다. 원본을 확인하세요.');
      }catch(reason){if(closed||current!==version||!root.isConnected)return;error.textContent=reason.message;status.textContent=loaded?'직전에 읽은 내용을 유지합니다. 원본이 바뀌었다면 새로고침해주세요.':'PDF를 읽지 못했습니다.';if(loaded)page.value=String(loaded.pageIndex);}
      finally{if(current===version){pending=false;sync();}}
    }
    sync();queueMicrotask(()=>load(1));
    return {element:root,dirty:()=>false,busy:()=>false,beforeClose:async()=>{closed=true;version++;return true;}};
  };
})();
