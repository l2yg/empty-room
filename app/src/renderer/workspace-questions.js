(() => {
  function node(tag,cls,text){const element=document.createElement(tag);element.className=cls||'';if(text!==undefined)element.textContent=text;return element;}
  window.WorkspaceQuestionForm=(item,send)=>{
    const form=node('form','question-form'),progress=node('p','detail-path'),error=node('p','form-error'),actions=node('div','detail-actions');
    progress.setAttribute('aria-live','polite');error.setAttribute('role','alert');let step=0,busy=false;
    const fields=(item.params.questions||[]).map((question,index)=>{
      const fieldset=node('fieldset'),legend=node('legend','',question.question);fieldset.append(legend);
      const choices=[],group='question-'+item.id+'-'+index,multiple=question.multiple===true;
      const min=multiple?(question.minSelections??1):1,max=multiple?(question.maxSelections??Math.min(20,(question.options?.length||0)+(question.isOther?1:0))):1;
      if(multiple)fieldset.append(node('p','detail-path',min===max?min+'개 선택':min+'~'+max+'개 선택'));
      const text=node('input');text.type=question.isSecret?'password':'text';text.maxLength=8000;text.autocomplete='off';
      const textLabel=node('label','',question.options?.length?'직접 입력':'답변');textLabel.append(text);
      for(const option of question.options||[]){const label=node('label','question-choice'),input=node('input');input.type=multiple?'checkbox':'radio';input.name=group;input.value=option.label;input.required=!multiple;const copy=node('span');copy.append(node('strong','',option.label),node('small','',option.description));label.append(input,copy);fieldset.append(label);choices.push(input);}
      let other;
      if(choices.length&&question.isOther){const label=node('label','question-choice');other=node('input');other.type=multiple?'checkbox':'radio';other.name=group;other.value='__free_text__';other.required=!multiple;label.append(other,node('span','','직접 입력'));fieldset.append(label);}
      if(!choices.length||other)fieldset.append(textLabel);
      function sync(event){text.disabled=Boolean(choices.length&&!other?.checked);text.required=!text.disabled;textLabel.hidden=text.disabled;error.textContent='';if(event?.target===other&&other.checked)text.focus();}
      text.oninput=()=>{error.textContent='';};
      for(const input of [...choices,...(other?[other]:[])])input.onchange=sync;
      sync();form.append(fieldset);
      const answer=()=>[...choices.filter(input=>input.checked).map(input=>input.value),...(!choices.length||other?.checked?[text.value]:[])];
      return {fieldset,legend,sync,answer,id:question.id,validate:()=>{const values=answer();return values.length<min||values.length>max?(min===max?min+'개를 선택해주세요.':min+'~'+max+'개를 선택해주세요.'):values.some(value=>!value.trim())?'답변을 입력해주세요.':new Set(values).size!==values.length?'같은 답변을 중복해서 선택할 수 없습니다.':'';}};
    });
    const previous=node('button','secondary-button','이전'),submit=node('button','primary-button');previous.type='button';submit.type='submit';
    function render(){progress.textContent='질문 '+(step+1)+' / '+fields.length;fields.forEach((field,index)=>{field.fieldset.hidden=index!==step;field.fieldset.disabled=busy||index!==step;});previous.hidden=step===0;previous.disabled=busy;submit.disabled=busy;submit.textContent=busy?'보내는 중…':step===fields.length-1?'답변 보내기':'다음';}
    previous.onclick=()=>{step--;error.textContent='';render();};
    form.onsubmit=async event=>{event.preventDefault();if(busy||!form.reportValidity())return;
      error.textContent=fields[step].validate();if(error.textContent){fields[step].fieldset.querySelector('input')?.focus();return;}
      if(step<fields.length-1){step++;render();fields[step].fieldset.querySelector('input')?.focus();return;}
      busy=true;error.textContent='';render();
      try{await send(Object.fromEntries(fields.map(field=>[field.id,{answers:field.answer()}])));}
      catch(reason){busy=false;error.textContent=reason.message;render();}
    };
    actions.append(previous,submit);form.append(progress,error,actions);render();return form;
  };
})();
