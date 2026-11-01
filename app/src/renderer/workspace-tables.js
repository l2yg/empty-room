(() => {
  function parse(text,separator){
    const rows=[];let row=[],cell='',quoted=false,closed=false,width=0;
    const field=()=>{row.push(cell);cell='';closed=false;if(row.length>50)throw new Error('표 편집은 최대 50열까지 지원합니다.');};
    const line=()=>{field();rows.push(row);width=Math.max(width,row.length);row=[];if(rows.length>200||rows.length*width>5000)throw new Error('표 편집은 최대 200행·5,000셀까지 지원합니다.');};
    text=text.replace(/^\uFEFF/,'');if(text.includes('\0'))throw new Error('바이너리 문자는 표로 편집할 수 없습니다.');
    for(let i=0;i<text.length;i++){
      const c=text[i];
      if(quoted){if(c==='"'){if(text[i+1]==='"'){cell+='"';i++;}else{quoted=false;closed=true;}}else cell+=c;continue;}
      if(c===separator){field();continue;}
      if(c==='\r'||c==='\n'){line();if(c==='\r'&&text[i+1]==='\n')i++;continue;}
      if(closed)throw new Error('닫는 따옴표 뒤에는 구분 기호나 줄바꿈만 올 수 있습니다.');
      if(c==='"'){if(cell)throw new Error('셀 안의 따옴표 형식을 확인해주세요.');quoted=true;}else cell+=c;
    }
    if(quoted)throw new Error('닫히지 않은 따옴표가 있습니다. 텍스트 내용을 확인해주세요.');
    if(row.length||cell||closed||!rows.length)line();
    return rows.map(row=>row.concat(Array(width-row.length).fill('')));
  }
  function encode(rows,separator,eol){return rows.map(row=>row.map(cell=>cell.includes(separator)||/["\r\n]/.test(cell)?'"'+cell.replace(/"/g,'""')+'"':cell).join(separator)).join(eol);}
  function columnName(index){let result='';for(let n=index+1;n>0;n=Math.floor((n-1)/26))result=String.fromCharCode(65+(n-1)%26)+result;return result;}
  function parseJson(text){
    const source=text.replace(/^\uFEFF/,''),value=JSON.parse(source);
    if(!Array.isArray(value)||!value.length||value.length>200)throw new Error('JSON 표는 비어 있지 않은 행 배열이며 최대 200행입니다.');
    const objectRows=value[0]!==null&&typeof value[0]==='object'&&!Array.isArray(value[0]);
    if(objectRows&&value.some(row=>row===null||typeof row!=='object'||Array.isArray(row)))throw new Error('JSON 객체 행과 다른 종류의 행을 함께 표로 편집할 수 없습니다.');
    const rowKeys=objectRows?value.map(row=>Object.keys(row)):null,keys=objectRows?[...new Set(rowKeys.flat())]:null,width=keys?.length??value[0]?.length;
    if(!Number.isInteger(width)||width<(objectRows?0:1)||width>50||value.length*width>5000||keys?.some(key=>!key||key.length>200)||value.some(row=>objectRows?Object.values(row).some(cell=>cell!==null&&!['string','number','boolean'].includes(typeof cell)):!Array.isArray(row)||row.length!==width||row.some(cell=>cell!==null&&!['string','number','boolean'].includes(typeof cell))))throw new Error('JSON 표는 같은 열 수의 행 배열 또는 스칼라 값의 객체 배열을 지원합니다. 최대 50열·5,000셀이며 중첩 객체/배열은 지원하지 않습니다.');
    const tokens=source.match(/"(?:\\[\s\S]|[^"\\])*"|true|false|null|-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/g)||[];let index=0;
    if(tokens.length!==(objectRows?rowKeys.reduce((sum,keys)=>sum+keys.length,0)*2:value.length*width))throw new Error('중복 키가 있는 JSON 객체는 표로 편집할 수 없습니다.');
    if(!objectRows)return {rows:value.map(row=>row.map(()=>tokens[index++])),keys:null};
    const maps=value.map((row,r)=>{const entries=new Map();for(let c=0;c<rowKeys[r].length;c++){const key=JSON.parse(tokens[index++]);if(entries.has(key))throw new Error('중복 JSON 키를 확인해주세요.');entries.set(key,tokens[index++]);}return entries;});
    const ordered=[...new Set(maps.flatMap(row=>[...row.keys()]))];return {rows:maps.map(row=>ordered.map(key=>row.has(key)?row.get(key):'')),keys:ordered};
  }
  function encodeJson(rows,eol,keys,rowStart=1,columnStart=1){
    const values=rows.map((row,r)=>row.map((cell,c)=>{if(keys&&!cell.trim())return '';let value;try{value=JSON.parse(cell);}catch{throw new Error((r+rowStart)+'행 '+columnName(c+columnStart-1)+'열의 JSON 값을 확인해주세요. 문자열은 큰따옴표로 감싸세요.');}if(value!==null&&!['string','number','boolean'].includes(typeof value))throw new Error('JSON 셀에는 중첩 객체나 배열을 저장할 수 없습니다.');return cell.trim();}));
    return '['+eol+values.map(row=>keys?'  {'+row.flatMap((cell,c)=>cell===''?[]:[JSON.stringify(keys[c])+': '+cell]).join(', ')+'}':'  ['+row.join(', ')+']').join(','+eol)+eol+']'+eol;
  }
  window.WorkspaceTableEditor=({text,name,truncated,onExport,readOnlyReason='',exportLabel='편집본 사본 저장',fixedShape=false,rowStart=1,columnStart=1})=>{
    const json=/\.json$/i.test(name),emptyCell=json?'null':'';
    const node=(tag,cls,content)=>{const el=document.createElement(tag);if(cls)el.className=cls;if(content!==undefined)el.textContent=content;return el;};
    const button=(text,handler)=>{const el=node('button','secondary-button',text);el.type='button';el.onclick=handler;return el;};
    const root=node('section','table-editor'),toolbar=node('div','detail-actions'),separator=node('select'),separatorLabel=node('label','','구분 기호'),bom=node('input'),bomLabel=node('label','check-row','Excel 호환 UTF-8 BOM'),status=node('p','field-help'),error=node('p','form-error'),wrap=node('div','table-scroll'),table=node('table'),raw=node('pre','file-text');
    status.setAttribute('role','status');error.setAttribute('role','alert');separatorLabel.append(separator);bom.type='checkbox';bom.checked=true;bomLabel.prepend(bom);
    for(const [value,label]of [[',','쉼표 CSV'],[';','세미콜론 CSV'],['\t','탭 TSV']]){const option=node('option','',label);option.value=value;separator.append(option);}separator.value=/\.tsv$/i.test(name)?'\t':',';
    let rows=null,keys=null,selected=null,busy=false,modified=false,touched=false,chars=0,delimiter=separator.value,textMode=false,lastDisabled=null;const eol=text.includes('\r\n')?'\r\n':'\n';
    const keyLabel=node('label','','추가할 객체 열 이름'),keyInput=node('input');keyInput.maxLength=200;keyLabel.append(keyInput);keyLabel.hidden=true;
    const addRow=button('행 추가',()=>{rows.push(Array(rows[0].length).fill(emptyCell));change();render([rows.length-1,0]);}),addColumn=button('열 추가',()=>{if(keys){const key=keyInput.value;if(!key||keys.includes(key)){error.textContent='비어 있지 않고 중복되지 않는 열 이름을 입력해주세요.';keyInput.focus();return;}keys.push(key);keyInput.value='';}for(const row of rows)row.push(emptyCell);change();render([0,rows[0].length-1]);});
    const removeRow=button('선택 행 삭제',()=>{rows.splice(selected[0],1);change();render();}),removeColumn=button('선택 열 삭제',()=>{if(keys)keys.splice(selected[1],1);for(const row of rows)row.splice(selected[1],1);change();render();});
    const toggle=button('텍스트 보기',()=>{textMode=!textMode;sync();}),save=button(exportLabel,exportCopy),reset=button('처음 내용으로',()=>{if((touched||keyInput.value)&&!confirm('현재 표를 처음 내용으로 되돌릴까요?'))return;read();});
    toolbar.append(addRow,addColumn,removeRow,removeColumn,toggle,reset,save);wrap.append(table);
    root.append(node('p','field-help',readOnlyReason?'읽기 전용 표입니다. 문자열은 큰따옴표로 구분하며 원본 파일은 바꾸지 않습니다.':'셀을 편집하고 사본으로 저장합니다. 원본 파일은 바꾸지 않으며 수식은 계산하지 않습니다.'),separatorLabel,bomLabel,keyLabel,toolbar,status,error,wrap,raw);
    if(json){separatorLabel.hidden=bomLabel.hidden=true;bom.checked=false;if(!readOnlyReason)root.prepend(node('p','field-help','JSON 리터럴로 편집합니다. 문자열은 "문자열", 숫자는 123, 참/거짓은 true/false로 입력하세요. 객체 표의 빈 칸은 키 없음이며 null이나 빈 문자열 ""와 다릅니다. 셀을 비우면 해당 행의 키를 제외합니다. 배열 표의 빈 값은 null로 입력하세요. 숫자는 계산하지 않고 리터럴 원문을 저장합니다.'));}
    function change(){modified=touched=true;chars=rows.reduce((sum,row)=>sum+row.reduce((n,cell)=>n+cell.length,0),0);}
    bom.onchange=()=>{if(!truncated&&rows){modified=true;sync();}};
    function serialized(){return json?encodeJson(rows,eol,keys,rowStart,columnStart):(bom.checked?'\uFEFF':'')+encode(rows,delimiter,eol);}
    function sync(){
      const width=rows?.[0]?.length||0,count=rows?.length||0,readonly=!!truncated||!!readOnlyReason;
      separator.disabled=busy;bom.disabled=busy||readonly||!rows;for(const el of [toggle,reset])el.disabled=busy;
      keyLabel.hidden=!keys;keyInput.disabled=busy||readonly||!rows;
      addRow.disabled=fixedShape||busy||readonly||!rows||count>=200||(count+1)*width>5000;addColumn.disabled=fixedShape||busy||readonly||!rows||width>=50||count*(width+1)>5000;
      removeRow.disabled=fixedShape||busy||readonly||!selected||count<=1;removeColumn.disabled=fixedShape||busy||readonly||!selected||width<=1;save.disabled=busy||readonly||!rows;
      wrap.hidden=textMode||!rows;raw.hidden=!textMode&&!!rows;if(!raw.hidden){try{raw.textContent=rows?(json?encodeJson(rows,eol,keys,rowStart,columnStart):encode(rows,delimiter,eol)):text;}catch(reason){raw.textContent='현재 JSON 셀 입력이 완성되지 않았습니다. 표 보기에서 수정해주세요.';error.textContent=reason.message;}}
      toggle.textContent=textMode?'표 보기':'텍스트 보기';status.textContent=busy?'사본 저장 중…':!rows?'표로 해석할 수 없어 텍스트로 표시합니다.':count+'행 · '+width+'열'+(readOnlyReason?' · '+readOnlyReason:readonly?' · 일부 미리보기이므로 편집·내보내기 불가':modified?' · 저장하지 않은 변경':' · 사본 편집');
      const disabled=busy||readonly;if(lastDisabled!==disabled){for(const input of table.querySelectorAll('textarea'))input.disabled=disabled;lastDisabled=disabled;}
    }
    function render(focus){
      selected=null;lastDisabled=null;table.replaceChildren();if(!rows){sync();return;}
      const caption=node('caption','','표 편집 · '+name),head=node('thead'),header=node('tr');header.append(node('th','','행'));
      for(let c=0;c<rows[0].length;c++){const th=node('th','',keys?keys[c]:columnName(c+columnStart-1));th.scope='col';header.append(th);}head.append(header);const body=node('tbody');
      rows.forEach((row,r)=>{const tr=node('tr'),th=node('th','',String(r+rowStart));th.scope='row';tr.append(th);row.forEach((value,c)=>{const td=node('td'),input=node('textarea');input.rows=1;input.maxLength=10000;input.value=value;if(keys)input.placeholder='키 없음';input.dataset.row=String(r);input.dataset.column=String(c);input.setAttribute('aria-label',(r+rowStart)+'행 '+(keys?keys[c]:columnName(c+columnStart-1))+'열');input.onfocus=()=>{selected=[r,c];sync();};input.oninput=()=>{const next=chars-row[c].length+input.value.length;if(next>200000){input.value=row[c];error.textContent='표 내용은 최대 200,000자입니다.';return;}row[c]=input.value;change();error.textContent='';sync();};td.append(input);tr.append(td);});body.append(tr);});
      if(keys&&!keys.length)for(const [r,tr]of [...body.rows].entries()){const heading=tr.querySelector('th');heading.tabIndex=0;heading.setAttribute('aria-label',(r+rowStart)+'행 선택');heading.onfocus=()=>{selected=[r,0];sync();};heading.onclick=()=>heading.focus();}
      table.append(caption,head,body);sync();if(focus)(table.querySelector('textarea[data-row="'+focus[0]+'"][data-column="'+focus[1]+'"]')||body.rows[focus[0]]?.querySelector('th'))?.focus();
    }
    function read(){error.textContent='';modified=touched=false;selected=null;keys=null;keyInput.value='';try{if(json){const parsed=parseJson(text);rows=parsed.rows;keys=parsed.keys;}else rows=parse(text,delimiter);change();modified=touched=false;}catch(reason){rows=null;error.textContent=reason.message;}render();}
    separator.onchange=()=>{if(touched&&!confirm('구분 기호를 바꾸면 현재 표를 처음 내용에서 다시 만듭니다. 계속할까요?')){separator.value=delimiter;return;}delimiter=separator.value;read();};
    async function exportCopy(){if(busy||truncated||readOnlyReason||!rows)return;let content;try{content=serialized();}catch(reason){error.textContent=reason.message;return;}if(content.length>200000){error.textContent='표 문법·구분 기호·줄바꿈을 포함한 저장 내용은 최대 200,000자입니다. 내용을 줄인 뒤 다시 저장하세요.';return;}busy=true;error.textContent='';sync();let saved=false;try{const result=await onExport({text:content,...(json?{format:'json'}:{separator:delimiter})});saved=!!result.saved;if(saved)modified=false;}catch(reason){error.textContent=reason.message;}finally{busy=false;sync();if(saved)status.textContent='편집본을 사본으로 저장했습니다.';}}
    root.addEventListener('keydown',event=>{if((event.ctrlKey||event.metaKey)&&event.key.toLowerCase()==='s'){event.preventDefault();event.stopPropagation();exportCopy();}});
    read();return {element:root,dirty:()=>modified||!!keyInput.value,busy:()=>busy,snapshot:()=>{if(!rows)throw new Error('표로 읽을 수 없는 내용은 구간 초안으로 보관할 수 없습니다.');const content=serialized();if(content.length>200000)throw new Error('표 내용은 최대 200,000자입니다.');return {text:content,cells:rows.map(row=>row.map(cell=>cell.trim()))};}};
  };
})();
