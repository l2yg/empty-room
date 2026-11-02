(() => {
  const node=(tag,cls,text)=>{const element=document.createElement(tag);element.className=cls||'';if(text!==undefined)element.textContent=text;return element;};
  window.WorkspaceElicitationForm=(item,send,open)=>{
    const form=item.params.form,root=node('form','question-form execution-approval'),fields=[];
    root.append(node('h4','',form.serverName+'의 추가 입력 요청'),node('p','',form.message));
    let opened=item.params.opened===true,busy=false,openButton,fieldSequence=0;
    const values=readers=>Object.fromEntries(readers.map(field=>[field.key,field.value()]).filter(([,value])=>value!==undefined));
    const contentValues=()=>{const result=values(fields);return form.rootObject?result.value:result;};
    if(form.mode==='url'){
      root.append(node('p','detail-path','웹 안내 · '+form.origin),node('p','field-help','브라우저에서 안내된 절차를 마친 뒤 완료를 알려주세요.'));
      openButton=node('button','secondary-button',opened?'웹 안내 다시 열기':'웹 안내 열기');openButton.type='button';
      openButton.onclick=async()=>{if(busy)return;busy=true;error.textContent='';sync();try{await open();opened=true;openButton.textContent='웹 안내 다시 열기';}catch(reason){error.textContent=message(reason);}finally{busy=false;sync();}};root.append(openButton);
    }else{
      if(form.title)root.append(node('h5','',form.title));if(form.description)root.append(node('p','field-help',form.description));
      root.append(node('p','field-help','전송하면 입력 내용이 '+form.serverName+'에 전달됩니다.'));
      if(form.minProperties!==undefined)root.append(node('p','field-help','전송할 전체 항목은 '+form.minProperties+'~'+form.maxProperties+'개입니다. 선택하지 않은 항목은 개수에 포함하지 않습니다.'));
      const cost=schema=>1+(schema.nullable?1:0)+(['not','conditional'].includes(schema.type)?cost(schema.base):schema.type==='all'?cost(schema.variants[0]):['union','choice'].includes(schema.type)?schema.variants.reduce((total,variant)=>total+(variant.type==='null'?0:cost(variant)),0):schema.type==='object'?schema.fields.reduce((total,child)=>total+cost(child),0):0);
      function renderFields(schemas,parent,readers){for(const field of schemas){
        const title=field.label+(field.required?' · 필수':' · 선택'),id='elicitation-'+item.id+'-'+fieldSequence++;
        if(field.type==='json'||field.type==='typeConditions'){
          const label=node('label','',title),input=node('textarea'),help=node('p','field-help','JSON 값으로 입력하세요. 예: "문자열", null, false, [1, 2], {"이름":"값"}. 선택 항목은 비우면 보내지 않습니다. 전체 전송 128KiB·깊이/항목 제한을 적용하며 문자열은 10,000자 이내여야 합니다.');
          input.id=id;input.required=field.required;input.maxLength=131072;input.rows=5;input.spellcheck=false;input.autocomplete='off';input.dataset.elicitationField='';help.id=id+'-help';input.setAttribute('aria-describedby',help.id);label.append(input);parent.append(label,help);
          if(field.description)parent.append(node('p','field-help',field.description));
          for(const {kind,field:condition}of field.conditions||[]){
            const limits=[];for(const name of ['minLength','maxLength','format','pattern','minimum','maximum','exclusiveMinimum','exclusiveMaximum','multipleOf','minItems','maxItems','minProperties','maxProperties'])if(condition[name]!==undefined)limits.push(name+'='+JSON.stringify(condition[name]));
            parent.append(node('p','field-help',({string:'문자열',number:'숫자',object:'객체',array:'배열'}[kind]||kind)+' 값일 때 조건 적용'+(limits.length?' · '+limits.join(', '):' · 하위 항목 조건을 호스트에서 검사합니다.')+' 다른 타입에는 이 조건을 적용하지 않습니다.'));
          }
          readers.push({key:field.key,value:()=>{if(!input.value.trim()){if(field.required)throw new Error(field.label+'의 JSON 값을 입력해주세요.');return undefined;}try{return window.WorkspaceElicitationJSON.parse(input.value);}catch(reason){throw new Error(field.label+' · '+reason.message+' 입력 내용은 유지합니다.');}}});continue;
        }
        if(field.type==='forbidden'){
          parent.append(node('p','field-help',title+' · 이 항목은 전송할 수 없습니다.'));
          readers.push({key:field.key,value:()=>{if(field.required)throw new Error(field.label+'에는 허용된 값이 없습니다. 요청을 거절하거나 취소해주세요.');return undefined;}});continue;
        }
        if(['not','all','conditional'].includes(field.type)){
          const all=field.type==='all',conditional=field.type==='conditional',group=node('fieldset'),legend=node('legend','',title);group.append(legend,node('p','field-help',conditional?'입력값에 따라 아래 한쪽 조건이 적용됩니다. 값을 자동으로 바꾸지 않으며 호스트에서 확인합니다.':all?'같은 입력이 아래 모든 조건을 만족해야 합니다. 입력은 한 번만 작성하며 호스트에서 각 조건을 확인합니다.':'입력은 아래 제외 조건에 해당하지 않아야 합니다. 전송 전 호스트에서 다시 확인합니다.'));
          const describe=schema=>{
            const names={string:'문자열',number:'숫자',integer:'정수',boolean:'예/아니요',null:'값 없음',array:'목록',object:'객체',enum:'선택값',choice:'조건 분기',union:'허용 타입',not:'제외 조건'};
            const parts=[schema.label,schema.description,names[schema.type]||'입력 조건'];
            if(schema.type==='booleanSchema')parts.push(schema.accept?'기본 입력 범위에서 항상 만족':'항상 불만족 · 이 조건에서는 값 허용 안 함');
            if(schema.type==='json')parts.push('전송 한도 안의 JSON 값');
            if(schema.type==='forbidden')parts.push('전송 불가');
            if(schema.type==='all')parts.push('모든 조건 만족');
            if(schema.type==='choice')parts.push(schema.operation==='oneOf'?'정확히 한 조건 만족':'하나 이상의 조건 만족');
            if(schema.choices)parts.push(schema.choices.map(choice=>JSON.stringify(choice.value)).join(', '));
            if(schema.pattern!==undefined)parts.push('정규식 조건 '+JSON.stringify(schema.pattern));
            if(schema.patterns?.length)parts.push('키 패턴: '+schema.patterns.map(entry=>JSON.stringify(entry.pattern)).join(', ')+' · 일치하는 모든 조건 적용');
            for(const [key,label]of Object.entries({minLength:'최소 글자 수',maxLength:'최대 글자 수',minimum:'최솟값',maximum:'최댓값',exclusiveMinimum:'초과',exclusiveMaximum:'미만',multipleOf:'배수',minItems:'최소 항목 수',maxItems:'최대 항목 수',minProperties:'최소 필드 수',maxProperties:'최대 필드 수',format:'형식'}))if(schema[key]!==undefined)parts.push(label+' '+schema[key]);
            if(schema.nullable)parts.push('값 없음도 해당');
            if(schema.requiredKeys?.length)parts.push('필수 키: '+schema.requiredKeys.join(', '));
            if(schema.propertyNames)parts.push('모든 키 이름: '+describe(schema.propertyNames));
            if(schema.type==='objectCondition'&&!schema.allowOther)parts.push('선언하지 않은 추가 키 불허');
            if(schema.uniqueItems)parts.push('중복 항목 불허');
            if(schema.prefix?.length)parts.push(...schema.prefix.map((condition,index)=>(index+1)+'번째 항목: '+describe(condition)));
            if(schema.item)parts.push('나머지 항목: '+describe(schema.item));
            if(schema.type==='arrayCondition'&&!schema.allowRest)parts.push('추가 위치 불허');
            if(schema.contains)parts.push('포함 조건에 맞는 항목 '+schema.minContains+'~'+schema.maxContains+'개: '+describe(schema.contains));
            for(const [name,required]of Object.entries(schema.dependentRequired||{}))if(required.length)parts.push(name+'가 있으면 '+required.join(', ')+'도 필요');
            for(const [name,condition]of Object.entries(schema.dependentSchemas||{}))parts.push(name+' 키가 있으면: '+describe(condition));
            if(schema.fields)parts.push(...schema.fields.map(child=>(child.required?'필수 ':'선택 ')+describe(child)));
            if(schema.variants)parts.push(...schema.variants.map(describe));
            if(schema.type==='not')parts.push('다음 조건의 반대: '+describe(schema.excluded));
            if(schema.type==='conditional'){parts.push('조건: '+describe(schema.when));if(schema.then)parts.push('조건이 맞을 때: '+describe(schema.then));if(schema.otherwise)parts.push('조건이 맞지 않을 때: '+describe(schema.otherwise));}
            return parts.filter(Boolean).join(' · ');
          };
          const details=node('details');details.append(node('summary','',conditional?'적용 조건 보기':all?'모든 조건 보기':'제외 조건 보기'));
          if(conditional){for(const [label,condition]of [['판정 조건',field.when],['조건이 맞을 때',field.then],['조건이 맞지 않을 때',field.otherwise]])details.append(node('p','detail-path',label+' · '+(condition?describe(condition):'추가 제한 없음')));}
          else for(const condition of all?field.variants:[field.excluded])details.append(node('p','detail-path',describe(condition)));
          group.append(details);parent.append(group);renderFields([all?{...field.variants[0],required:field.required}:field.base],group,readers);continue;
        }
        if(field.type==='enum'){
          const label=node('label','',title),select=node('select');label.dataset.elicitationField='';select.required=field.required;select.id=id;label.append(select);parent.append(label);const empty=node('option','','선택하세요');empty.value='';select.append(empty);
          for(const [index,choice]of field.choices.entries()){const option=node('option','',choice.label);option.value=String(index);select.append(option);}
          if(field.description){const help=node('p','detail-path',field.description);help.id=id+'-help';select.setAttribute('aria-describedby',help.id);parent.append(help);}
          const details=node('details'),summary=node('summary','','선택한 값 전체 보기'),previewLabel=node('label','',title+' · 선택한 JSON 값'),preview=node('textarea');
          preview.readOnly=true;preview.rows=6;preview.spellcheck=false;preview.id=id+'-preview';previewLabel.htmlFor=preview.id;previewLabel.append(preview);details.append(summary,previewLabel);details.hidden=true;parent.append(details);
          select.addEventListener('change',()=>{const value=select.value===''?undefined:field.choices[Number(select.value)]?.value,structured=value!==null&&typeof value==='object';details.hidden=!structured;preview.value=structured?JSON.stringify(value,null,2):'';if(!structured)details.open=false;});
          readers.push({key:field.key,value:()=>select.value===''?undefined:field.choices[Number(select.value)].value});continue;
        }
        if(field.type==='union'||field.type==='choice'){
          const group=node('fieldset','elicitation-group'),label=node('label','',title+' · 전송 타입'),select=node('select'),branches=[];group.dataset.elicitationField='';select.required=field.required;label.append(select);group.append(label);parent.append(group);
          const empty=node('option','',field.required?'타입을 선택하세요':'전송하지 않음');empty.value='';select.append(empty);
          if(field.description)group.append(node('p','field-help',field.description));
          if(field.type==='choice')group.append(node('p','field-help',field.operation==='oneOf'?'전송 값은 정확히 한 분기의 조건을 만족해야 합니다.':'전송 값은 하나 이상의 분기 조건을 만족해야 합니다.'));
          const names={string:'문자열',number:'숫자',integer:'정수',boolean:'예/아니요',object:'객체',array:'목록',null:'값 없음 (null)'};
          for(const [index,variant]of field.variants.entries()){
            const branchName=field.type==='choice'?'분기 '+(index+1)+' · '+variant.label:names[variant.type];const option=node('option','',branchName);option.value=String(index);select.append(option);const body=node('fieldset','elicitation-body'),children=[];body.hidden=true;body.disabled=true;body.setAttribute('aria-label',field.label+' · '+branchName);group.append(body);
            if(variant.type!=='null')renderFields([{...variant,required:true}],body,children);branches.push({body,value:()=>variant.type==='null'?null:children[0].value()});
          }
          select.onchange=()=>branches.forEach((branch,index)=>{const active=select.value===String(index);branch.body.hidden=!active;branch.body.disabled=!active;});
          readers.push({key:field.key,value:()=>select.value===''?undefined:branches[Number(select.value)].value()});continue;
        }
        if(field.nullable||field.type==='null'){
          const group=node('fieldset','elicitation-group'),label=node('label','',title),mode=node('select'),body=node('fieldset','elicitation-body'),children=[];group.dataset.elicitationField='';mode.required=field.required;label.append(mode);group.append(label);parent.append(group);
          for(const [value,text]of [['',field.required?'전송할 값을 선택하세요':'전송하지 않음'],...(field.type==='null'?[]:[['value','값 입력']]),['null','값 없음 (null) 전송']]){const option=node('option','',text);option.value=value;mode.append(option);}
          if(field.description)group.append(node('p','detail-path',field.description));
          body.disabled=true;body.hidden=true;if(field.type!=='null'){group.append(body);renderFields([{...field,nullable:false,required:true}],body,children);}
          mode.onchange=()=>{body.disabled=mode.value!=='value';body.hidden=mode.value!=='value';};
          readers.push({key:field.key,value:()=>mode.value==='null'?null:mode.value==='value'?children[0].value():undefined});continue;
        }
        if(field.type==='object'||field.type==='array'&&(field.item||field.prefix)){
          const group=node('fieldset','elicitation-group'),body=node('fieldset','elicitation-body');body.setAttribute('aria-label',field.label+' 입력 내용');group.dataset.elicitationField='';group.append(node('legend','',title));if(field.description)group.append(node('p','detail-path',field.description));
          let enabled=null;if(!field.required){const label=node('label','question-choice','이 항목 입력'),toggle=node('input');toggle.type='checkbox';label.prepend(toggle);group.append(label);enabled=toggle;body.disabled=true;body.hidden=true;toggle.onchange=()=>{body.disabled=!toggle.checked;body.hidden=!toggle.checked;};}group.append(body);parent.append(group);
          if(field.type==='object'){
            const children=[],extra=[];renderFields(field.fields,body,children);
            if(field.minProperties!==undefined)body.append(node('p','field-help','고정 항목과 추가 키를 합쳐 '+field.minProperties+'~'+field.maxProperties+'개를 입력하세요.'));
            if(field.propertyNames){const names=field.propertyNames,limits=[];if(names.minLength!==undefined)limits.push('최소 '+names.minLength+'자');if(names.maxLength!==undefined)limits.push('최대 '+names.maxLength+'자');if(names.choices)limits.push('허용 이름: '+names.choices.map(choice=>JSON.stringify(choice.value)).join(', '));body.append(node('p','field-help','모든 키 이름에 조건이 적용됩니다'+(limits.length?' · '+limits.join(' · '):'')+'. 전송 시 조건을 다시 확인합니다.'));}
            for(const [key,names]of Object.entries(field.dependentRequired||{}))if(names.length)body.append(node('p','field-help',key+' 항목을 입력하면 함께 필요합니다: '+names.join(', ')));
            const dynamic=field.dynamicInput||field.additional;
            if(field.patterns?.length)body.append(node('p','field-help','키 패턴: '+field.patterns.map(entry=>JSON.stringify(entry.pattern)).join(', ')+' · 고정 항목도 포함해 일치하는 모든 패턴의 값 조건을 확인합니다. 동적 값은 JSON으로 입력하고 전송할 때 호스트에서 검사합니다.'));
            if(dynamic){
              if(field.requiredAdditional?.length)body.append(node('p','field-help','반드시 입력할 추가 키: '+field.requiredAdditional.join(', ')));
              const list=node('div','elicitation-list'),add=node('button','secondary-button','추가 키 입력');add.type='button';body.append(node('p','field-help','추가 키는 최대 20개이며 기존 이름과 겹치지 않게 입력하세요.'),list,add);
              const refresh=()=>{add.dataset.inputLimit=String(extra.length>=20);add.disabled=busy||extra.length>=20;};
              add.onclick=()=>{
                if(busy||extra.length>=20)return;
                if(root.querySelectorAll('[data-elicitation-field]').length+cost(dynamic)+1>200){error.textContent='입력 화면은 최대 200개 항목까지 펼칠 수 있습니다.';return;}
                const row=node('fieldset','elicitation-group'),label=node('label','','추가 키 이름'),input=node('input'),readers=[],remove=node('button','secondary-button','추가 키 삭제');row.dataset.elicitationField='';input.type='text';input.maxLength=200;input.required=true;label.append(input);row.append(node('legend','','추가 항목'),label);renderFields([{...dynamic,label:'추가 값'}],row,readers);remove.type='button';row.append(remove);const entry={input,readers};extra.push(entry);list.append(row);remove.onclick=()=>{if(busy)return;extra.splice(extra.indexOf(entry),1);row.remove();refresh();add.focus();};refresh();input.focus();
              };refresh();
            }
            readers.push({key:field.key,value:()=>{
              if(enabled&&!enabled.checked)return undefined;
              const fixed=values(children),names=new Set(field.fields.map(child=>child.key)),entries=[];
              for(const entry of extra){const key=entry.input.value;if(!key||key.length>200||/[\u0000-\u001f\uD800-\uDFFF\uFFFE\uFFFF]/u.test(key)||names.has(key))throw new Error(field.label+'의 추가 키 이름이 비어 있거나 중복됐습니다.');const value=entry.readers[0].value();if(value===undefined)throw new Error(field.label+'의 추가 값을 입력하거나 해당 키를 삭제해주세요.');names.add(key);entries.push([key,value]);}
              if(field.requiredAdditional?.some(key=>!entries.some(([name])=>name===key)))throw new Error(field.label+'의 필수 추가 키를 모두 입력해주세요.');
              const result=Object.fromEntries([...Object.entries(fixed),...entries]),count=Object.keys(result).length;if(count<field.minProperties||count>field.maxProperties)throw new Error(field.label+'의 키 개수는 '+field.minProperties+'~'+field.maxProperties+'개여야 합니다.');for(const [key,names]of Object.entries(field.dependentRequired||{}))if(Object.hasOwn(result,key)&&names.some(name=>!Object.hasOwn(result,name)))throw new Error(field.label+'에서 '+key+'와 함께 필요한 항목을 입력해주세요.');return result;
            }});continue;
          }
          body.append(node('p','field-help',field.minItems+'~'+field.maxItems+'개 항목을 입력하세요.'));
          if(field.prefix)body.append(node('p','field-help','위치마다 입력 형식이 다른 목록입니다. 순서를 유지하기 위해 마지막 항목부터 삭제할 수 있습니다.'));
          const entries=[],list=node('div','elicitation-list'),add=node('button','secondary-button','항목 추가');add.type='button';body.append(list,add);
          const count=node('p','field-help');count.setAttribute('role','status');body.append(count);
          function refresh(){count.textContent='현재 '+entries.length+'개 · '+(entries.length<field.minItems?'최소 '+(field.minItems-entries.length)+'개를 더 입력하세요.':entries.length>=field.maxItems?'최대 개수에 도달했습니다.':'최대 '+(field.maxItems-entries.length)+'개 더 추가할 수 있습니다.');add.dataset.inputLimit=String(entries.length>=field.maxItems);add.disabled=busy||entries.length>=field.maxItems;entries.forEach((entry,index)=>{entry.legend.textContent='항목 '+(index+1);const locked=!!field.prefix&&index!==entries.length-1;entry.remove.dataset.inputLimit=String(locked);entry.remove.disabled=busy||locked;});}
          add.onclick=()=>{
            if(busy||entries.length>=field.maxItems)return;
            const item=field.prefix?.[entries.length]??field.item;if(!item)return;
            if(root.querySelectorAll('[data-elicitation-field]').length+cost(item)>200){error.textContent='입력 화면은 최대 200개 항목까지 펼칠 수 있습니다. 사용하지 않는 배열 항목을 삭제해주세요.';return;}
            const row=node('fieldset','elicitation-group'),legend=node('legend'),children=[],remove=node('button','secondary-button',field.prefix?'마지막 항목 삭제':'항목 삭제');remove.type='button';row.append(legend);renderFields([{...item,label:item.label==='item'?'값':item.label}],row,children);row.append(remove);const entry={row,legend,children,remove};entries.push(entry);list.append(row);
            remove.onclick=()=>{if(busy||field.prefix&&entries.at(-1)!==entry)return;entries.splice(entries.indexOf(entry),1);row.remove();refresh();add.focus();};refresh();row.querySelector('input,select')?.focus();
          };refresh();readers.push({key:field.key,value:()=>enabled&&!enabled.checked?undefined:entries.map(entry=>entry.children[0].value())});continue;
        }
        if(field.type==='array'){
          const group=node('fieldset'),legend=node('legend','',title);group.dataset.elicitationField='';group.append(legend);if(field.description)group.append(node('p','detail-path',field.description));group.append(node('p','detail-path',(field.minItems??0)+'~'+Math.min(field.maxItems??field.choices.length,field.choices.length)+'개 선택'));
          const choices=[];for(const choice of field.choices){const label=node('label','question-choice'),input=node('input');input.type='checkbox';label.append(input,node('span','',choice.label));group.append(label);choices.push({input,value:choice.value});}
          parent.append(group);readers.push({key:field.key,value:()=>{const selected=choices.filter(choice=>choice.input.checked).map(choice=>choice.value);return selected.length||field.required?selected:undefined;}});continue;
        }
        const label=node('label','',title),input=node(field.choices||field.type==='boolean'?'select':'input');label.dataset.elicitationField='';input.id=id;label.append(input);parent.append(label);
        if(field.description){const help=node('p','detail-path',field.description);help.id=id+'-help';input.setAttribute('aria-describedby',help.id);parent.append(help);}
        if(field.choices||field.type==='boolean'){
          const options=field.choices||[{value:true,label:'예'},{value:false,label:'아니요'}],empty=node('option','','선택하세요');empty.value='';input.append(empty);for(const [index,choice]of options.entries()){const option=node('option','',choice.label);option.value=String(index);input.append(option);}input.required=field.required;
          readers.push({key:field.key,value:()=>input.value===''?undefined:options[Number(input.value)].value});
        }else if(['number','integer'].includes(field.type)){
          input.type='number';input.step=field.type==='integer'?'1':'any';input.required=field.required;if(field.minimum!==undefined)input.min=field.minimum;if(field.maximum!==undefined)input.max=field.maximum;readers.push({key:field.key,value:()=>input.value===''?undefined:Number(input.value)});
          const constraints=[];if(field.exclusiveMinimum!==undefined)constraints.push(field.exclusiveMinimum+'보다 큰 값');if(field.exclusiveMaximum!==undefined)constraints.push(field.exclusiveMaximum+'보다 작은 값');if(field.multipleOf!==undefined)constraints.push(field.multipleOf+'의 배수');if(constraints.length){const help=node('p','detail-path',constraints.join(' · '));help.id=id+'-number-help';input.setAttribute('aria-describedby',[input.getAttribute('aria-describedby'),help.id].filter(Boolean).join(' '));parent.append(help);}
        }else{
          input.type={email:'email',uri:'url',date:'date'}[field.format]||'text';input.maxLength=10000;input.required=field.required&&(field.minLength??0)>0;if(field.format==='date-time')input.placeholder='2026-10-28T09:00:00+09:00';
          const formats={uuid:['f81d4fae-7dec-11d0-a765-00a0c91e6bf6','하이픈으로 구분한 UUID를 입력하세요. urn:uuid: 접두어는 포함하지 않습니다.'],hostname:['example.com','영문·숫자·하이픈의 호스트 이름을 입력하세요. URL이나 포트는 포함하지 않습니다.'],ipv4:['192.0.2.1','IPv4 주소만 입력하세요. 앞자리 0·포트·서브넷 길이는 포함하지 않습니다.'],ipv6:['2001:db8::1','IPv6 주소만 입력하세요. 대괄호·영역 식별자·서브넷 길이는 포함하지 않습니다.']};
          formats['json-pointer']=['/items/0/name','JSON Pointer 문자열을 입력하세요. 빈 문자열은 문서 전체입니다. 키 안의 ~는 ~0, /는 ~1로 적으며 # URI 조각은 사용하지 않습니다.'];
          formats['relative-json-pointer']=['1/items/0','선행 0 없는 상위 단계 수(0 허용) 뒤에 /경로 또는 #을 입력하세요. 예: 0, 1/items/0, 0#. 실제 대상의 존재 여부는 확인하지 않습니다.'];
          formats.time=['09:00:00+09:00','시:분:초와 Z 또는 ±시:분의 시간대를 입력하세요. 소수 초를 지원하며 입력한 시간대와 표기를 그대로 전송합니다.'];
          formats.duration=['P1DT2H30M','기간을 입력하세요. 예: P2W, P1Y2M3D, PT30M. 주는 다른 단위와 섞지 않으며 소수·부호·지수 표기는 지원하지 않습니다. 연·일 사이의 월, 시·초 사이의 분은 생략할 수 없습니다.'];
          formats.regex=['^[A-Z][0-9]+$','ECMAScript 정규식 본문을 입력하세요. /구분자/나 별도 플래그로 해석하지 않으며 Unicode(u) 문법만 확인합니다. 입력한 식을 데이터에 실행하지 않습니다. 빈 식도 유효합니다.'];
          formats['uri-reference']=['../items?view=all#details','절대 URI 또는 상대 경로·쿼리·조각을 입력하세요. 비ASCII 문자와 공백은 % 인코딩해야 합니다. 실제 주소를 열거나 기준 주소로 변환하지 않습니다. 빈 참조도 유효합니다.'];
          formats.iri=['https://예시.한국/문서','Unicode 주소를 스킴과 함께 입력하세요. 실제 주소를 열거나 글자·호스트 이름을 변환하지 않습니다.'];
          formats['iri-reference']=['../문서?검색=예시#요약','Unicode 주소 또는 상대 경로·쿼리·조각을 입력하세요. 빈 참조도 유효하며 실제 주소로 해석하거나 접속하지 않습니다.'];
          if(formats[field.format]){const [example,text]=formats[field.format],help=node('p','field-help',text);input.placeholder=example;input.spellcheck=false;help.id=id+'-format-help';input.setAttribute('aria-describedby',[input.getAttribute('aria-describedby'),help.id].filter(Boolean).join(' '));parent.append(help);}
          if(field.pattern!==undefined){const help=node('p','field-help','정규식 조건: '+JSON.stringify(field.pattern)+' · Unicode 문법으로 부분 일치를 확인합니다. 전체 일치가 필요하면 ^와 $를 사용하세요. 처리 한도를 넘으면 전송하지 않고 입력을 유지합니다.');help.id=id+'-pattern-help';input.setAttribute('aria-describedby',[input.getAttribute('aria-describedby'),help.id].filter(Boolean).join(' '));parent.append(help);}
          let includeEmpty=null;
          if(['json-pointer','regex','uri-reference','iri-reference'].includes(field.format)&&!field.required){const label=node('label','question-choice',field.format==='regex'?'빈 정규식을 전송':field.format==='uri-reference'?'빈 URI 참조를 전송':field.format==='iri-reference'?'빈 IRI 참조를 전송':'빈 문자열을 문서 전체 포인터로 전송'),toggle=node('input');toggle.type='checkbox';label.prepend(toggle);parent.append(label);includeEmpty=toggle;}
          readers.push({key:field.key,value:()=>input.value!==''||field.required||includeEmpty?.checked?input.value:undefined});
        }
      }}renderFields(form.fields,root,fields);
    }
    const error=node('p','form-error'),actions=node('div','approval-actions'),accept=node('button','primary-button',form.mode==='url'?'웹 절차 완료':'입력 전송');error.setAttribute('role','alert');accept.type='submit';
    const message=reason=>String(reason.message||reason).replace(/^Error invoking remote method '[^']+': (?:Error: )?/,'');
    function sync(){for(const input of root.querySelectorAll('input,select,textarea,button'))input.disabled=busy||input.dataset.inputLimit==='true';accept.disabled=busy||form.mode==='url'&&!opened;}
    async function submit(action){if(busy)return;let content;try{content=action==='accept'&&['form','openai/form'].includes(form.mode)?contentValues():null;if(content!==null&&(Object.keys(content).length<form.minProperties||Object.keys(content).length>form.maxProperties))throw new Error('전송할 전체 항목을 '+form.minProperties+'~'+form.maxProperties+'개 선택해주세요.');}catch(reason){error.textContent=message(reason);return;}busy=true;error.textContent='';sync();try{await send({action,content});}catch(reason){busy=false;error.textContent=message(reason);sync();}}
    for(const [action,title]of [['decline','거절'],['cancel','요청 취소']]){const button=node('button','secondary-button',title);button.type='button';button.onclick=()=>submit(action);actions.append(button);}
    root.onsubmit=event=>{event.preventDefault();if(root.reportValidity())submit('accept');};actions.append(accept);root.append(error,actions);sync();return root;
  };
})();
