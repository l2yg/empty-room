(() => {
  window.WorkspaceOfficeEditor=({id})=>{
    const node=(tag,text)=>{const element=document.createElement(tag);if(text!==undefined)element.textContent=text;return element;};
    const root=node('section'),help=node('p','본문·각주·미주·머리말·꼬리말·댓글의 기존 텍스트를 수정합니다. 노트/댓글 ID는 내부 연결 번호이며 댓글 작성자·시각은 유지합니다. 머리말/꼬리말 수정은 같은 파트를 공유·상속한 구역에도 반영되며, 표시한 구역은 명시적 연결만 포함합니다. 줄바꿈·탭과 직접 지정한 굵기·기울임·글자 크기·밑줄·글자 색·글꼴·문단 정렬을 편집해 사본으로 저장합니다. 항목/문단 추가와 다른 서식 변경은 지원하지 않습니다.'),tools=node('div'),rows=node('div'),status=node('p','문서 편집을 불러오는 중…'),error=node('p');
    root.className='document-editor';tools.className='detail-actions';help.className=status.className='field-help';status.setAttribute('role','status');error.className='form-error';error.setAttribute('role','alert');
    let revision=null,page=null,pending=false,closed=false,savedKey=null,draftRevision=0,storedDraft=null,saveAttempt=null,draftReady=false,reviewState=null,autosave=null,autoReady=false,autoStamp=null;
    const edits=new Map(),inputs=[],invalidInputs=new Set();
    const key=()=>JSON.stringify([...edits.values()].sort((first,last)=>first.index-last.index));
    const dirty=()=>invalidInputs.size>0||edits.size>0&&key()!==savedKey;
    const underlineOptions=[['none','없음'],['single','한 줄'],['words','단어만'],['double','두 줄'],['thick','굵은 줄'],['dotted','점선'],['dottedHeavy','굵은 점선'],['dash','파선'],['dashedHeavy','굵은 파선'],['dashLong','긴 파선'],['dashLongHeavy','굵은 긴 파선'],['dotDash','일점 쇄선'],['dashDotHeavy','굵은 일점 쇄선'],['dotDotDash','이점 쇄선'],['dashDotDotHeavy','굵은 이점 쇄선'],['wave','물결'],['wavyHeavy','굵은 물결'],['wavyDouble','두 줄 물결']];
    const alignmentOptions=[['left','왼쪽'],['start','시작 방향 (Office 2010+)'],['center','가운데'],['right','오른쪽'],['end','끝 방향 (Office 2010+)'],['both','양쪽'],['distribute','균등 배분'],['numTab','목록 탭'],['mediumKashida','중간 카시다'],['highKashida','긴 카시다'],['lowKashida','짧은 카시다'],['thaiDistribute','태국어 배분']];
    const lineSummary=value=>value===null?'상속':value.rule==='auto'?'자동 '+value.value/240+'배':value.rule==='exact'?'고정 '+value.value/20+'pt':value.rule==='atLeast'?'최소 '+value.value/20+'pt':'규칙 상속 · 원본 값 '+value.value;
    const indentOptions=[['indentLeft','왼쪽 들여쓰기'],['indentRight','오른쪽 들여쓰기'],['indentStart','시작 방향 들여쓰기 (Office 2010+)'],['indentEnd','끝 방향 들여쓰기 (Office 2010+)'],['indentFirstLine','첫 줄 들여쓰기'],['indentHanging','내어쓰기']];
    const highlightOptions=[['none','강조 없음'],['yellow','노랑'],['green','초록'],['cyan','청록'],['magenta','자홍'],['blue','파랑'],['red','빨강'],['white','흰색'],['black','검정'],['darkBlue','진한 파랑'],['darkCyan','진한 청록'],['darkGreen','진한 초록'],['darkMagenta','진한 자홍'],['darkRed','진한 빨강'],['darkYellow','진한 노랑'],['darkGray','진한 회색'],['lightGray','밝은 회색']];
    const positionOptions=[['baseline','기준선'],['superscript','위 첨자'],['subscript','아래 첨자']];
    const styleNames=['bold','italic','strike','doubleStrike','verticalAlignment','fontSize','underline','color','fontFamily','highlight','alignment','spaceBefore','spaceAfter','lineSpacing',...indentOptions.map(([name])=>name)];
    const styleSummary=edit=>styleNames.filter(name=>Object.hasOwn(edit||{},name)).map(name=>({bold:'굵기',italic:'기울임',strike:'단일 취소선',doubleStrike:'이중 취소선',verticalAlignment:'첨자 위치',fontSize:'글자 크기',underline:'밑줄',color:'글자 색',fontFamily:'글꼴',highlight:'텍스트 강조색',alignment:'문단 정렬',spaceBefore:'문단 앞 간격',spaceAfter:'문단 뒤 간격',lineSpacing:'줄간격',...Object.fromEntries(indentOptions)}[name])+': '+(edit[name]===null?'상속':name==='verticalAlignment'?positionOptions.find(([value])=>value===edit[name])?.[1]??edit[name]:name==='highlight'?highlightOptions.find(([value])=>value===edit[name])?.[1]??edit[name]:name==='lineSpacing'?lineSummary(edit[name]):name==='alignment'?alignmentOptions.find(([value])=>value===edit[name])?.[1]??edit[name]:name==='fontFamily'?edit[name]:['fontSize','spaceBefore','spaceAfter'].includes(name)||name.startsWith('indent')?edit[name]+'pt':name==='color'?edit[name]==='auto'?'자동':'#'+edit[name]:name==='underline'?underlineOptions.find(([value])=>value===edit[name])?.[1]??edit[name]:edit[name]?'켬':'끔')).join(' · ')||'서식 원본 유지';
    const button=(text,action)=>{const element=node('button',text);element.type='button';element.className='secondary-button';element.onclick=action;return element;};
    const previous=button('이전 50구간',()=>load(Math.max(0,page.offset-50))),next=button('다음 50구간',()=>load(page.nextOffset)),refresh=button('원본 다시 확인',()=>{if(pending||dirty()&&!confirm('현재 편집을 버리고 원본을 다시 확인할까요?'))return;load(0,true);}),save=button('DOCX 편집 사본 저장',download);
    const keep=button('초안 보관',keepDraft),restore=button('보관 초안 불러오기',restoreDraft),autoRetry=button('자동 보관 재시도',()=>autosave?.retry()),draftStatus=node('p','본문 편집은 잠시 입력을 멈추면 자동 보관합니다. DOCX 사본 저장은 별도입니다.');draftStatus.className='field-help';draftStatus.setAttribute('role','status');
    const proposals=button('모델 제안 확인',listProposals),proposalPanel=node('section'),proposalList=node('div'),proposalReview=node('div');proposalPanel.hidden=true;proposalPanel.append(node('h3','DOCX 편집 제안'),proposalList,proposalReview);
    const history=button('모든 원본 버전의 초안',()=>loadHistory()),historyPanel=node('section'),historyRows=node('div'),historyPreview=node('div');let historyCursor=null,historyRecord=null,historyOffset=0;historyPanel.hidden=true;historyPanel.append(node('h3','원본 버전별 보관 초안'),node('p','이전 원본의 편집은 읽기 전용으로 확인합니다. 현재 원본에 자동 반영하지 않습니다.'),historyRows,historyPreview);
    const historyMore=button('초안 더 보기',()=>loadHistory(true)),mergePanel=node('section');let mergeState=null;mergePanel.hidden=true;historyPanel.append(historyMore,mergePanel);
    tools.append(previous,next,refresh,save,keep,restore,autoRetry,proposals,history);root.append(help,tools,status,error,draftStatus,proposalPanel,historyPanel,rows);
    function stamp(data){return JSON.stringify([data.revision??data.baseRevision,data.edits,data.offset,data.unsaved]);}
    function trackStored(data){autoStamp=stamp(data);autoReady=true;autosave?.reset();}
    function sync(){const locked=pending||!!autosave?.busy,invalid=invalidInputs.size>0;root.setAttribute('aria-busy',String(locked));previous.disabled=locked||invalid||!page||!page.offset;next.disabled=locked||invalid||!page||page.nextOffset===null;refresh.disabled=locked;save.disabled=locked||invalid||!edits.size;keep.disabled=locked||invalid||!revision||!draftReady;restore.disabled=proposals.disabled=history.disabled=locked||invalid||!revision;autoRetry.hidden=!autosave?.failed;autoRetry.disabled=locked||invalid||!revision||!draftReady;for(const input of inputs)input.disabled=pending||input.dataset.locked==='true';for(const panel of [proposalPanel,historyPanel])for(const control of panel.querySelectorAll('button,input,select'))control.disabled=locked||invalid||control.dataset.locked==='true';historyMore.disabled=locked||invalid||!historyCursor;if(invalid){error.textContent='줄간격의 범위와 단위를 수정하거나 원본 유지·상속을 선택해주세요. 오류 입력은 보관하지 않았으며 저장과 페이지 전환을 막았습니다.';draftStatus.textContent='줄간격 입력 오류 · 자동 보관을 멈췄습니다.';}if(!pending&&!invalid)autosave?.kick();}
    function render(){
      rows.replaceChildren();inputs.length=0;invalidInputs.clear();
      for(const field of page.fields){
        const kind=field.part==='footnotes'?'각주 ID '+field.noteId:field.part==='endnotes'?'미주 ID '+field.noteId:field.part==='comments'?'댓글 ID '+field.commentId:field.part==='headers'||field.part==='footers'?(field.sectionLabel||(field.part==='headers'?'머리말':'꼬리말'))+(field.referenceCount>1?' · 공유 '+field.referenceCount+'개 연결':''):'본문';
        const label=node('label',kind+' · 구간 '+(field.index+1)+(field.noteType&&field.noteType!=='normal'?' · 구분선/안내':'')+(field.editable?'':' · 읽기 전용')),input=node('textarea');input.rows=2;input.maxLength=10000;input.readOnly=!field.editable;input.value=edits.get(field.index)?.text??field.text;
        const update=change=>{const edit={index:field.index,original:field.text,text:input.value,...edits.get(field.index),...change};if(edit.text===field.text&&!styleNames.some(name=>Object.hasOwn(edit,name)))edits.delete(field.index);else edits.set(field.index,edit);error.textContent='';autosave?.request();sync();};
        input.oninput=()=>update({text:input.value});
        label.append(input);rows.append(label);inputs.push(input);
        if(field.styleEditable){
          const controls=node('div');controls.className='detail-actions';
          for(const [name,title]of [['bold','굵기'],['italic','기울임']]){
            const wrapper=node('label',title),select=node('select');
            for(const [value,text]of [['original','원본 유지'],['true','켬'],['false','끔'],['inherit','상속']]){const option=node('option',text);option.value=value;select.append(option);}
            const edit=edits.get(field.index);select.value=Object.hasOwn(edit||{},name)?edit[name]===null?'inherit':String(edit[name]):'original';
            select.onchange=()=>{if(select.value==='original'){const current=edits.get(field.index);if(current)delete current[name];update({});}else update({[name]:select.value==='inherit'?null:select.value==='true'});};
            wrapper.append(select,node('span',' · 원본 '+(field.style[name]===null?'상속':field.style[name]?'켬':'끔')));controls.append(wrapper);inputs.push(select);
          }
          const sizeLabel=node('label','글자 크기'),mode=node('select'),size=node('input');size.type='number';size.min='1';size.max='400';size.step='0.5';size.setAttribute('aria-label','글자 크기(pt), 1~400, 0.5 단위');
          for(const [value,text]of [['original','원본 유지'],['custom','직접 지정'],['inherit','상속']]){const option=node('option',text);option.value=value;mode.append(option);}
          const sizeEdit=edits.get(field.index);mode.value=Object.hasOwn(sizeEdit||{},'fontSize')?sizeEdit.fontSize===null?'inherit':'custom':'original';size.value=String(sizeEdit?.fontSize??field.style.fontSize??12);
          const lockSize=()=>{size.dataset.locked=String(mode.value!=='custom');size.disabled=pending||mode.value!=='custom';};
          mode.onchange=()=>{if(mode.value==='original'){const current=edits.get(field.index);if(current)delete current.fontSize;update({});}else if(mode.value==='inherit')update({fontSize:null});else{size.value=String(edits.get(field.index)?.fontSize??(field.style.fontSize>=1&&field.style.fontSize<=400?field.style.fontSize:12));update({fontSize:Number(size.value)});}lockSize();};
          size.onchange=()=>{const value=Number(size.value);if(!Number.isFinite(value)||value<1||value>400||!Number.isInteger(value*2)){size.value=String(edits.get(field.index)?.fontSize??12);error.textContent='글자 크기는 1~400pt의 0.5pt 단위로 입력해주세요.';return;}update({fontSize:value});};
          sizeLabel.append(mode,size,node('span','pt · 원본 '+(field.style.fontSize==null?'상속':field.style.fontSize+'pt')));controls.append(sizeLabel);inputs.push(mode,size);lockSize();
          const underlineLabel=node('label','밑줄'),underline=node('select');
          for(const [value,text]of [['original','원본 유지'],['inherit','상속'],...underlineOptions]){const option=node('option',text);option.value=value;underline.append(option);}
          const underlineEdit=edits.get(field.index);underline.value=Object.hasOwn(underlineEdit||{},'underline')?underlineEdit.underline===null?'inherit':underlineEdit.underline:'original';
          underline.onchange=()=>{if(underline.value==='original'){const current=edits.get(field.index);if(current)delete current.underline;update({});}else update({underline:underline.value==='inherit'?null:underline.value});};
          underlineLabel.append(underline,node('span',' · 원본 '+(field.style.underline==null?'상속':underlineOptions.find(([value])=>value===field.style.underline)?.[1]??field.style.underline)));controls.append(underlineLabel);inputs.push(underline);
          const colorLabel=node('label','글자 색'),colorMode=node('select'),color=node('input');color.type='color';color.setAttribute('aria-label','직접 지정할 글자 색');
          for(const [value,text]of [['original','원본 유지'],['custom','직접 지정'],['auto','자동 색'],['inherit','상속']]){const option=node('option',text);option.value=value;colorMode.append(option);}
          const colorEdit=edits.get(field.index);colorMode.value=Object.hasOwn(colorEdit||{},'color')?colorEdit.color===null?'inherit':colorEdit.color==='auto'?'auto':'custom':'original';
          const currentColor=()=>edits.get(field.index)?.color??field.style.color;color.value='#'+(/^[0-9a-f]{6}$/i.test(currentColor()||'')?currentColor():'000000');
          const lockColor=()=>{color.dataset.locked=String(colorMode.value!=='custom');color.disabled=pending||colorMode.value!=='custom';};
          colorMode.onchange=()=>{if(colorMode.value==='original'){const current=edits.get(field.index);if(current)delete current.color;update({});}else update({color:colorMode.value==='inherit'?null:colorMode.value==='auto'?'auto':color.value.slice(1).toUpperCase()});lockColor();};
          color.oninput=()=>{if(colorMode.value==='custom'&&/^#[0-9a-f]{6}$/i.test(color.value))update({color:color.value.slice(1).toUpperCase()});};
          const theme=Object.entries(field.style.colorTheme||{}).map(([name,value])=>name+'='+value).join(', ');
          colorLabel.append(colorMode,color,node('span',' · 원본 '+(theme?'테마 '+theme+(field.style.color?' · 대체 '+field.style.color:''):field.style.color==null?'상속':field.style.color==='auto'?'자동':'#'+field.style.color)));controls.append(colorLabel);inputs.push(colorMode,color);lockColor();
          const fontLabel=node('label','글꼴'),fontMode=node('select'),font=node('input');font.type='text';font.maxLength=128;font.setAttribute('aria-label','네 문자권에 동일하게 적용할 글꼴 이름');
          for(const [value,text]of [['original','원본 유지'],['custom','직접 지정'],['inherit','상속']]){const option=node('option',text);option.value=value;fontMode.append(option);}
          const fontEdit=edits.get(field.index);fontMode.value=Object.hasOwn(fontEdit||{},'fontFamily')?fontEdit.fontFamily===null?'inherit':'custom':'original';
          font.value=fontEdit?.fontFamily??field.style.fontFamily??field.style.fonts?.ascii??field.style.fonts?.eastAsia??'Arial';
          const lockFont=()=>{font.dataset.locked=String(fontMode.value!=='custom');font.disabled=pending||fontMode.value!=='custom';};
          const validFont=value=>value.length>=1&&Array.from(value).length<=128&&value===value.trim()&&!/[\u0000-\u001f\u007f-\u009f\ud800-\udfff\ufffe\uffff]/u.test(value);
          const applyFont=()=>{if(!validFont(font.value)){font.value=edits.get(field.index)?.fontFamily??field.style.fontFamily??'Arial';error.textContent='글꼴 이름은 양끝 공백·제어 문자 없는 1~128자로 입력해주세요.';return false;}update({fontFamily:font.value});return true;};
          fontMode.onchange=()=>{if(fontMode.value==='original'){const current=edits.get(field.index);if(current)delete current.fontFamily;update({});}else if(fontMode.value==='inherit')update({fontFamily:null});else applyFont();lockFont();};font.onchange=applyFont;font.onkeydown=event=>{if(event.key==='Enter'){event.preventDefault();applyFont();}};
          const fontDetails=Object.entries(field.style.fonts||{}).map(([name,value])=>name+'='+value).join(', ');
          fontLabel.append(fontMode,font,node('span',' · 원본 '+(fontDetails||'상속')));controls.append(fontLabel);inputs.push(fontMode,font);lockFont();
          rows.append(node('p','글꼴 직접 지정은 네 문자권에 같은 이름을 적용하고 글꼴 테마 연결을 제거합니다. 설치 여부와 글리프 지원은 확인하지 않습니다. 입력 후 다른 곳으로 이동하거나 Enter를 눌러 적용하세요.'));
          rows.append(node('p','글자 색의 직접 지정/자동 색은 기존 색 테마 속성을 제거합니다. 원본 유지는 테마를 보존하고 상속은 직접 색 요소를 제거합니다.'));
          const highlightWrapper=node('label','텍스트 강조색'),highlight=node('select');
          for(const [value,text]of [['original','원본 유지'],['inherit','상속'],...highlightOptions]){const option=node('option',text);option.value=value;highlight.append(option);}
          const highlightEdit=edits.get(field.index);highlight.value=Object.hasOwn(highlightEdit||{},'highlight')?highlightEdit.highlight===null?'inherit':highlightEdit.highlight:'original';
          highlight.onchange=()=>{if(highlight.value==='original'){const current=edits.get(field.index);if(current)delete current.highlight;update({});}else update({highlight:highlight.value==='inherit'?null:highlight.value});};
          highlightWrapper.append(highlight,node('span',' · 원본 '+(field.style.highlight==null?'상속':highlightOptions.find(([value])=>value===field.style.highlight)?.[1]??field.style.highlight)));controls.append(highlightWrapper);inputs.push(highlight);
          const strikeControls=new Map();
          for(const [name,title]of [['strike','단일 취소선'],['doubleStrike','이중 취소선']]){
            const wrapper=node('label',title),select=node('select'),other=name==='strike'?'doubleStrike':'strike';
            for(const [value,text]of [['original','원본 유지'],['true','직접 켬'],['false','직접 끔'],['inherit','상속']]){const option=node('option',text);option.value=value;select.append(option);}
            const edit=edits.get(field.index);select.value=Object.hasOwn(edit||{},name)?edit[name]===null?'inherit':String(edit[name]):'original';strikeControls.set(name,select);
            select.onchange=()=>{if(select.value==='original'){const current=edits.get(field.index);if(current){delete current.strike;delete current.doubleStrike;}for(const control of strikeControls.values())control.value='original';update({});}else if(select.value==='inherit')update({[name]:null});else{strikeControls.get(other).value='inherit';update({[name]:select.value==='true',[other]:null});}};
            wrapper.append(select,node('span',' · 원본 '+(field.style[name]==null?'상속':field.style[name]?'켬':'끔')));controls.append(wrapper);inputs.push(select);
          }
          const positionWrapper=node('label','첨자 위치'),position=node('select'),positionEdit=edits.get(field.index);
          for(const [value,text]of [['original','원본 유지'],['inherit','상속'],...positionOptions]){const option=node('option',text);option.value=value;position.append(option);}
          position.value=Object.hasOwn(positionEdit||{},'verticalAlignment')?positionEdit.verticalAlignment===null?'inherit':positionEdit.verticalAlignment:'original';position.onchange=()=>{if(position.value==='original'){const current=edits.get(field.index);if(current)delete current.verticalAlignment;update({});}else update({verticalAlignment:position.value==='inherit'?null:position.value});};positionWrapper.append(position,node('span',' · 원본 '+(field.style.verticalAlignment==null?'상속':positionOptions.find(([value])=>value===field.style.verticalAlignment)?.[1]??field.style.verticalAlignment)));controls.append(positionWrapper);inputs.push(position);
          rows.append(node('p','취소선을 직접 켜거나 끄면 반대 종류의 직접 설정은 상속으로 바꿉니다. 원본 유지 선택은 두 취소선 편집을 함께 되돌립니다. 직접 끔은 해당 종류의 설정이며 계산된 전체 상속 결과를 뜻하지 않습니다. 첨자는 위치 속성만 바꾸며 글자 크기/이동량은 유지합니다.'));
          rows.append(controls,node('p','직접 지정한 문자 서식만 바꿉니다. 크기는 입력 후 다른 곳으로 이동하거나 Enter를 눌러 적용합니다. 스타일·테마의 실제 표시와 복합 문자용 서식은 계산하지 않습니다.'+(field.runTextCount>1?' 같은 run의 '+field.runTextCount+'개 텍스트 구간에 함께 적용됩니다. 서로 다른 서식 요청은 저장할 수 없습니다.':'')));
          size.onkeydown=event=>{if(event.key==='Enter'){event.preventDefault();size.onchange();}};
        }
        if(field.paragraphStyleEditable){
          const wrapper=node('label','문단 정렬'),alignment=node('select');
          for(const [value,text]of [['original','원본 유지'],['inherit','상속'],...alignmentOptions]){const option=node('option',text);option.value=value;alignment.append(option);}
          const edit=edits.get(field.index);alignment.value=Object.hasOwn(edit||{},'alignment')?edit.alignment===null?'inherit':edit.alignment:'original';
          alignment.onchange=()=>{if(alignment.value==='original'){const current=edits.get(field.index);if(current)delete current.alignment;update({});}else update({alignment:alignment.value==='inherit'?null:alignment.value});};
          wrapper.append(alignment,node('span',' · 원본 '+(field.paragraphStyle.alignment===null?'상속':alignmentOptions.find(([value])=>value===field.paragraphStyle.alignment)?.[1]??field.paragraphStyle.alignment)));rows.append(wrapper,node('p','구간 '+(field.paragraphFirstIndex+1)+'부터 같은 문단의 '+field.paragraphTextCount+'개 텍스트 구간에 함께 적용합니다. 서로 다른 정렬 요청은 저장할 수 없습니다.'));inputs.push(alignment);
        }
        if(field.paragraphSpacingEditable){
          const controls=node('div');controls.className='detail-actions';
          for(const [name,title]of [['spaceBefore','문단 앞 간격'],['spaceAfter','문단 뒤 간격']]){
            const wrapper=node('label',title),mode=node('select'),amount=node('input');
            for(const [value,text]of [['original','원본 유지'],['custom','직접 지정'],['inherit','상속']]){const option=node('option',text);option.value=value;mode.append(option);}
            const edit=edits.get(field.index);mode.value=Object.hasOwn(edit||{},name)?edit[name]===null?'inherit':'custom':'original';
            amount.type='number';amount.min='0';amount.max='1584';amount.step='0.05';amount.setAttribute('aria-label',title+' (pt)');amount.value=String(edit?.[name]??field.paragraphSpacing[name]??0);amount.dataset.locked=String(mode.value!=='custom');
            mode.onchange=()=>{amount.dataset.locked=String(mode.value!=='custom');if(mode.value==='original'){const current=edits.get(field.index);if(current)delete current[name];update({});}else if(mode.value==='inherit')update({[name]:null});else amount.onchange();sync();};
            amount.onchange=()=>{const value=Number(amount.value);if(mode.value!=='custom')return;if(amount.value===''||!Number.isFinite(value)||value<0||value>1584||Math.abs(value*20-Math.round(value*20))>=0.0000001){error.textContent=title+'은 0~1584pt의 0.05pt 단위로 입력해주세요.';amount.value=String(edits.get(field.index)?.[name]??field.paragraphSpacing[name]??0);return;}update({[name]:value});};
            amount.onkeydown=event=>{if(event.key==='Enter'){event.preventDefault();amount.onchange();}};
            wrapper.append(mode,amount,node('span','pt · 원본 '+(field.paragraphSpacing[name]===null?'상속':field.paragraphSpacing[name]+'pt')));controls.append(wrapper);inputs.push(mode,amount);
          }
          rows.append(controls,node('p','문단 앞뒤 간격은 같은 문단 전체에 적용합니다. 직접 지정하면 해당 방향의 자동·줄 단위 간격을 대체하며, 상속은 해당 방향의 직접 설정을 제거합니다. 줄간격은 유지합니다.'));
          if(Object.keys(field.paragraphSpacing.attributes||{}).some(name=>name.endsWith('Lines')||name.endsWith('Autospacing')))rows.append(node('p','원본에 자동 또는 줄 단위 문단 간격 설정이 있습니다. 표시한 pt 값은 직접 속성이며 실제 배치 간격과 다를 수 있습니다.'));
        }
        if(field.lineSpacingEditable){
          const wrapper=node('label','줄간격'),mode=node('select'),rule=node('select'),amount=node('input'),unit=node('span'),source=field.paragraphSpacing.lineSpacing,edit=edits.get(field.index),current=edit?.lineSpacing??source;
          for(const [value,text]of [['original','원본 유지'],['custom','직접 지정'],['inherit','상속']]){const option=node('option',text);option.value=value;mode.append(option);}
          for(const [value,text]of [['auto','자동 배수'],['exact','고정 높이'],['atLeast','최소 높이']]){const option=node('option',text);option.value=value;rule.append(option);}
          mode.value=Object.hasOwn(edit||{},'lineSpacing')?edit.lineSpacing===null?'inherit':'custom':'original';rule.value=current?.rule||'auto';
          amount.type='number';amount.min='0';amount.step='any';amount.value=String(current?.value!==undefined?current.value/(rule.value==='auto'?240:20):1);
          const lock=()=>{const disabled=mode.value!=='custom';rule.dataset.locked=amount.dataset.locked=String(disabled);unit.textContent=rule.value==='auto'?'배 (1/240배 단위)':'pt (0.05pt 단위)';amount.max=rule.value==='auto'?'132':'1584';amount.setAttribute('aria-label',rule.value==='auto'?'줄간격 배수':'줄간격 높이 (pt)');};
          const commit=()=>{if(mode.value!=='custom')return;const raw=Number(amount.value)*(rule.value==='auto'?240:20);if(amount.value===''||!Number.isFinite(raw)||raw<0||raw>31680||Math.abs(raw-Math.round(raw))>=0.0000001){invalidInputs.add(amount);amount.setAttribute('aria-invalid','true');sync();return;}invalidInputs.delete(amount);amount.setAttribute('aria-invalid','false');update({lineSpacing:{rule:rule.value,value:Math.round(raw)}});};
          mode.onchange=()=>{lock();if(mode.value!=='custom'){invalidInputs.delete(amount);amount.setAttribute('aria-invalid','false');}if(mode.value==='original'){const stored=edits.get(field.index);if(stored)delete stored.lineSpacing;update({});}else if(mode.value==='inherit')update({lineSpacing:null});else commit();sync();};
          rule.onchange=()=>{const saved=edits.get(field.index)?.lineSpacing;amount.value=String(saved?.rule===rule.value?saved.value/(rule.value==='auto'?240:20):rule.value==='auto'?1:12);lock();commit();sync();};amount.oninput=amount.onchange=commit;amount.onkeydown=event=>{if(event.key==='Enter'){event.preventDefault();commit();}};
          lock();wrapper.append(mode,rule,amount,unit,node('span',' · 원본 '+lineSummary(source)));rows.append(wrapper,node('p','같은 문단 전체의 줄간격을 바꿉니다. 고정 높이가 작으면 글자가 잘릴 수 있습니다. 원본 규칙이 상속이면 실제 배수를 추정하지 않습니다. 문단 앞뒤 간격은 유지합니다.'));inputs.push(mode,rule,amount);
        }
        if(field.paragraphIndentationEditable){
          const controls=node('div');controls.className='detail-actions';
          for(const [name,title]of indentOptions){
            const wrapper=node('label',title),mode=node('select'),amount=node('input'),minimum=['indentFirstLine','indentHanging'].includes(name)?0:-1584;
            for(const [value,text]of [['original','원본 유지'],['custom','직접 지정'],['inherit','상속']]){const option=node('option',text);option.value=value;mode.append(option);}
            const edit=edits.get(field.index);mode.value=Object.hasOwn(edit||{},name)?edit[name]===null?'inherit':'custom':'original';amount.type='number';amount.min=String(minimum);amount.max='1584';amount.step='0.05';amount.setAttribute('aria-label',title+' (pt)');amount.value=String(edit?.[name]??field.paragraphIndentation[name]??0);amount.dataset.locked=String(mode.value!=='custom');
            amount.onchange=()=>{if(mode.value!=='custom')return;const value=Number(amount.value);if(amount.value===''||!Number.isFinite(value)||value<minimum||value>1584||Math.abs(value*20-Math.round(value*20))>=0.0000001){error.textContent=title+'은 '+minimum+'~1584pt의 0.05pt 단위로 입력해주세요. 직전 값으로 되돌렸습니다.';amount.value=String(edits.get(field.index)?.[name]??field.paragraphIndentation[name]??0);return;}update({[name]:value});};
            mode.onchange=()=>{amount.dataset.locked=String(mode.value!=='custom');if(mode.value==='original'){const current=edits.get(field.index);if(current)delete current[name];update({});}else if(mode.value==='inherit')update({[name]:null});else amount.onchange();sync();};amount.onkeydown=event=>{if(event.key==='Enter'){event.preventDefault();amount.onchange();}};
            wrapper.append(mode,amount,node('span','pt · 원본 '+(field.paragraphIndentation[name]===null?'상속':field.paragraphIndentation[name]+'pt')));controls.append(wrapper);inputs.push(mode,amount);
          }
          rows.append(controls,node('p','같은 문단 전체에 적용합니다. 첫 줄 들여쓰기와 내어쓰기는 하나만 직접 지정하세요. 직접 지정은 해당 문자 단위 설정을 대체하며 첫 줄/내어쓰기는 반대쪽 직접 설정도 제거합니다. 좌우와 시작/끝 방향은 별개이며 실제 위치는 문자 방향과 상속에 따라 달라질 수 있습니다.'));
          if(Object.keys(field.paragraphIndentation.attributes||{}).some(name=>name.endsWith('Chars')))rows.append(node('p','원본에 문자 단위 들여쓰기가 있습니다. pt 표시는 직접 속성이며 실제 들여쓰기를 계산한 값이 아닙니다.'));
        }
        if(field.truncated)rows.append(node('p','긴 구간은 앞 10,000자만 표시하며 수정할 수 없습니다.'));
      }
      if(!page.fields.length)rows.append(node('p','이 본문에는 표시할 텍스트 구간이 없습니다.'));
    }
    async function load(offset=0,fresh=false){
      if(pending||closed||invalidInputs.size&&!fresh)return;const first=revision===null;pending=true;error.textContent='';status.textContent='본문 편집 구간 확인 중…';sync();
      try{
        let result=await window.room.request('workspace.officeEdit.read',{id,offset,...(!fresh&&revision?{revision}:{})});if(closed||!root.isConnected)return;
        let stored,draftError=null;
        if(fresh||revision!==result.revision){try{stored=await window.room.request('workspace.officeEdit.draft.get',{id,revision:result.revision});}catch(reason){draftError=reason;}if(closed||!root.isConnected)return;}
        if(fresh){autosave?.reset();edits.clear();savedKey=null;saveAttempt=null;reviewState=null;mergeState=null;mergePanel.hidden=true;proposalPanel.hidden=historyPanel.hidden=true;proposalReview.replaceChildren();historyPreview.replaceChildren();historyRecord=null;}
        if(draftError){draftReady=autoReady=false;draftStatus.textContent='보관 초안을 확인하지 못했습니다. 편집과 사본 저장은 사용할 수 있으며 초안 덮어쓰기는 막았습니다. '+draftError.message;}
        else if(stored){
          draftReady=true;storedDraft=stored.draft?.discarded?null:stored.draft;draftRevision=stored.draft?.draftRevision||0;autoReady=!storedDraft?.edits.length;
          autoStamp=storedDraft?stamp(storedDraft):stamp({revision:result.revision,edits:[],offset:result.offset,unsaved:false});
          draftStatus.textContent=storedDraft?'보관 초안이 있습니다. 불러오기 또는 현재 입력의 초안 보관으로 자동 보관을 시작할 수 있습니다.':'입력한 본문은 자동 보관합니다. DOCX 사본 저장은 별도입니다.';
          if(first&&storedDraft?.edits.length){
            try{
              await window.room.request('workspace.officeEdit.review',{id,revision:result.revision,edits:storedDraft.edits});if(closed||!root.isConnected)return;
              const resumed=storedDraft.offset===result.offset?result:await window.room.request('workspace.officeEdit.read',{id,revision:result.revision,offset:storedDraft.offset});if(closed||!root.isConnected)return;
              for(const edit of storedDraft.edits)edits.set(edit.index,{...edit});result=resumed;savedKey=storedDraft.unsaved?null:key();autoReady=true;draftStatus.textContent='같은 원본의 보관 초안을 확인해 복구했습니다. 이어서 입력하면 자동 보관합니다.';
            }catch(reason){autoReady=false;draftStatus.textContent='보관 초안을 자동 복구하지 못했습니다. 현재 원본 보기와 수동 불러오기를 이용하세요. '+reason.message;}
          }
        }
        revision=result.revision;page=result;render();
        status.textContent=result.readOnlyReason||'문서 '+(page.fields.length?page.offset+1:0)+'–'+(page.offset+page.fields.length)+' / '+page.totalFields+'구간 · 본문·각주·미주·머리말·꼬리말·댓글 순서이며 다른 페이지의 편집도 함께 저장합니다.';
      }catch(reason){if(!closed){error.textContent=reason.message;status.textContent='이전 입력은 유지합니다. 원본이 바뀌었다면 현재 내용을 따로 보관한 뒤 원본 다시 확인을 이용하세요.';}}
      finally{pending=false;if(!closed)sync();}
    }
    async function loadHistory(more=false){
      if(pending||closed||!revision||more&&!historyCursor)return;pending=true;error.textContent='';sync();
      try{
        const result=await window.room.request('workspace.officeEdit.draft.list',{id,revision,...(more?{cursor:historyCursor}:{})});if(closed||!root.isConnected)return;
        historyPanel.hidden=false;if(!more){historyRows.replaceChildren();historyPreview.replaceChildren();historyRecord=null;}
        for(const item of result.items){
          const row=node('div'),label=(item.baseRevision===revision?'현재 원본':'이전 원본')+' '+item.baseRevision.slice(0,12)+' · '+item.count+'구간 · '+new Date(item.updatedAt*1000).toLocaleString('ko-KR');row.className='detail-actions';
          row.append(button(label,()=>openHistory(item)),button('이 초안 삭제',()=>discardHistory(item,row)));historyRows.append(row);
        }
        if(!more&&!result.items.length)historyRows.append(node('p','보관한 DOCX 초안이 없습니다.'));historyCursor=result.nextCursor;
      }catch(reason){if(!closed)error.textContent=reason.message;}
      finally{pending=false;if(!closed)sync();}
    }
    async function openHistory(item){
      if(pending||closed)return;pending=true;error.textContent='';sync();
      try{
        const result=await window.room.request('workspace.officeEdit.draft.get',{id,revision:item.baseRevision});if(closed||!root.isConnected)return;
        if(!result.draft||result.draft.discarded||result.draft.draftRevision!==item.draftRevision)throw new Error('보관 초안이 변경됐습니다. 목록을 다시 확인해주세요.');
        historyRecord=result.draft;historyOffset=0;renderHistory();
      }catch(reason){if(!closed)error.textContent=reason.message;}
      finally{pending=false;if(!closed)sync();}
    }
    function renderHistory(){
      historyPreview.replaceChildren();const stored=historyRecord;if(!stored)return;
      historyPreview.append(node('h4',(stored.baseRevision===revision?'현재 원본':'이전 원본')+' 보관 내용 · 읽기 전용'));
      for(const edit of stored.edits.slice(historyOffset,historyOffset+50)){
        const group=node('fieldset');group.append(node('legend','문서 구간 '+(edit.index+1)));
        group.append(node('p',styleSummary(edit)));
        for(const [title,text]of [['당시 원문',edit.original],['보관한 편집',edit.text]]){const label=node('label',title),value=node('textarea');value.rows=3;value.readOnly=true;value.value=text;label.append(value);group.append(label);}
        if(stored.baseRevision!==revision)group.append(button('현재 원본으로 옮기기',()=>prepareMerge(stored,edit)));historyPreview.append(group);
      }
      if(!stored.edits.length)historyPreview.append(node('p','변경 텍스트가 없는 초안입니다.'));
      const back=button('이전 50구간',()=>{historyOffset-=50;renderHistory();sync();}),forward=button('다음 50구간',()=>{historyOffset+=50;renderHistory();sync();});back.dataset.locked=String(historyOffset===0);forward.dataset.locked=String(historyOffset+50>=stored.edits.length);historyPreview.append(back,forward);sync();
    }
    function prepareMerge(stored,edit){
      if(pending||closed||!page||!draftReady)return;
      mergePanel.replaceChildren();mergePanel.hidden=false;
      const target=node('select'),label=node('label','현재 화면에서 옮길 대상 구간'),placeholder=node('option','대상 구간을 선택하세요');placeholder.value='';target.append(placeholder);
      for(const field of page.fields.filter(field=>field.editable)){const option=node('option','구간 '+(field.index+1)+' · '+field.text.slice(0,80));option.value=String(field.index);target.append(option);}label.append(target);
      mergeState={sourceRevision:stored.baseRevision,sourceDraftRevision:stored.draftRevision,sourceEdit:{...edit},localKey:key(),baseRevision:revision,target:null,packet:null};
      const original=node('textarea'),current=node('textarea'),incoming=node('textarea');for(const input of [original,current,incoming]){input.readOnly=true;input.rows=4;}incoming.value=edit.text;
      target.onchange=()=>{const field=page.fields.find(field=>field.editable&&String(field.index)===target.value);mergeState.target=field?{index:field.index,original:field.text}:null;original.value=field?.text??'';current.value=field?(edits.get(field.index)?.text??field.text):'';};
      mergePanel.append(node('h4','이전 텍스트를 현재 구간으로 옮기기'),node('p','먼저 본문에서 대상이 있는 페이지를 연 뒤 이전 초안의 옮기기를 누르세요. 번호나 의미를 자동 매핑하지 않으며 현재 구간 전체를 선택한 텍스트로 바꿉니다.'),label);
      for(const [title,input]of [['현재 원본',original],['현재 편집',current],['옮길 텍스트',incoming]]){const wrapper=node('label',title);wrapper.append(input);mergePanel.append(wrapper);}
      mergePanel.append(button('현재 초안에 옮겨 보관',applyMerge),button('옮기기 취소',()=>{mergeState=null;mergePanel.hidden=true;mergePanel.replaceChildren();}));sync();
    }
    async function applyMerge(){
      const state=mergeState;if(pending||closed||!state||!draftReady)return;
      if(!state.target){error.textContent='현재 본문의 편집 가능한 대상 구간을 선택해주세요.';return;}
      if(state.localKey!==key()||state.baseRevision!==revision){error.textContent='대상 선택 후 현재 편집이나 원본이 바뀌었습니다. 옮기기를 다시 열어 비교해주세요.';return;}
      pending=true;error.textContent='';status.textContent='이전 초안과 현재 원본을 확인해 옮기는 중…';sync();
      try{
        const source=await window.room.request('workspace.officeEdit.draft.get',{id,revision:state.sourceRevision});if(closed||!root.isConnected)return;
        const sourceEdit=source.draft?.edits.find(edit=>edit.index===state.sourceEdit.index);
        if(!source.draft||source.draft.discarded||source.draft.draftRevision!==state.sourceDraftRevision||!sourceEdit||sourceEdit.original!==state.sourceEdit.original||sourceEdit.text!==state.sourceEdit.text)throw new Error('이전 초안이 변경되거나 삭제됐습니다. 목록을 다시 확인해주세요.');
        const merged=new Map([...edits].map(([index,edit])=>[index,{...edit}]));merged.set(state.target.index,{...edits.get(state.target.index),...state.target,text:state.sourceEdit.text});
        const changes=[...merged.values()].sort((first,last)=>first.index-last.index);
        await window.room.request('workspace.officeEdit.review',{id,revision,edits:changes});if(closed||!root.isConnected)return;
        const data={id,revision,expectedRevision:draftRevision,edits:changes,offset:page.offset,unsaved:true},signature=JSON.stringify(data);
        if(state.packet?.signature!==signature)state.packet={signature,params:{...data,requestId:crypto.randomUUID().replaceAll('-','')}};
        const result=await window.room.request('workspace.officeEdit.draft.save',state.packet.params);if(closed||!root.isConnected)return;
        edits.clear();for(const [index,edit]of merged)edits.set(index,edit);draftRevision=result.draftRevision;storedDraft={...data,draftRevision};savedKey=null;saveAttempt=null;trackStored(data);mergeState=null;mergePanel.hidden=true;mergePanel.replaceChildren();render();
        status.textContent='선택한 텍스트를 현재 초안에 옮겨 보관했습니다. 이전 초안과 원본은 유지하며 DOCX 사본 저장은 별도입니다.';draftStatus.textContent='이전 텍스트가 반영된 현재 원본의 초안을 보관했습니다.';
      }catch(reason){if(!closed){error.textContent=reason.message;status.textContent='현재 입력과 이전 초안은 유지합니다. 보관 응답을 확인하지 못했다면 같은 대상으로 재시도하거나 보관 초안을 확인하세요.';}}
      finally{pending=false;if(!closed)sync();}
    }
    async function discardHistory(item,row){
      if(pending||closed||!confirm('이 원본 버전의 보관 초안을 삭제할까요? 현재 입력과 원본 DOCX·저장한 사본은 유지합니다.'))return;
      item.discardRequest??=crypto.randomUUID().replaceAll('-','');pending=true;error.textContent='';sync();
      try{
        const result=await window.room.request('workspace.officeEdit.draft.discard',{id,revision:item.baseRevision,expectedRevision:item.draftRevision,requestId:item.discardRequest});if(closed||!root.isConnected)return;
        row.remove();if(historyRecord?.baseRevision===item.baseRevision){historyRecord=null;historyPreview.replaceChildren();}
        if(item.baseRevision===revision){draftRevision=result.draftRevision;draftReady=true;storedDraft=null;saveAttempt=null;autoReady=false;autosave?.reset();}
        draftStatus.textContent='선택한 보관 초안을 삭제했습니다. 현재 입력과 원본·사본은 유지합니다.';
      }catch(reason){if(!closed){error.textContent=reason.message;draftStatus.textContent='삭제 완료를 확인하지 못했습니다. 같은 항목을 재시도하거나 목록을 새로 확인하세요.';}}
      finally{pending=false;if(!closed)sync();}
    }
    async function listProposals(){
      if(pending||closed||!revision)return;pending=true;error.textContent='';status.textContent='모델 제안 확인 중…';sync();
      try{
        const result=await window.room.request('workspace.officeEdit.proposals',{id,revision});if(closed||!root.isConnected)return;
        proposalPanel.hidden=false;proposalList.replaceChildren();proposalReview.replaceChildren();reviewState=null;
        for(const item of result.items)proposalList.append(button(item.title+' · '+item.count+'구간',()=>openProposal(item.id)));
        if(!result.items.length)proposalList.append(node('p','이 원본 버전의 검토 대기 제안이 없습니다.'));
        status.textContent='제안을 열어 원문·현재 편집·제안 내용을 비교하세요. 자동 반영하거나 사본을 저장하지 않습니다.';
      }catch(reason){if(!closed)error.textContent=reason.message;}
      finally{pending=false;if(!closed)sync();}
    }
    async function openProposal(proposalId){
      if(pending||closed)return;pending=true;error.textContent='';status.textContent='제안과 현재 원본 확인 중…';sync();
      try{
        const proposal=await window.room.request('workspace.officeEdit.proposal.get',{id,revision,proposalId});if(closed||!root.isConnected)return;
        if(proposal.status!=='pending')throw new Error('이미 처리한 제안입니다. 모델 제안 확인을 다시 누르세요.');
        await window.room.request('workspace.officeEdit.review',{id,revision,edits:proposal.edits});if(closed||!root.isConnected)return;
        reviewState={proposal,selected:new Set(),offset:0,localKey:key(),packet:null,applied:null};renderProposal();
        status.textContent='반영할 구간을 선택하세요. 선택되지 않은 제안은 편집에 넣지 않습니다.';
      }catch(reason){if(!closed)error.textContent=reason.message;}
      finally{pending=false;if(!closed)sync();}
    }
    function renderProposal(){
      proposalReview.replaceChildren();const state=reviewState;if(!state)return;
      const item=state.proposal,summary=node('p',item.title+' · '+(state.offset+1)+'–'+Math.min(state.offset+50,item.edits.length)+' / '+item.edits.length+'구간');
      proposalReview.append(summary);
      for(let index=state.offset;index<Math.min(state.offset+50,item.edits.length);index++){
        const edit=item.edits[index],field=node('fieldset'),legend=node('legend','문서 구간 '+(edit.index+1)),choice=node('input'),label=node('label','이 구간 반영');choice.type='checkbox';choice.checked=state.selected.has(index);choice.dataset.locked=String(!!state.applied);choice.onchange=()=>{if(choice.checked)state.selected.add(index);else state.selected.delete(index);};label.prepend(choice);field.append(legend,label);
        for(const [title,text]of [['원문',edit.original],['현재 편집',edits.get(edit.index)?.text??edit.original],['모델 제안',edit.text]]){const wrapper=node('label',title),value=node('textarea');value.rows=3;value.readOnly=true;value.value=text;wrapper.append(value);field.append(wrapper);}
        field.append(node('p','현재 편집: '+styleSummary(edits.get(edit.index))),node('p','모델 제안: '+styleSummary(edit)),node('p','제안을 반영하면 해당 구간의 현재 편집과 서식 요청을 제안 내용으로 교체합니다. 같은 run의 다른 구간도 영향을 받을 수 있습니다.'));
        proposalReview.append(field);
      }
      const actions=node('div');actions.className='detail-actions';
      const back=button('이전 50구간',()=>{state.offset-=50;renderProposal();sync();}),forward=button('다음 50구간',()=>{state.offset+=50;renderProposal();sync();});back.dataset.locked=String(state.offset===0);forward.dataset.locked=String(state.offset+50>=item.edits.length);
      const apply=button(state.applied?'승인 기록 재시도':'선택 구간을 초안에 반영',applyProposal),reject=button('제안 거절',rejectProposal);apply.dataset.locked=String(!draftReady);reject.dataset.locked=String(!!state.applied);
      actions.append(back,forward,apply,reject);proposalReview.append(actions,node('p','초안 반영 후에도 DOCX 사본 저장을 별도로 눌러야 합니다. 제안 거절은 현재 편집을 되돌리지 않습니다.'));
      sync();
    }
    async function applyProposal(){
      const state=reviewState;if(pending||closed||!state||!draftReady)return;
      if(state.localKey!==key()){error.textContent='검토 이후 현재 편집이 바뀌었습니다. 제안을 다시 열어 비교해주세요.';return;}
      const selected=[...state.selected].sort((first,last)=>first-last);if(!selected.length){error.textContent='반영할 구간을 하나 이상 선택하세요.';return;}
      pending=true;error.textContent='';status.textContent='선택한 제안 검토·초안 반영 중…';sync();
      try{
        if(!state.applied){
          const merged=new Map([...edits].map(([index,edit])=>[index,{...edit}]));for(const index of selected){const edit=state.proposal.edits[index];merged.set(edit.index,{...edit});}
          const changes=[...merged.values()].sort((first,last)=>first.index-last.index);
          await window.room.request('workspace.officeEdit.review',{id,revision,edits:changes});if(closed||!root.isConnected)return;
          const data={id,revision,expectedRevision:draftRevision,edits:changes,offset:page.offset,unsaved:true},signature=JSON.stringify(data);
          if(state.packet?.signature!==signature)state.packet={signature,params:{...data,requestId:crypto.randomUUID().replaceAll('-','')}};
          const result=await window.room.request('workspace.officeEdit.draft.save',state.packet.params);if(closed||!root.isConnected)return;
          edits.clear();for(const [index,edit]of merged)edits.set(index,edit);draftRevision=result.draftRevision;storedDraft={...data,draftRevision};saveAttempt=null;savedKey=null;trackStored(data);state.localKey=key();state.applied={draftRevision,selected};render();renderProposal();
        }
        await window.room.request('workspace.officeEdit.proposal.resolve',{id,revision,proposalId:state.proposal.id,approved:true,expectedRevision:state.applied.draftRevision,selectedIndexes:state.applied.selected});if(closed||!root.isConnected)return;
        reviewState=null;proposalReview.replaceChildren();proposalList.replaceChildren(node('p','제안을 처리했습니다. 모델 제안 확인으로 목록을 갱신하세요.'));status.textContent='선택 구간을 보관 초안에 반영했습니다. DOCX 사본 저장은 별도로 진행하세요.';draftStatus.textContent='제안이 반영된 초안을 보관했습니다.';
      }catch(reason){if(!closed){error.textContent=reason.message;status.textContent=state.applied?'초안 반영은 완료했지만 승인 기록을 확인하지 못했습니다. 승인 기록 재시도를 이용하세요.':'현재 편집은 유지합니다. 초안 저장 응답이 유실됐다면 같은 선택으로 재시도하거나 보관 초안을 확인하세요.';}}
      finally{pending=false;if(!closed){if(reviewState)renderProposal();sync();}}
    }
    async function rejectProposal(){
      const state=reviewState;if(pending||closed||!state||state.applied)return;pending=true;error.textContent='';sync();
      try{await window.room.request('workspace.officeEdit.proposal.resolve',{id,revision,proposalId:state.proposal.id,approved:false});if(closed||!root.isConnected)return;reviewState=null;proposalReview.replaceChildren();proposalList.replaceChildren(node('p','제안을 거절했습니다. 목록을 다시 확인할 수 있습니다.'));status.textContent='제안을 거절했습니다. 현재 편집은 유지합니다.';}
      catch(reason){if(!closed)error.textContent=reason.message;}
      finally{pending=false;if(!closed)sync();}
    }
    async function keepDraft(){
      if(pending||closed||invalidInputs.size||!revision||!draftReady)return;
      if(autosave?.failed)autosave.reset();
      const data={id,revision,expectedRevision:draftRevision,edits:[...edits.values()].sort((first,last)=>first.index-last.index),offset:page.offset,unsaved:dirty()},signature=JSON.stringify(data);
      if(saveAttempt?.signature!==signature)saveAttempt={signature,params:{...data,requestId:crypto.randomUUID().replaceAll('-','')}};
      pending=true;error.textContent='';draftStatus.textContent='DOCX 초안 보관 중…';sync();
      try{const result=await window.room.request('workspace.officeEdit.draft.save',saveAttempt.params);if(closed||!root.isConnected)return;draftRevision=result.draftRevision;storedDraft={...data,draftRevision};saveAttempt=null;trackStored(data);draftStatus.textContent='초안을 보관했습니다. 이어서 입력하면 자동 보관하며 DOCX 사본 저장은 별도입니다.';}
      catch(reason){if(!closed){autoReady=false;error.textContent=reason.message;draftStatus.textContent='초안 보관 완료를 확인하지 못했습니다. 현재 입력과 기존 초안을 유지하고 자동 보관을 멈췄습니다. 같은 내용 재시도 또는 보관 초안 불러오기를 이용하세요.';}}
      finally{pending=false;if(!closed)sync();}
    }
    async function restoreDraft(){
      if(pending||closed||invalidInputs.size||!revision||dirty()&&!confirm('현재 편집을 보관 초안으로 바꿀까요?'))return;
      pending=true;error.textContent='';draftStatus.textContent='보관 초안과 원본 확인 중…';sync();
      try{
        const result=await window.room.request('workspace.officeEdit.draft.get',{id,revision});if(closed||!root.isConnected)return;
        if(!result.draft||result.draft.discarded){draftReady=true;draftRevision=result.draft?.draftRevision||0;autoReady=false;autosave?.reset();draftStatus.textContent='이 원본 버전에는 보관 초안이 없습니다. 현재 편집은 유지합니다. 초안 보관을 누르면 자동 보관을 시작합니다.';return;}
        const stored=result.draft;
        if(stored.edits.length)await window.room.request('workspace.officeEdit.review',{id,revision,edits:stored.edits});if(closed||!root.isConnected)return;
        const verified=await window.room.request('workspace.officeEdit.read',{id,revision,offset:stored.offset});if(closed||!root.isConnected)return;
        if(verified.revision!==revision)throw new Error('보관 초안의 원본 버전을 확인하지 못했습니다.');
        for(const field of verified.fields){const edit=stored.edits.find(item=>item.index===field.index);if(edit&&(!field.editable||edit.original!==field.text))throw new Error('보관 초안의 원문/편집 가능 상태가 다릅니다. 현재 입력은 유지합니다.');}
        const current=await window.room.request('workspace.officeEdit.draft.get',{id,revision});if(closed||!root.isConnected)return;
        if(!current.draft||current.draft.discarded||current.draft.draftRevision!==stored.draftRevision)throw new Error('확인 중 보관 초안이 변경됐습니다. 현재 입력은 유지합니다. 다시 불러와주세요.');
        edits.clear();for(const item of stored.edits)edits.set(item.index,{...item});draftReady=true;draftRevision=stored.draftRevision;storedDraft=stored;saveAttempt=null;page=verified;savedKey=stored.unsaved?null:key();trackStored(stored);render();
        draftStatus.textContent='보관 초안을 불러왔습니다. 사본 저장 시 모든 변경 구간의 원문과 원본 버전을 다시 확인합니다.';
      }catch(reason){if(!closed){error.textContent=reason.message;draftStatus.textContent='초안을 불러오지 못했습니다. 현재 편집과 기존 초안은 유지합니다.';}}
      finally{pending=false;if(!closed)sync();}
    }
    async function download(){
      if(pending||closed||invalidInputs.size||!edits.size)return;
      const changes=[...edits.values()];if(changes.length>1000||changes.reduce((sum,item)=>sum+Array.from(item.text).length,0)>200000||changes.some(item=>/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(item.text))){error.textContent='줄바꿈·탭 외 제어 문자 없이 최대 1,000구간·변경 200,000자로 편집하세요.';return;}
      pending=true;error.textContent='';status.textContent='DOCX 편집 사본 준비·저장 중…';sync();
      try{
        const result=await window.room.request('workspace.officeEdit.download',{id,revision,edits:changes});if(closed||!root.isConnected)return;
        if(result.saved){savedKey=key();autosave?.request();status.textContent=result.cleanupPending?'사본은 저장했습니다. 저장 폴더에 남은 임시 파일을 확인해주세요.':'DOCX 편집 사본을 저장했습니다. 원본은 유지합니다.';}
        else status.textContent='저장을 취소했습니다. 현재 편집은 유지합니다.';
      }catch(reason){if(!closed){error.textContent=reason.message;status.textContent='사본 저장 완료를 확인하지 못했습니다. 현재 편집은 유지합니다.';}}
      finally{pending=false;if(!closed)sync();}
    }
    autosave=new window.WorkspaceOfficeAutosave({
      enabled:()=>!pending&&!closed&&!invalidInputs.size&&draftReady&&autoReady&&!!revision,
      snapshot:()=>{if(invalidInputs.size||!draftReady||!autoReady||!revision||!page)return null;const data={id,revision,expectedRevision:draftRevision,edits:[...edits.values()].sort((first,last)=>first.index-last.index),offset:page.offset,unsaved:dirty()};return stamp(data)===autoStamp?null:data;},
      save:packet=>window.room.request('workspace.officeEdit.draft.save',packet),
      onSaved:(result,packet)=>{draftRevision=result.draftRevision;storedDraft={...packet,draftRevision};autoStamp=stamp(packet);if(!closed&&root.isConnected)draftStatus.textContent=invalidInputs.size?'이전 유효 입력만 보관했습니다. 현재 줄간격 오류 입력은 보관하지 않았습니다.':'본문 편집을 자동 보관했습니다. DOCX 사본 저장은 별도입니다.';},
      onError:reason=>{if(!closed&&root.isConnected){error.textContent=reason.message;draftStatus.textContent='자동 보관을 멈췄습니다. 현재 입력은 유지합니다. 같은 저장 재시도 또는 수정한 입력의 초안 보관을 이용하세요. 다른 창과 충돌하면 보관 초안을 확인하세요.';}},
      onBusy:()=>{if(!closed&&root.isConnected)sync();}
    });
    sync();queueMicrotask(()=>load());
    return {element:root,dirty,busy:()=>pending,beforeClose:async()=>{
      if(invalidInputs.size){if(pending||autosave.busy||!confirm('줄간격 오류 입력과 미보관 편집은 복구할 수 없습니다. 현재 입력을 별도로 보관했거나 버리고 닫을까요?'))return false;if(!autosave.close())return false;closed=true;return true;}
      if(pending)return false;let preserved;pending=true;sync();try{preserved=await autosave.drain();}finally{pending=false;sync();}
      const warning=!preserved&&autosave.failed?'자동 보관 완료를 확인하지 못했습니다. 최신 입력이나 변경 취소 상태가 복구되지 않을 수 있습니다. 현재 입력을 별도로 보관한 뒤 닫을까요?':dirty()?'DOCX 사본은 저장하지 않았습니다. 초안 보관 상태를 확인하고 닫을까요?':'';
      if(warning&&!confirm(warning))return false;
      if(!autosave.close())return false;closed=true;return true;
    }};
  };
})();
