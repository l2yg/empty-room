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
      const cost=schema=>1+(schema.nullable?1:0)+(['union','choice'].includes(schema.type)?schema.variants.reduce((total,variant)=>total+(variant.type==='null'?0:cost(variant)),0):schema.type==='object'?schema.fields.reduce((total,child)=>total+cost(child),0):0);
      function renderFields(schemas,parent,readers){for(const field of schemas){
        const title=field.label+(field.required?' · 필수':' · 선택'),id='elicitation-'+item.id+'-'+fieldSequence++;
        if(field.type==='enum'){
          const label=node('label','',title),select=node('select');label.dataset.elicitationField='';select.required=field.required;select.id=id;label.append(select);parent.append(label);const empty=node('option','','선택하세요');empty.value='';select.append(empty);
          for(const [index,choice]of field.choices.entries()){const option=node('option','',choice.label);option.value=String(index);select.append(option);}
          if(field.description){const help=node('p','detail-path',field.description);help.id=id+'-help';select.setAttribute('aria-describedby',help.id);parent.append(help);}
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
            for(const [key,names]of Object.entries(field.dependentRequired||{}))if(names.length)body.append(node('p','field-help',key+' 항목을 입력하면 함께 필요합니다: '+names.join(', ')));
            if(field.additional){
              if(field.requiredAdditional?.length)body.append(node('p','field-help','반드시 입력할 추가 키: '+field.requiredAdditional.join(', ')));
              const list=node('div','elicitation-list'),add=node('button','secondary-button','추가 키 입력');add.type='button';body.append(node('p','field-help','추가 키는 최대 20개이며 기존 이름과 겹치지 않게 입력하세요.'),list,add);
              const refresh=()=>{add.dataset.inputLimit=String(extra.length>=20);add.disabled=busy||extra.length>=20;};
              add.onclick=()=>{
                if(busy||extra.length>=20)return;
                if(root.querySelectorAll('[data-elicitation-field]').length+cost(field.additional)+1>200){error.textContent='입력 화면은 최대 200개 항목까지 펼칠 수 있습니다.';return;}
                const row=node('fieldset','elicitation-group'),label=node('label','','추가 키 이름'),input=node('input'),readers=[],remove=node('button','secondary-button','추가 키 삭제');row.dataset.elicitationField='';input.type='text';input.maxLength=200;input.required=true;label.append(input);row.append(node('legend','','추가 항목'),label);renderFields([{...field.additional,label:'추가 값'}],row,readers);remove.type='button';row.append(remove);const entry={input,readers};extra.push(entry);list.append(row);remove.onclick=()=>{if(busy)return;extra.splice(extra.indexOf(entry),1);row.remove();refresh();add.focus();};refresh();input.focus();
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
          readers.push({key:field.key,value:()=>input.value!==''||field.required?input.value:undefined});
        }
      }}renderFields(form.fields,root,fields);
    }
    const error=node('p','form-error'),actions=node('div','approval-actions'),accept=node('button','primary-button',form.mode==='url'?'웹 절차 완료':'입력 전송');error.setAttribute('role','alert');accept.type='submit';
    const message=reason=>String(reason.message||reason).replace(/^Error invoking remote method '[^']+': (?:Error: )?/,'');
    function sync(){for(const input of root.querySelectorAll('input,select,button'))input.disabled=busy||input.dataset.inputLimit==='true';accept.disabled=busy||form.mode==='url'&&!opened;}
    async function submit(action){if(busy)return;let content;try{content=action==='accept'&&['form','openai/form'].includes(form.mode)?contentValues():null;if(content!==null&&(Object.keys(content).length<form.minProperties||Object.keys(content).length>form.maxProperties))throw new Error('전송할 전체 항목을 '+form.minProperties+'~'+form.maxProperties+'개 선택해주세요.');}catch(reason){error.textContent=message(reason);return;}busy=true;error.textContent='';sync();try{await send({action,content});}catch(reason){busy=false;error.textContent=message(reason);sync();}}
    for(const [action,title]of [['decline','거절'],['cancel','요청 취소']]){const button=node('button','secondary-button',title);button.type='button';button.onclick=()=>submit(action);actions.append(button);}
    root.onsubmit=event=>{event.preventDefault();if(root.reportValidity())submit('accept');};actions.append(accept);root.append(error,actions);sync();return root;
  };
})();
