(() => {
  window.WorkspacePresentationPreview=({id})=>{
    const node=(tag,cls,text)=>{const el=document.createElement(tag);if(cls)el.className=cls;if(text!==undefined)el.textContent=text;return el;};
    const root=node('section','table-editor'),toolbar=node('div','detail-actions'),label=node('label','','슬라이드'),select=node('select'),status=node('p','field-help'),error=node('p','form-error'),body=node('div','document-editor');
    status.setAttribute('role','status');error.setAttribute('role','alert');label.append(select);toolbar.append(label);root.append(node('p','field-help','텍스트 보기 · 실제 배치는 저장한 사본에서 확인하세요. 같은 문장도 문자 서식을 보존하기 위해 여러 구간으로 나뉩니다. 텍스트 양을 바꾸면 줄바꿈이나 배치를 확인해주세요.'),toolbar,status,error,body);
    let busy=false,revision=null,loaded=null,patches=new Map(),slideOrder=[],deletedSlides=[],savedSignature='{"edits":[],"slideOrder":[],"deletedSlides":[]}',fields=[];
    let draftRevision=0,draftReady=false,draftError='',draftTimer=null,draftChain=Promise.resolve(),persisted='',pendingSave=null;
    const notesView=node('details'),notesBody=node('div','document-editor');notesView.hidden=true;notesView.append(node('summary','','발표자 노트'),notesBody);root.append(notesView);let noteFields=[],addParagraph=null;const paragraphCounts=new Map();
    function renderNotes(){
      notesView.hidden=false;notesBody.replaceChildren();noteFields=[];addParagraph=null;const notes=loaded.notes;
      notesBody.append(node('p','field-help',notes?.message||'이 슬라이드의 발표자 노트를 확인할 수 없습니다.'));
      if(!notes?.available)return;
      if(Array.isArray(notes.fields)){
        notesBody.append(node('p','field-help',notes.createdInCopy?'원본에는 노트가 없습니다. 입력한 노트는 초안에 보관하고 PPTX 사본 저장 시 새 파일로 만듭니다. 입력을 비우면 생성하지 않습니다. 기본 노트 배치이며 원본 슬라이드는 유지합니다.':'기존 노트의 텍스트 구간과 빈 문단을 편집합니다. 전체 입력 위치는 최대 200개이며 이를 넘는 빈 문단은 표시하지 않습니다. 사본 저장과 초안 보관에 함께 포함됩니다. 서식 변경은 지원하지 않습니다.'));
        const shown=[...notes.fields],start=notes.appendIndex;
        if(Number.isInteger(start)){const edits=[...patches.values()].filter(item=>item.target==='notes'&&item.slideIndex===loaded.slideIndex&&item.textIndex>=start),end=Math.min(200,Math.max(start,paragraphCounts.get(loaded.slideIndex)||start,...edits.map(item=>item.textIndex+1)));for(let index=start;index<end;index++)shown.push({index,text:'',label:'추가 노트 문단',readOnly:false,newParagraph:true});addParagraph=node('button','secondary-button','노트 문단 추가');addParagraph.type='button';addParagraph.disabled=end>=200;addParagraph.onclick=()=>{if(busy||!draftReady||loaded.readOnlyReason||end>=200)return;paragraphCounts.set(loaded.slideIndex,end+1);renderNotes();sync();noteFields.at(-1)?.input.focus();};notesBody.append(node('p','field-help','내용을 입력한 추가 문단만 초안과 사본에 포함합니다. 기존 구간 번호를 유지하며 마지막 노트 본문에 추가합니다.'),addParagraph);}
        for(const field of shown){
          const removal=patches.get(key(loaded.slideIndex,field.paragraphStart,'notes'))?.removeParagraph;
          if(removal&&field.index!==field.paragraphStart)continue;
          const group=node('div','document-editor');
          if(removal)group.append(node('p','field-help','이 노트 문단을 사본에서 삭제합니다. 복원하면 원본 문단으로 돌아갑니다.'));
          else{const label=node('label','document-editor',field.label+' · 노트 텍스트 '+(field.index+1)+(field.emptyParagraph?' · 빈 문단':'')+(field.readOnly?' · 자동 필드/읽기 전용':'')),input=node('textarea');input.rows=3;input.maxLength=10000;input.value=patches.get(key(loaded.slideIndex,field.index,'notes'))?.text??field.text;input.oninput=()=>editText(input,field,'notes');label.append(input);group.append(label);noteFields.push({input,field});}
          if(field.paragraphEditable&&field.index===field.paragraphStart&&!notes.createdInCopy){const remove=node('button','secondary-button',removal?'원본 문단 복원':'문단 삭제');remove.type='button';remove.disabled=busy||!draftReady||!!loaded.readOnlyReason;remove.onclick=()=>{if(busy||!draftReady||loaded.readOnlyReason)return;const updated=new Map(patches);for(const member of notes.fields.filter(item=>item.paragraphStart===field.index))updated.delete(key(loaded.slideIndex,member.index,'notes'));if(!removal)updated.set(key(loaded.slideIndex,field.index,'notes'),{slideIndex:loaded.slideIndex,textIndex:field.index,target:'notes',text:'',removeParagraph:true});if(updated.size>1000){error.textContent='누적 편집은 최대 1,000구간입니다.';return;}patches=updated;renderNotes();sync();scheduleDraft();};group.append(remove);}
          notesBody.append(group);
        }
        if(!notes.fields.length)notesBody.append(node('p','field-help','편집할 기존 노트 텍스트 구간이 없습니다.'));
        return;
      }
      for(const block of notes.blocks){const label=node('label','document-editor',block.label),text=node('textarea');text.readOnly=true;text.rows=Math.min(12,Math.max(3,block.text.split('\n').length));text.value=block.text;label.append(text);notesBody.append(label);}
      if(!notes.blocks.length)notesBody.append(node('p','field-help','노트 연결은 있지만 표시할 본문 텍스트가 없습니다.'));
    }
    const layoutView=node('details'),layoutStage=node('div','presentation-layout-stage'),layoutNotice=node('p','field-help');layoutView.open=true;layoutStage.setAttribute('role','group');layoutStage.setAttribute('aria-label','슬라이드 텍스트 도형 배치도');layoutView.append(node('summary','','텍스트 배치도'),layoutNotice,layoutStage);root.insertBefore(layoutView,body);let layoutRuns=new Map();
    function renderLayout(){
      layoutStage.replaceChildren();layoutRuns=new Map();const layout=loaded.layout;
      layoutStage.hidden=!layout?.available;
      if(!layout?.available){layoutNotice.textContent=layout?.reason||'이 슬라이드의 텍스트 배치도를 확인할 수 없습니다.';return;}
      layoutStage.style.aspectRatio=layout.width+' / '+layout.height;
      layoutStage.style.maxWidth='min(100%, '+(50*layout.width/layout.height)+'vh)';
      layoutNotice.textContent='텍스트 도형의 위치를 보여주는 배치도입니다. 글꼴·색·자동 줄바꿈·전체 속성 상속·그룹·이미지·차트는 실제 슬라이드와 다릅니다. 도형을 누르면 해당 입력으로 이동합니다. 상속 위치 사용 '+(layout.inherited||0)+'개 · 생략한 객체 '+layout.omitted+'개. '+(layout.warnings||[]).join(' ');
      for(const shape of layout.shapes){
        const box=node('button','presentation-layout-shape');box.type='button';box.title=shape.label+(shape.inherited?' · 레이아웃에서 위치 상속':'');box.setAttribute('aria-label',shape.label+' 텍스트 편집으로 이동');box.style.left=shape.x/layout.width*100+'%';box.style.top=shape.y/layout.height*100+'%';box.style.width=shape.width/layout.width*100+'%';box.style.height=shape.height/layout.height*100+'%';box.style.transform='rotate('+shape.rotation+'deg)';let first=null;
        for(const paragraph of shape.paragraphs){const line=node('span','presentation-layout-paragraph');for(const segment of paragraph){if(segment.break){line.append(node('br'));continue;}const field=loaded.fields.find(item=>item.index===segment.index);if(!field)continue;if(first===null)first=field.index;const run=node('span','',patches.get(key(loaded.slideIndex,field.index))?.text??field.text);if(!layoutRuns.has(field.index))layoutRuns.set(field.index,[]);layoutRuns.get(field.index).push(run);line.append(run);}box.append(line);}
        box.onclick=()=>{const target=fields.find(item=>item.field.index===first)?.input;if(target){target.focus();target.scrollIntoView({block:'nearest'});}};layoutStage.append(box);
      }
      if(!layout.shapes.length)layoutNotice.textContent+=' 직접 위치를 확인할 수 있는 텍스트 도형이 없습니다. 아래 구간 목록에서 편집할 수 있습니다.';
    }
    const key=(slide,index,target='slide')=>(target==='notes'?'notes:':'')+slide+':'+index;
    const signature=()=>JSON.stringify({edits:[...patches.values()].sort((a,b)=>a.slideIndex-b.slideIndex||(a.target||'slide').localeCompare(b.target||'slide')||a.textIndex-b.textIndex),slideOrder,deletedSlides:[...deletedSlides].sort((a,b)=>a-b)});
    const editLabel=edit=>(edit.removeParagraph?'노트 문단 삭제 · 시작 구간 ':edit.target==='notes'?'노트 텍스트 ':'텍스트 ')+(edit.textIndex+1);
    const copyEdit=edit=>({slideIndex:edit.slideIndex,textIndex:edit.textIndex,text:edit.text,...(edit.target?{target:edit.target}:{}),...(edit.removeParagraph?{removeParagraph:true}:{})});
    async function checkNoteConflicts(updated){
      const edits=[...updated.values()].filter(edit=>edit.target==='notes'),slides=new Set(edits.filter(edit=>edit.removeParagraph).map(edit=>edit.slideIndex));
      for(const slideIndex of slides){const value=slideIndex===loaded.slideIndex?loaded:await window.room.request('workspace.presentation.read',{id,revision,slideIndex});const noteFields=value.notes?.fields||[];for(const removal of edits.filter(edit=>edit.slideIndex===slideIndex&&edit.removeParagraph)){const first=noteFields.find(field=>field.index===removal.textIndex);if(!first?.paragraphEditable||first.paragraphStart!==removal.textIndex)throw new Error('노트 문단 삭제 위치를 확인할 수 없습니다. 현재 초안은 유지합니다.');const members=new Set(noteFields.filter(field=>field.paragraphStart===first.index).map(field=>field.index));if(edits.some(edit=>edit!==removal&&edit.slideIndex===slideIndex&&members.has(edit.textIndex)))throw new Error('삭제할 노트 문단에 다른 텍스트 편집이 있습니다. 문단을 복원하거나 해당 편집을 되돌린 뒤 적용하세요.');}}
    }
    function editText(input,field,target='slide'){
      const identity=key(loaded.slideIndex,field.index,target),previous=patches.get(identity)?.text??field.text,updated=new Map(patches);
      if(input.value===field.text)updated.delete(identity);else updated.set(identity,{slideIndex:loaded.slideIndex,textIndex:field.index,text:input.value,...(target==='notes'?{target}:{})});
      if(updated.size>1000||[...updated.values()].reduce((sum,item)=>sum+item.text.length,0)>200000){input.value=previous;error.textContent='본문과 노트의 누적 편집은 최대 1,000구간·200,000자입니다.';return;}
      patches=updated;if(target==='slide')for(const run of layoutRuns.get(field.index)||[])run.textContent=input.value;error.textContent='';sync();scheduleDraft();
    }
    const fullOrder=()=>slideOrder.length?slideOrder:Array.from({length:loaded?.slideCount||0},(_,index)=>index+1);
    const order=()=>fullOrder().filter(index=>!deletedSlides.includes(index));
    function syncOrder(){select.replaceChildren();order().forEach((original,index)=>{const option=node('option','','표시 '+(index+1)+' · 원본 슬라이드 '+original);option.value=String(original);select.append(option);});select.value=String(loaded.slideIndex);}
    const button=(text,handler)=>{const el=node('button','secondary-button',text);el.type='button';el.onclick=handler;toolbar.append(el);return el;};
    const previous=button('이전 슬라이드',()=>load(order()[order().indexOf(loaded.slideIndex)-1])),next=button('다음 슬라이드',()=>load(order()[order().indexOf(loaded.slideIndex)+1])),save=button('편집한 PPTX 사본 저장',exportCopy),reset=button('모든 편집 되돌리기',()=>{if(busy||!loaded||!confirm('본문·발표자 노트 텍스트와 슬라이드 순서·삭제를 원본으로 되돌릴까요? 저장한 사본은 유지합니다.'))return;patches.clear();slideOrder=[];deletedSlides=[];render();scheduleDraft();});
    const moveBefore=button('이 슬라이드를 앞으로',()=>moveSlide(-1)),moveAfter=button('이 슬라이드를 뒤로',()=>moveSlide(1));
    async function moveSlide(direction){
      if(busy||!loaded||!draftReady||loaded.readOnlyReason)return;const visible=order(),position=visible.indexOf(loaded.slideIndex),destination=position+direction;if(destination<0||destination>=visible.length)return;
      const updated=[...fullOrder()],index=updated.indexOf(loaded.slideIndex),target=updated.indexOf(visible[destination]);busy=true;sync();[updated[index],updated[target]]=[updated[target],updated[index]];slideOrder=updated.every((value,index)=>value===index+1)?[]:updated;syncOrder();
      try{await flushDraft();}finally{busy=false;sync();}
    }
    const removeSlide=button('이 슬라이드 삭제',async()=>{
      if(busy||!loaded||!draftReady||loaded.readOnlyReason||order().length<2||!confirm('원본 슬라이드 '+loaded.slideIndex+'를 저장할 사본에서 삭제할까요? 원본과 편집 초안에는 복원할 정보를 유지합니다. 사용하지 않는 이미지/미디어까지 완전히 지우는 기능은 아닙니다.'))return;
      busy=true;sync();error.textContent='';
      try{const current=loaded.slideIndex,visible=order(),position=visible.indexOf(current),target=visible[position+1]??visible[position-1];const result=await window.room.request('workspace.presentation.read',{id,revision,slideIndex:target});if(!root.isConnected)return;deletedSlides=[...deletedSlides,current].sort((a,b)=>a-b);loaded=result;render();await flushDraft();}
      catch(reason){if(root.isConnected)error.textContent=reason.message;}
      finally{busy=false;sync();}
    });
    const restoreSlides=button('삭제한 슬라이드 모두 복원',()=>{if(busy||!loaded||!deletedSlides.length)return;deletedSlides=[];render();scheduleDraft();});
    const retry=button('초안 보관 다시 시도',()=>flushDraft());
    const history=node('details'),historyTitle=node('summary','','보관된 원본 버전별 초안'),historyList=node('div','document-editor'),historyView=node('div','document-editor');
    const historyMore=node('button','secondary-button','다음 초안 20개');historyMore.type='button';historyMore.hidden=true;
    history.append(historyTitle,node('p','field-help','원본 버전별 마지막 초안을 표시합니다. 이전 내용은 읽기 전용이며 현재 슬라이드에 자동 적용하지 않습니다.'),historyList,historyMore,historyView);root.append(history);
    const historyRefresh=button('보관 초안 목록',()=>loadVersions());let historyCursor=null;
    historyMore.onclick=()=>loadVersions(historyCursor);
    const proposals=node('details'),proposalList=node('div','document-editor'),proposalView=node('div','document-editor');proposals.append(node('summary','','검토 대기 텍스트 제안'),proposalList,proposalView);root.append(proposals);
    const proposalRefresh=button('텍스트 제안 목록',()=>loadProposals());
    const importView=node('details'),importBody=node('div','document-editor');importView.append(node('summary','','가져온 텍스트 초안 검토'),importBody);importView.hidden=true;root.append(importView);
    const importButton=button('초안 JSON 가져오기',()=>chooseDraft());
    async function chooseDraft(){
      if(busy||!loaded||!draftReady||loaded.readOnlyReason)return;busy=true;sync();error.textContent='';
      try{const result=await window.room.request('workspace.presentation.draft.import',{id,revision});if(!root.isConnected||!result.selected)return;
        importView.hidden=false;importView.open=true;importBody.replaceChildren(node('p','field-help','현재 원본과 일치하는 '+result.edits.length+'구간입니다. 아래 내용을 확인하고 적용하세요. 기존 초안의 겹치는 구간을 대체할 수 있으며 원본 PPTX는 수정하지 않습니다.'+(result.slideOrder?.length?' 가져온 표시 순서: '+result.slideOrder.join(' → '):' 가져온 순서 변경이 없으면 현재 순서를 유지합니다.')));
        for(const edit of result.edits){const group=node('label','document-editor','슬라이드 '+edit.slideIndex+' · '+edit.label+' · '+editLabel(edit)),text=node('textarea');text.rows=2;text.readOnly=true;text.value=edit.text;group.append(text);importBody.append(group);}
        importBody.append(node('p','field-help','사본에서 삭제할 원본 슬라이드: '+(result.deletedSlides?.join(', ')||'없음')+' · 적용하면 현재 삭제 목록도 이 목록으로 바꿉니다.'));
        const actions=node('div','detail-actions'),apply=node('button','secondary-button','검토한 편집을 현재 초안에 합치기'),cancel=node('button','secondary-button','가져오기 취소');apply.type=cancel.type='button';apply.disabled=!result.edits.length&&!result.slideOrder?.length&&!result.deletedSlides?.length&&!deletedSlides.length;apply.onclick=()=>mergeImportedDraft(result);cancel.onclick=()=>{importBody.replaceChildren();importView.hidden=true;};actions.append(apply,cancel);importBody.append(actions);
      }catch(reason){if(root.isConnected)error.textContent=reason.message;}
      finally{busy=false;sync();}
    }
    async function mergeImportedDraft(source){
      if(busy||!loaded||!draftReady)return;busy=true;sync();error.textContent='';
      try{
        if(source.revision!==revision)throw new Error('가져온 초안의 원본 버전이 다릅니다. 다시 선택해주세요.');
        const updated=new Map(patches);let replaced=0;
        for(const edit of source.edits){const identity=key(edit.slideIndex,edit.textIndex,edit.target),current=updated.get(identity);if(current&&(current.text!==edit.text||!!current.removeParagraph!==!!edit.removeParagraph))replaced++;updated.set(identity,copyEdit(edit));}
        await checkNoteConflicts(updated);
        if(updated.size>1000||[...updated.values()].reduce((sum,item)=>sum+item.text.length,0)>200000)throw new Error('가져온 내용을 합치면 편집 한도를 넘습니다. 현재 편집은 유지합니다.');
        const orderChanged=source.slideOrder?.length&&JSON.stringify(source.slideOrder)!==JSON.stringify(fullOrder()),removed=source.deletedSlides??[],deletionChanged=JSON.stringify(removed)!==JSON.stringify(deletedSlides);
        if((replaced||orderChanged||deletionChanged)&&!confirm('현재 초안의 '+replaced+'구간을 대체합니다.'+(orderChanged?' 슬라이드 순서도 가져온 순서로 바꿉니다.':'')+(deletionChanged?' 삭제 목록도 교체합니다.':'')+' 적용할까요? 원본은 유지합니다.'))return;
        let preview=loaded;if(removed.includes(loaded.slideIndex)){const target=(source.slideOrder?.length?source.slideOrder:fullOrder()).find(index=>!removed.includes(index));preview=await window.room.request('workspace.presentation.read',{id,revision,slideIndex:target});if(!root.isConnected)return;}
        patches=updated;deletedSlides=[...removed];loaded=preview;if(source.slideOrder?.length)slideOrder=source.slideOrder.every((value,index)=>value===index+1)?[]:[...source.slideOrder];render();if(!await flushDraft())throw new Error('가져온 내용을 현재 편집에 합쳤지만 보관하지 못했습니다. '+draftError);
        importBody.replaceChildren(node('p','field-help','가져온 텍스트를 편집 초안에 보관했습니다. PPTX 파일 사본 저장은 별도로 진행하세요.'));
      }catch(reason){if(root.isConnected)error.textContent=reason.message;}
      finally{busy=false;sync();}
    }
    async function loadProposals(){
      if(busy||!revision)return;busy=true;sync();error.textContent='';proposals.open=true;
      try{const result=await window.room.request('workspace.presentation.proposals',{id,revision});if(!root.isConnected)return;proposalList.replaceChildren();proposalView.replaceChildren();
        for(const item of result.items){const open=node('button','secondary-button',item.title+' · '+item.count+'구간');open.type='button';open.onclick=()=>viewProposal(item.id);proposalList.append(open);}
        if(!result.items.length)proposalList.append(node('p','field-help','이 원본 버전의 검토 대기 제안이 없습니다.'));
      }catch(reason){if(root.isConnected)error.textContent=reason.message;}
      finally{busy=false;sync();}
    }
    async function viewProposal(proposalId){
      if(busy)return;busy=true;sync();error.textContent='';
      try{const item=await window.room.request('workspace.presentation.proposal.get',{id,revision,proposalId});if(!root.isConnected)return;proposalView.replaceChildren();proposalView.append(node('h3','',item.title));
        const selected=new Set(item.selectedIndexes??item.edits.map((_,index)=>index)),choices=[];
        for(const [index,edit] of item.edits.entries()){const group=node('div','document-editor'),label=node('label','','슬라이드 '+edit.slideIndex+' · '+edit.label+' · '+editLabel(edit)),choice=node('input'),before=node('textarea'),after=node('textarea');choice.type='checkbox';choice.checked=selected.has(index);choice.disabled=item.status!=='pending';choice.onchange=()=>{if(choice.checked)selected.add(index);else selected.delete(index);updateSelection();};choices.push(choice);label.prepend(choice);before.rows=after.rows=2;before.readOnly=after.readOnly=true;before.value=edit.before;after.value=edit.text;before.setAttribute('aria-label','변경 전');after.setAttribute('aria-label','제안 내용');group.append(label,node('span','field-help','변경 전'),before,node('span','field-help','제안 내용'),after);proposalView.append(group);}
        const apply=node('button','secondary-button'),selectionStatus=node('p','field-help');
        function updateSelection(){apply.disabled=!selected.size;apply.textContent='선택한 '+selected.size+'구간 적용하고 제안 닫기';selectionStatus.textContent='전체 '+item.edits.length+'구간 중 '+selected.size+'구간 선택. 선택하지 않은 제안 구간은 적용하지 않고 함께 검토 종료합니다.';}
        if(item.status==='pending'){const actions=node('div','detail-actions'),reject=node('button','secondary-button','제안 거절'),all=node('button','secondary-button','전체 선택'),none=node('button','secondary-button','선택 해제');apply.type=reject.type=all.type=none.type='button';all.onclick=()=>{choices.forEach((choice,index)=>{choice.checked=true;selected.add(index);});updateSelection();};none.onclick=()=>{choices.forEach(choice=>choice.checked=false);selected.clear();updateSelection();};apply.onclick=()=>resolveProposal(item,true,[...selected].sort((a,b)=>a-b));reject.onclick=()=>resolveProposal(item,false);actions.append(all,none,apply,reject);updateSelection();proposalView.append(node('p','field-help','원본은 유지합니다. 기존 편집과 충돌하면 적용하지 않으며 사본 저장은 별도로 진행하세요.'),selectionStatus,actions);}
        else proposalView.append(node('p','field-help','이미 처리한 제안입니다. 목록을 다시 열어주세요.'));
      }catch(reason){if(root.isConnected)error.textContent=reason.message;}
      finally{busy=false;sync();}
    }
    async function resolveProposal(item,approved,selectedIndexes=[]){
      if(busy||!loaded)return;busy=true;sync();error.textContent='';
      try{
        if(approved){
          if(!selectedIndexes.length)throw new Error('적용할 텍스트 구간을 하나 이상 선택해주세요.');
          if(!draftReady||loaded.readOnlyReason)throw new Error('현재 초안 보관 상태와 원본의 읽기 전용 여부를 확인해주세요.');
          if(selectedIndexes.some(index=>deletedSlides.includes(item.edits[index].slideIndex)))throw new Error('삭제한 슬라이드의 제안입니다. 해당 슬라이드를 복원한 뒤 적용해주세요.');
          const updated=new Map(patches);
          for(const index of selectedIndexes){const edit=item.edits[index],identity=key(edit.slideIndex,edit.textIndex,edit.target),current=updated.get(identity);if(current&&(!!current.removeParagraph!==!!edit.removeParagraph||current.text!==edit.before&&current.text!==edit.text))throw new Error('슬라이드 '+edit.slideIndex+'의 '+editLabel(edit)+'에 다른 사용자 편집이 있습니다. 현재 편집을 유지합니다.');updated.set(identity,copyEdit(edit));}
          await checkNoteConflicts(updated);
          if(updated.size>1000||[...updated.values()].reduce((sum,edit)=>sum+edit.text.length,0)>200000)throw new Error('제안을 합치면 누적 편집 한도를 넘습니다. 현재 편집을 유지합니다.');
          patches=updated;render();if(!await flushDraft())throw new Error('제안을 현재 편집에 반영했지만 보관하지 못했습니다. 제안은 대기로 유지합니다. '+draftError);
        }
        await window.room.request('workspace.presentation.proposal.resolve',{id,revision,proposalId:item.id,approved,...(approved?{expectedRevision:draftRevision,selectedIndexes}:{})});
        if(root.isConnected){proposalView.replaceChildren(node('p','field-help',approved?'제안을 편집 초안에 보관했습니다. 파일로 저장하려면 별도 사본 저장을 사용하세요.':'제안을 거절했습니다. 현재 편집과 원본은 유지합니다.'));proposalList.replaceChildren(node('p','field-help','목록을 다시 열면 남은 제안을 확인할 수 있습니다.'));}
      }catch(reason){if(root.isConnected)error.textContent=reason.message;}
      finally{busy=false;sync();}
    }
    function prepareMerge(edit,baseRevision){
      if(busy||!loaded||!draftReady||loaded.readOnlyReason||edit.removeParagraph)return;
      historyView.querySelector('[data-presentation-merge]')?.remove();
      const pane=node('section','dialog-form'),heading=node('h4','','현재 원본에 텍스트 수동 병합'),pickLabel=node('label','','현재 슬라이드의 대상 구간'),pick=node('select'),before=node('textarea'),after=node('textarea'),notice=node('p','field-help'),apply=node('button','secondary-button','비교한 텍스트를 대상 구간에 적용'),cancel=node('button','secondary-button','병합 검토 닫기');
      const slideIndex=loaded.slideIndex,base=revision,stamp=signature(),choices=[...fields.map(item=>({...item,target:'slide'})),...noteFields.map(item=>({...item,target:'notes'}))].filter(item=>!item.field.readOnly&&!item.input.readOnly&&!item.field.newParagraph&&!(item.target==='notes'&&[...patches.values()].some(edit=>edit.target==='notes'&&edit.slideIndex===slideIndex&&edit.removeParagraph&&edit.textIndex===item.field.paragraphStart)));
      pane.dataset.presentationMerge='true';pickLabel.append(pick);pick.append(node('option','','대상 구간을 직접 선택하세요.'));pick.firstChild.value='';
      choices.forEach((item,index)=>{const option=node('option','',(item.target==='notes'?'발표자 노트':'슬라이드 본문')+' · 구간 '+(item.field.index+1)+' · '+(item.field.label||'텍스트'));option.value=String(index);pick.append(option);});
      before.rows=after.rows=4;before.readOnly=after.readOnly=true;before.setAttribute('aria-label','선택한 현재 구간의 편집 내용');after.setAttribute('aria-label','과거 초안에서 옮길 텍스트');after.value=edit.text;apply.type=cancel.type='button';apply.disabled=true;notice.setAttribute('role','status');notice.textContent='과거 원본 '+baseRevision+'의 슬라이드 '+edit.slideIndex+' · '+editLabel(edit)+'를 현재 원본 '+base+'의 슬라이드 '+slideIndex+'에 옮깁니다. 순서·삭제·문단 삭제·서식은 옮기지 않습니다. 원래 텍스트와 좌표의 동일성을 자동 추정하지 않습니다.';
      pick.onchange=()=>{const chosen=pick.value===''?null:choices[Number(pick.value)];before.value=chosen?(patches.get(key(slideIndex,chosen.field.index,chosen.target))?.text??chosen.field.text):'';apply.disabled=!chosen;};
      cancel.onclick=()=>{if(!busy)pane.remove();};
      apply.onclick=async()=>{
        if(busy||pick.value==='')return;const chosen=choices[Number(pick.value)];if(!chosen)return;
        if(revision!==base||loaded?.slideIndex!==slideIndex||signature()!==stamp||!pane.isConnected){notice.textContent='검토 중 현재 원본·슬라이드·편집이 변경됐습니다. 병합 검토를 다시 열어주세요.';return;}
        if(!confirm('위의 현재 내용과 과거 초안 텍스트를 비교했나요? 선택한 한 구간의 현재 편집을 과거 텍스트로 바꾸고 현재 원본의 초안에 보관합니다. 원본 PPTX와 과거 초안은 유지합니다.'))return;
        busy=true;sync();pick.disabled=apply.disabled=cancel.disabled=true;error.textContent='';let applied=false;
        try{
          const fresh=await window.room.request('workspace.presentation.read',{id,revision:base,slideIndex});
          const field=(chosen.target==='notes'?fresh.notes?.fields:fresh.fields)?.find(item=>item.index===chosen.field.index);
          if(fresh.readOnlyReason||!field||field.readOnly||field.text!==chosen.field.text)throw new Error('현재 원본의 대상 구간을 다시 확인할 수 없습니다. 기존 편집은 유지합니다.');
          if(revision!==base||loaded?.slideIndex!==slideIndex||signature()!==stamp||!pane.isConnected||!draftReady)throw new Error('원본 확인 중 편집 상태가 변경됐습니다. 병합을 다시 검토하세요.');
          const updated=new Map(patches),identity=key(slideIndex,field.index,chosen.target);
          if(edit.text===field.text)updated.delete(identity);else updated.set(identity,{slideIndex,textIndex:field.index,text:edit.text,...(chosen.target==='notes'?{target:'notes'}:{})});
          await checkNoteConflicts(updated);
          if(updated.size>1000||[...updated.values()].reduce((sum,item)=>sum+item.text.length,0)>200000)throw new Error('병합하면 누적 편집 한도를 넘습니다. 기존 편집은 유지합니다.');
          if(revision!==base||loaded?.slideIndex!==slideIndex||signature()!==stamp||!pane.isConnected)throw new Error('병합 확인 중 편집 상태가 변경됐습니다. 기존 편집은 유지합니다.');
          patches=updated;render();if(!await flushDraft())throw new Error('현재 편집에 텍스트를 반영했지만 초안 보관이 미확인입니다. 현재 입력과 과거 초안은 유지합니다. '+draftError);
          applied=true;pane.remove();error.textContent='';const completed=node('p','field-help','선택한 텍스트를 현재 원본의 초안에 보관했습니다. 배치를 확인하고 PPTX 사본을 별도로 저장하세요.');completed.setAttribute('role','status');historyView.append(completed);
        }catch(reason){error.textContent=reason.message;notice.textContent=reason.message;}
        finally{busy=false;sync();if(pane.isConnected){pick.disabled=cancel.disabled=false;apply.disabled=pick.value==='';}if(applied){const target=(chosen.target==='notes'?noteFields:fields).find(item=>item.field.index===chosen.field.index)?.input;target?.focus();target?.scrollIntoView({block:'nearest'});}}
      };
      pane.append(heading,notice,pickLabel,node('p','field-help','현재 대상 구간'),before,node('p','field-help','옮길 과거 초안 텍스트'),after,apply,cancel);historyView.append(pane);pick.focus();
    }
    async function viewVersion(baseRevision){
      if(busy||!revision)return;busy=true;sync();error.textContent='';
      try{const result=await window.room.request('workspace.presentation.draft.get',{id,revision:baseRevision});if(!root.isConnected)return;historyView.replaceChildren();
        if(!result.draft){historyView.append(node('p','field-help','이 초안은 더 이상 존재하지 않습니다. 목록을 다시 열어주세요.'));return;}
        historyView.append(node('p','field-help','원본 SHA-256: '+baseRevision+' · 초안 버전 '+result.draft.draftRevision));
        if(result.draft.slideOrder?.length)historyView.append(node('p','field-help','보관된 표시 순서(원본 번호): '+result.draft.slideOrder.join(' → ')));
        if(result.draft.deletedSlides?.length)historyView.append(node('p','field-help','사본에서 삭제할 원본 슬라이드: '+result.draft.deletedSlides.join(', ')));
        const exportDraft=node('button','secondary-button','이 보관 초안을 JSON 사본으로 저장');exportDraft.type='button';exportDraft.onclick=()=>exportStoredDraft(baseRevision,result.draft.draftRevision);historyView.append(exportDraft,node('p','field-help','텍스트 편집과 원본 버전 정보만 저장합니다. 원본 PPTX·이미지·서식이 포함된 완성본은 아닙니다. 현재 편집의 사본 저장 여부는 바꾸지 않습니다.'));
        for(const edit of result.draft.edits){const label=node('label','document-editor','슬라이드 '+edit.slideIndex+' · '+editLabel(edit)),text=node('textarea');text.rows=2;text.readOnly=true;text.value=edit.text;label.append(text);historyView.append(label);if(baseRevision!==revision&&!edit.removeParagraph){const merge=node('button','secondary-button','현재 슬라이드의 구간을 선택해 텍스트 병합');merge.type='button';merge.onclick=()=>prepareMerge(edit,baseRevision);historyView.append(merge);}}
        if(!result.draft.edits.length)historyView.append(node('p','field-help','보관된 텍스트 편집이 없습니다.'));
      }catch(reason){if(root.isConnected)error.textContent=reason.message;}
      finally{busy=false;sync();}
    }
    async function exportStoredDraft(baseRevision,expectedRevision){
      if(busy)return;busy=true;sync();error.textContent='';
      try{const result=await window.room.request('workspace.presentation.draft.export',{id,revision:baseRevision,expectedRevision});if(result.saved&&root.isConnected){const notice=node('p','field-help','선택한 보관 초안의 JSON 사본을 저장했습니다. 현재 편집과 원본은 유지합니다.');notice.setAttribute('role','status');historyView.append(notice);}}
      catch(reason){if(root.isConnected)error.textContent=reason.message;}
      finally{busy=false;sync();}
    }
    async function loadVersions(cursor=null){
      if(busy||!revision)return;busy=true;sync();error.textContent='';history.open=true;
      try{const result=await window.room.request('workspace.presentation.draft.list',{id,revision,...(cursor?{cursor}:{})});if(!root.isConnected)return;
        if(!cursor){historyList.replaceChildren();historyView.replaceChildren();}
        for(const item of result.items){const row=node('div','detail-actions'),open=node('button','secondary-button',new Date(item.updatedAt*1000).toLocaleString('ko-KR')+' · '+item.count+'텍스트 구간'+(item.hasOrder?' · 순서 변경':'')+(item.deletedCount?' · 슬라이드 삭제 '+item.deletedCount+'개':'')+' · '+(item.baseRevision===revision?'현재 원본':'이전 원본')+' · '+(item.unsaved?'사본 미저장':'사본 저장됨'));open.type='button';open.title='원본 SHA-256: '+item.baseRevision;open.onclick=()=>viewVersion(item.baseRevision);row.append(open);historyList.append(row);}
        if(!cursor&&!result.items.length)historyList.append(node('p','field-help','보관된 텍스트 편집 초안이 없습니다.'));
        historyCursor=result.nextCursor;historyMore.hidden=!historyCursor;
      }catch(reason){if(root.isConnected)error.textContent=reason.message;}
      finally{busy=false;sync();}
    }
    const draftSnapshot=()=>({edits:[...patches.values()],slideIndex:loaded.slideIndex,slideOrder,deletedSlides,unsaved:signature()!==savedSignature});
    function scheduleDraft(){clearTimeout(draftTimer);draftTimer=setTimeout(()=>{if(root.isConnected)flushDraft();},400);}
    async function flushDraft(){
      clearTimeout(draftTimer);draftTimer=null;
      if(!loaded||!draftReady)return false;
      const snapshot=draftSnapshot(),stamp=JSON.stringify(snapshot);
      const task=draftChain.then(async()=>{
        if(stamp===persisted&&!pendingSave)return true;
        try{
          if(pendingSave&&pendingSave.stamp!==stamp){const receipt=await window.room.request('workspace.presentation.draft.save',pendingSave.packet);draftRevision=receipt.draftRevision;pendingSave=null;}
          if(!pendingSave)pendingSave={stamp,packet:{id,revision,expectedRevision:draftRevision,...snapshot,requestId:crypto.randomUUID().replaceAll('-','')}};
          let result;
          try{result=await window.room.request('workspace.presentation.draft.save',pendingSave.packet);}
          catch(reason){if(!/시간.*초과|timeout|timed out/i.test(reason.message||''))throw reason;pendingSave.uncertain=true;try{result=await window.room.request('workspace.presentation.draft.save',pendingSave.packet);}catch(retryError){if(!/시간.*초과|timeout|timed out/i.test(retryError.message||''))throw retryError;const receipt=await window.room.request('workspace.presentation.draft.get',{id,revision});if(receipt.draft?.lastSaveId!==pendingSave.packet.requestId)throw new Error('초안 저장 응답을 확인하지 못했습니다. 현재 입력과 기존 초안을 유지합니다.');result={draftRevision:receipt.draft.draftRevision};}}
          draftRevision=result.draftRevision;persisted=stamp;pendingSave=null;draftError='';return true;
        }
        catch(reason){if(!pendingSave?.uncertain)pendingSave=null;draftError=reason.message||'초안을 보관하지 못했습니다.';return false;}
        finally{sync();}
      });
      draftChain=task.then(()=>{});return task;
    }
    function sync(){
      root.setAttribute('aria-busy',String(busy));select.disabled=busy;const position=loaded?order().indexOf(loaded.slideIndex):-1;previous.disabled=busy||position<=0;next.disabled=busy||!loaded||position>=order().length-1;save.disabled=busy||!loaded||!!loaded.readOnlyReason;reset.disabled=busy||!loaded||!patches.size&&!slideOrder.length&&!deletedSlides.length;body.inert=busy;
      moveBefore.disabled=busy||!draftReady||!loaded||!!loaded.readOnlyReason||position<=0;moveAfter.disabled=busy||!draftReady||!loaded||!!loaded.readOnlyReason||position>=order().length-1;
      removeSlide.disabled=busy||!draftReady||!loaded||!!loaded.readOnlyReason||order().length<2;restoreSlides.disabled=busy||!draftReady||!deletedSlides.length;
      for(const {input,field}of [...fields,...noteFields]){input.disabled=busy;input.readOnly=!!loaded.readOnlyReason||field.readOnly;}
      if(addParagraph)addParagraph.disabled=busy||!draftReady||!!loaded.readOnlyReason||noteFields.length>=200;
      notesBody.inert=busy;
      for(const action of notesBody.querySelectorAll('button'))if(action!==addParagraph)action.disabled=busy||!draftReady||!!loaded.readOnlyReason;
      retry.hidden=!draftError;retry.disabled=busy||!draftReady;
      historyRefresh.disabled=busy||!revision;historyMore.disabled=busy;history.inert=busy;
      proposalRefresh.disabled=busy||!revision;proposals.inert=busy;
      importButton.disabled=busy||!loaded||!draftReady||!!loaded.readOnlyReason;importView.inert=busy;
      layoutStage.inert=busy;
      if(loaded)status.textContent=(busy?'처리 중… · ':'')+'표시 '+(position+1)+' / '+order().length+' · 원본 슬라이드 '+loaded.slideIndex+' · 삭제 '+deletedSlides.length+'개 · 누적 텍스트 편집 '+patches.size+'구간'+(slideOrder.length?' · 순서 변경':'')+(loaded.readOnlyReason?' · '+loaded.readOnlyReason:' · 원본을 유지하고 편집 초안을 앱에 보관합니다.')+(draftError?' · 초안 보관 실패: '+draftError:'');
    }
    function render(){
      syncOrder();
      body.replaceChildren();fields=[];
      for(const field of loaded.fields){
        const group=node('label','document-editor',field.label+' · 텍스트 '+(field.index+1)+(field.readOnly?' · 자동 필드/읽기 전용':'')),input=node('textarea');input.rows=2;input.maxLength=10000;input.value=patches.get(key(loaded.slideIndex,field.index))?.text??field.text;
        input.oninput=()=>editText(input,field);group.append(input);body.append(group);fields.push({input,field});
      }
      if(!fields.length)body.append(node('p','field-help','이 슬라이드에는 표시할 본문 텍스트 구간이 없습니다. 기존 발표자 노트는 아래에서 확인하세요. 이미지·차트 편집은 지원하지 않습니다.'));
      renderLayout();
      renderNotes();
      sync();
    }
    async function load(slideIndex=1){
      if(busy)return;busy=true;sync();error.textContent='';if(!loaded)status.textContent='슬라이드 텍스트를 읽는 중…';
      try{
        if(loaded&&!await flushDraft())throw new Error('초안을 보관하지 못해 슬라이드 이동을 보류했습니다. 사본 저장 또는 보관 재시도를 사용해주세요.');
        let result=await window.room.request('workspace.presentation.read',{id,slideIndex,...(revision?{revision}:{})});if(!root.isConnected)return;
        if(!revision){
          revision=result.revision;
          try{
            const restored=await window.room.request('workspace.presentation.draft.get',{id,revision});
            if(!root.isConnected)return;
            if(restored.draft){const draft=restored.draft;if(draft.slideOrder?.length&&draft.slideOrder.length!==result.slideCount||draft.deletedSlides?.some(index=>index>result.slideCount)||draft.deletedSlides?.length>=result.slideCount)throw new Error('보관된 슬라이드 순서/삭제 목록과 원본 슬라이드 수가 다릅니다.');slideOrder=draft.slideOrder??[];deletedSlides=draft.deletedSlides??[];patches=new Map(draft.edits.map(item=>[key(item.slideIndex,item.textIndex,item.target),item]));draftRevision=draft.draftRevision;savedSignature=draft.unsaved?'':signature();persisted=JSON.stringify({edits:[...patches.values()],slideIndex:draft.slideIndex,slideOrder,deletedSlides,unsaved:draft.unsaved});if(draft.slideIndex!==result.slideIndex)result=await window.room.request('workspace.presentation.read',{id,revision,slideIndex:draft.slideIndex});}
            draftReady=true;
          }catch(reason){draftError='기존 초안을 확인하지 못해 자동 덮어쓰기를 중지했습니다. '+reason.message;}
        }
        if(!root.isConnected)return;loaded=result;render();scheduleDraft();
      }
      catch(reason){if(root.isConnected){error.textContent=reason.message;if(loaded)select.value=String(loaded.slideIndex);else status.textContent='슬라이드를 읽지 못했습니다. 원본은 유지합니다.';}}
      finally{busy=false;sync();}
    }
    async function exportCopy(){
      if(busy||!loaded||loaded.readOnlyReason)return;busy=true;sync();error.textContent='';const selected=signature();let saved=false;
      try{const result=await window.room.request('workspace.presentation.download',{id,revision,edits:[...patches.values()],slideOrder,deletedSlides});if(result.saved){savedSignature=selected;saved=true;await flushDraft();}}
      catch(reason){if(root.isConnected)error.textContent=reason.message;}
      finally{busy=false;sync();if(saved&&root.isConnected&&!draftError)status.textContent='PPTX 텍스트 편집 사본과 초안을 저장했습니다. 원본은 유지합니다.';}
    }
    select.onchange=()=>load(Number(select.value));root.addEventListener('keydown',event=>{if((event.ctrlKey||event.metaKey)&&event.key.toLowerCase()==='s'){event.preventDefault();event.stopPropagation();exportCopy();}});
    sync();queueMicrotask(()=>load());return {element:root,dirty:()=>signature()!==savedSignature,busy:()=>busy,beforeClose:async()=>{
      if(busy)return false;if(!loaded)return true;
      busy=true;sync();
      try{const saved=await flushDraft();if(saved)return true;
        return signature()===savedSignature&&confirm('PPTX 초안을 보관하지 못했습니다. 사본 저장 이후 변경은 없습니다. 미리보기를 닫을까요?');
      }finally{busy=false;sync();}
    }};
  };
})();
