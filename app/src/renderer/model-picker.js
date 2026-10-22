window.RoomModelPicker = ({getModels,getValue,onChange,onError,title='모델 선택',compact=false,getProvider,getProviders,getLoading=()=>false}) => {
  const U=window.RoomUI;
  const root=U.node('div','model-picker-control'), summary=U.node('div','model-picker-summary');
  const name=U.node('strong','model-picker-name'), strength=U.node('span','model-picker-strength');
  const trigger=U.button({text:'변경',icon:'openai',label:title+' 변경',variant:compact?'ghost':'outline',size:'sm',onClick:open});
  summary.append(U.icon('openai'),name,strength);root.append(summary,trigger);
  if(compact){summary.hidden=true;root.classList.add('is-compact');}
  let inlineEffort, effortKey='';
  function supportedEffort(model, current) {
    const supported=(model?.efforts||[]).map(item=>item.reasoningEffort).filter(Boolean);
    if(supported.includes(current))return current;
    if(supported.includes(model?.defaultEffort))return model.defaultEffort;
    return supported[0]||'';
  }
  function update() {
    if(getLoading()) {
      name.textContent='모델 불러오는 중…';strength.textContent='';trigger.disabled=true;
      if(compact)trigger.querySelector('span:not(.ui-icon)').textContent='모델 불러오는 중…';
      return;
    }
    const models=getModels(), value=getValue(), model=models.find(item=>item.id===value.model)||models.find(item=>item.default)||models[0];
    const icon=model?.provider&&model.provider!=='codex'?'terminal':'openai';
    trigger.querySelector('.ui-icon')?.replaceWith(U.icon(icon));summary.querySelector('.ui-icon')?.replaceWith(U.icon(icon));
    const effort=supportedEffort(model,value.effort);
    name.textContent=model?(model.name||model.id):'모델 연결 필요';
    strength.textContent='추론 강도 · '+(effort||'정보 미확인');
    trigger.disabled=!models.length&&!getProviders?.().length;
    if(compact)trigger.querySelector('span:not(.ui-icon)').textContent=(getProvider?getProvider()+' · ':'')+(model?(model.name||model.id)+(effort?' · '+effort:''):'모델 연결 필요');
    const options=(model?.efforts||[]).map(item=>({value:item.reasoningEffort,label:item.reasoningEffort}));
    const key=JSON.stringify([model?.id,options]);
    if(key!==effortKey) {
      effortKey=key;inlineEffort?.destroy();inlineEffort=null;
      if(options.length&&!compact) {
        inlineEffort=U.select({label:title+' 추론 강도',options,value:effort||options[0].value,onChange:async value=>{
          try{await onChange({model:model.id,effort:value});}catch(error){onError?.(error);}finally{update();}
        }});inlineEffort.element.classList.add('model-picker-effort');root.append(inlineEffort.element);
      }
    } else if(inlineEffort)inlineEffort.setValue(effort||options[0].value);
  }
  function open() {
    const providers=getProviders?.()||[];
    let selectedProvider=providers.find(item=>item.name===getProvider?.())||providers[0];
    let models=selectedProvider?.models||getModels();if(!models.length)return;
    const value=getValue();let model=models.find(item=>item.id===value.model)||models.find(item=>item.default)||models[0], effort=supportedEffort(model,value.effort);
    const content=U.node('div','model-picker-content'), choices=U.node('div','model-picker-models'), reasoning=U.node('div');
    let effortSelect, dialog, saving=false;
    const buttons=[];
    async function save() {
      if(saving)return;
      saving=true;content.inert=true;close.disabled=true;
      try {
        await onChange({model:model.id,effort:effort||null,...(selectedProvider?{provider:selectedProvider.id}:{})});
        if(root.isConnected)update();
      } catch(error) {
        const previous=getValue();model=models.find(item=>item.id===previous.model)||models.find(item=>item.default)||models[0];effort=supportedEffort(model,previous.effort);
        if(dialog.element.open){renderModels();renderEffort();}
        onError?.(error);
      } finally {saving=false;content.inert=false;close.disabled=false;}
    }
    function renderEffort() {
      effortSelect?.destroy();reasoning.replaceChildren();
      const options=(model.efforts||[]).map(item=>({value:item.reasoningEffort,label:item.reasoningEffort}));
      if(model.catalogWarning||model.stale)reasoning.append(U.node('p','ui-hint',model.catalogWarning?'모델 목록 갱신 실패 · '+model.catalogWarning:'저장된 CLI 모델 목록입니다. 최신 이용 가능 여부는 CLI 실행 시 확인됩니다.'));
      if(!options.length){effort='';reasoning.append(U.node('strong','','추론 강도'),U.node('p','ui-hint','이 모델의 지원 추론 강도 정보가 없어 CLI 기본 설정을 사용합니다.'));return;}
      const previous=effort;effort=supportedEffort(model,effort);
      effortSelect=U.select({label:'추론 강도',options,value:effort,onChange:value=>{effort=value;save();}});
      reasoning.append(U.field({label:'추론 강도',control:effortSelect.element}),U.node('p','ui-hint','이 모델이 제공하는 추론 강도만 표시합니다.'));
      if(previous&&previous!==effort)reasoning.append(U.node('p','ui-hint',previous+'를 지원하지 않아 '+effort+'로 변경했습니다.'));
    }
    function renderModels() {
    choices.replaceChildren();buttons.length=0;
    for(const item of models) {
      const button=U.button({text:item.name||item.id,icon:item.provider&&item.provider!=='codex'?'terminal':'openai',variant:'ghost',onClick:()=>{if(saving||model.id===item.id)return;model=item;buttons.forEach(entry=>entry.button.setAttribute('aria-pressed',String(entry.id===item.id)));renderEffort();save();}});
      button.setAttribute('aria-pressed',String(item.id===model.id));buttons.push({id:item.id,button});choices.append(button);
    }
    }
    renderModels();
    const close=U.button({text:'닫기',variant:'primary',onClick:()=>dialog.close()});
    if(getProvider) {
      const list=U.node('div','model-picker-providers');
      const disclosure=U.disclosure({title:'프로바이더 · '+(selectedProvider?.name||getProvider()),content:list});
      disclosure.element.classList.add('model-provider-disclosure');
      disclosure.element.querySelector('summary > span:not(.ui-icon)').prepend(U.icon('openai'));
      for(const provider of providers) {
        const option=U.button({text:provider.name,icon:provider.id==='codex'?'openai':'terminal',variant:'ghost',onClick:()=>{
          if(selectedProvider?.id===provider.id){disclosure.setOpen(false);return;}
          selectedProvider=provider;models=provider.models;model=models.find(item=>item.default)||models[0];
          const label=disclosure.element.querySelector('summary > span:not(.ui-icon)');label.textContent='프로바이더 · '+provider.name;label.prepend(U.icon(provider.id==='codex'?'openai':'terminal'));
          list.querySelectorAll('button').forEach(button=>button.setAttribute('aria-pressed',String(button===option)));
          disclosure.setOpen(false);renderModels();renderEffort();save();
        }});option.setAttribute('aria-pressed',String(provider.id===selectedProvider?.id));list.append(option);
      }
      if(!providers.length)list.append(U.node('p','ui-hint','현재 선택 가능한 다른 프로바이더가 없습니다.'));
      content.append(disclosure.element);
    }
    content.append(reasoning,U.node('p','ui-hint','사용 가능한 모델을 선택하세요.'),choices);renderEffort();
    dialog=U.modal({title,description:'선택하면 즉시 저장됩니다. 실행 중인 작업에는 다음 턴부터 적용됩니다.',content,footer:close,onClose:()=>effortSelect?.destroy()});dialog.open();
  }
  update();return {element:root,update,destroy(){inlineEffort?.destroy();root.remove();}};
};
