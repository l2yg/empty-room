(() => {
  const node=(tag,cls,text)=>{const element=document.createElement(tag);element.className=cls||'';if(text!==undefined)element.textContent=text;return element;};
  window.WorkspaceElicitationForm=(item,send,open)=>{
    const form=item.params.form,root=node('form','question-form execution-approval'),fields=[];
    root.append(node('h4','',form.serverName+'의 추가 입력 요청'),node('p','',form.message));
    let opened=item.params.opened===true,busy=false,openButton;
    if(form.mode==='url'){
      root.append(node('p','detail-path','웹 안내 · '+form.origin),node('p','field-help','브라우저에서 안내된 절차를 마친 뒤 완료를 알려주세요.'));
      openButton=node('button','secondary-button',opened?'웹 안내 다시 열기':'웹 안내 열기');openButton.type='button';
      openButton.onclick=async()=>{if(busy)return;busy=true;error.textContent='';sync();try{await open();opened=true;openButton.textContent='웹 안내 다시 열기';}catch(reason){error.textContent=message(reason);}finally{busy=false;sync();}};root.append(openButton);
    }else{
      root.append(node('p','field-help','전송하면 입력 내용이 '+form.serverName+'에 전달됩니다.'));
      for(const [index,field]of form.fields.entries()){
        const title=field.label+(field.required?' · 필수':' · 선택'),id='elicitation-'+item.id+'-'+index;
        if(field.type==='array'){
          const group=node('fieldset'),legend=node('legend','',title);group.append(legend);if(field.description)group.append(node('p','detail-path',field.description));group.append(node('p','detail-path',(field.minItems??0)+'~'+Math.min(field.maxItems??field.choices.length,field.choices.length)+'개 선택'));
          const choices=[];for(const choice of field.choices){const label=node('label','question-choice'),input=node('input');input.type='checkbox';label.append(input,node('span','',choice.label));group.append(label);choices.push({input,value:choice.value});}
          root.append(group);fields.push({key:field.key,value:()=>{const selected=choices.filter(choice=>choice.input.checked).map(choice=>choice.value);return selected.length||field.required?selected:undefined;}});continue;
        }
        const label=node('label','',title),input=node(field.choices||field.type==='boolean'?'select':'input');input.id=id;label.append(input);root.append(label);
        if(field.description){const help=node('p','detail-path',field.description);help.id=id+'-help';input.setAttribute('aria-describedby',help.id);root.append(help);}
        if(field.choices||field.type==='boolean'){
          const options=field.choices||[{value:true,label:'예'},{value:false,label:'아니요'}],empty=node('option','','선택하세요');empty.value='';input.append(empty);for(const [index,choice]of options.entries()){const option=node('option','',choice.label);option.value=String(index);input.append(option);}input.required=field.required;
          fields.push({key:field.key,value:()=>input.value===''?undefined:options[Number(input.value)].value});
        }else if(['number','integer'].includes(field.type)){
          input.type='number';input.step=field.type==='integer'?'1':'any';input.required=field.required;if(field.minimum!==undefined)input.min=field.minimum;if(field.maximum!==undefined)input.max=field.maximum;fields.push({key:field.key,value:()=>input.value===''?undefined:Number(input.value)});
        }else{
          input.type={email:'email',uri:'url',date:'date'}[field.format]||'text';input.maxLength=10000;input.required=field.required&&(field.minLength??0)>0;if(field.format==='date-time')input.placeholder='2026-10-28T09:00:00+09:00';
          fields.push({key:field.key,value:()=>input.value!==''||field.required?input.value:undefined});
        }
      }
    }
    const error=node('p','form-error'),actions=node('div','approval-actions'),accept=node('button','primary-button',form.mode==='url'?'웹 절차 완료':'입력 전송');error.setAttribute('role','alert');accept.type='submit';
    const message=reason=>String(reason.message||reason).replace(/^Error invoking remote method '[^']+': (?:Error: )?/,'');
    function sync(){for(const input of root.querySelectorAll('input,select,button'))input.disabled=busy;accept.disabled=busy||form.mode==='url'&&!opened;}
    async function submit(action){if(busy)return;const content=action==='accept'&&form.mode==='form'?Object.fromEntries(fields.map(field=>[field.key,field.value()]).filter(([,value])=>value!==undefined)):null;busy=true;error.textContent='';sync();try{await send({action,content});}catch(reason){busy=false;error.textContent=message(reason);sync();}}
    for(const [action,title]of [['decline','거절'],['cancel','요청 취소']]){const button=node('button','secondary-button',title);button.type='button';button.onclick=()=>submit(action);actions.append(button);}
    root.onsubmit=event=>{event.preventDefault();if(root.reportValidity())submit('accept');};actions.append(accept);root.append(error,actions);sync();return root;
  };
})();
