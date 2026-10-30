(() => {
  const node=(tag,cls,text)=>{const element=document.createElement(tag);element.className=cls||'';if(text!==undefined)element.textContent=text;return element;};
  window.WorkspaceElicitationForm=(item,send,open)=>{
    const form=item.params.form,root=node('form','question-form execution-approval'),fields=[];
    root.append(node('h4','',form.serverName+'의 추가 입력 요청'),node('p','',form.message));
    let opened=item.params.opened===true,busy=false,openButton,fieldSequence=0;
    const values=readers=>Object.fromEntries(readers.map(field=>[field.key,field.value()]).filter(([,value])=>value!==undefined));
    if(form.mode==='url'){
      root.append(node('p','detail-path','웹 안내 · '+form.origin),node('p','field-help','브라우저에서 안내된 절차를 마친 뒤 완료를 알려주세요.'));
      openButton=node('button','secondary-button',opened?'웹 안내 다시 열기':'웹 안내 열기');openButton.type='button';
      openButton.onclick=async()=>{if(busy)return;busy=true;error.textContent='';sync();try{await open();opened=true;openButton.textContent='웹 안내 다시 열기';}catch(reason){error.textContent=message(reason);}finally{busy=false;sync();}};root.append(openButton);
    }else{
      if(form.title)root.append(node('h5','',form.title));if(form.description)root.append(node('p','field-help',form.description));
      root.append(node('p','field-help','전송하면 입력 내용이 '+form.serverName+'에 전달됩니다.'));
      function renderFields(schemas,parent,readers){for(const field of schemas){
        const title=field.label+(field.required?' · 필수':' · 선택'),id='elicitation-'+item.id+'-'+fieldSequence++;
        if(field.type==='object'||field.type==='array'&&field.item){
          const group=node('fieldset','elicitation-group'),body=node('fieldset','elicitation-body');body.setAttribute('aria-label',field.label+' 입력 내용');group.dataset.elicitationField='';group.append(node('legend','',title));if(field.description)group.append(node('p','detail-path',field.description));
          let enabled=null;if(!field.required){const label=node('label','question-choice','이 항목 입력'),toggle=node('input');toggle.type='checkbox';label.prepend(toggle);group.append(label);enabled=toggle;body.disabled=true;body.hidden=true;toggle.onchange=()=>{body.disabled=!toggle.checked;body.hidden=!toggle.checked;};}group.append(body);parent.append(group);
          if(field.type==='object'){const children=[];renderFields(field.fields,body,children);readers.push({key:field.key,value:()=>enabled&&!enabled.checked?undefined:values(children)});continue;}
          body.append(node('p','field-help',field.minItems+'~'+field.maxItems+'개 항목을 입력하세요.'));
          const entries=[],list=node('div','elicitation-list'),add=node('button','secondary-button','항목 추가');add.type='button';body.append(list,add);
          const cost=schema=>1+(schema.type==='object'?schema.fields.reduce((total,child)=>total+cost(child),0):0);
          function refresh(){add.dataset.inputLimit=String(entries.length>=field.maxItems);add.disabled=busy||entries.length>=field.maxItems;entries.forEach((entry,index)=>entry.legend.textContent='항목 '+(index+1));}
          add.onclick=()=>{
            if(busy||entries.length>=field.maxItems)return;
            if(root.querySelectorAll('[data-elicitation-field]').length+cost(field.item)>200){error.textContent='입력 화면은 최대 200개 항목까지 펼칠 수 있습니다. 사용하지 않는 배열 항목을 삭제해주세요.';return;}
            const row=node('fieldset','elicitation-group'),legend=node('legend'),children=[],remove=node('button','secondary-button','항목 삭제');remove.type='button';row.append(legend);renderFields([{...field.item,label:field.item.label==='item'?'값':field.item.label}],row,children);row.append(remove);const entry={row,legend,children};entries.push(entry);list.append(row);
            remove.onclick=()=>{if(busy)return;entries.splice(entries.indexOf(entry),1);row.remove();refresh();add.focus();};refresh();row.querySelector('input,select')?.focus();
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
        }else{
          input.type={email:'email',uri:'url',date:'date'}[field.format]||'text';input.maxLength=10000;input.required=field.required&&(field.minLength??0)>0;if(field.format==='date-time')input.placeholder='2026-10-28T09:00:00+09:00';
          readers.push({key:field.key,value:()=>input.value!==''||field.required?input.value:undefined});
        }
      }}renderFields(form.fields,root,fields);
    }
    const error=node('p','form-error'),actions=node('div','approval-actions'),accept=node('button','primary-button',form.mode==='url'?'웹 절차 완료':'입력 전송');error.setAttribute('role','alert');accept.type='submit';
    const message=reason=>String(reason.message||reason).replace(/^Error invoking remote method '[^']+': (?:Error: )?/,'');
    function sync(){for(const input of root.querySelectorAll('input,select,button'))input.disabled=busy||input.dataset.inputLimit==='true';accept.disabled=busy||form.mode==='url'&&!opened;}
    async function submit(action){if(busy)return;const content=action==='accept'&&['form','openai/form'].includes(form.mode)?values(fields):null;busy=true;error.textContent='';sync();try{await send({action,content});}catch(reason){busy=false;error.textContent=message(reason);sync();}}
    for(const [action,title]of [['decline','거절'],['cancel','요청 취소']]){const button=node('button','secondary-button',title);button.type='button';button.onclick=()=>submit(action);actions.append(button);}
    root.onsubmit=event=>{event.preventDefault();if(root.reportValidity())submit('accept');};actions.append(accept);root.append(error,actions);sync();return root;
  };
})();
