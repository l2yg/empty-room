(() => {
  const $=id=>document.getElementById(id),model=document.createElement('select'),effort=document.createElement('select');
  model.id='agent-model';$('agent-model').replaceWith(model);effort.id='agent-effort';
  const label=document.createElement('label');label.textContent='추론 강도';label.append(effort);model.closest('.field-row').after(label);
  const status=document.createElement('p');status.className='field-help';status.setAttribute('role','status');
  const retry=document.createElement('button');retry.type='button';retry.className='secondary-button';retry.textContent='모델 목록 다시 불러오기';retry.hidden=true;label.after(status,retry);
  let models=[],version=0,profile=null;
  function option(value,text){const item=document.createElement('option');item.value=value;item.textContent=text;return item;}
  function setEfforts(selected=''){
    const current=models.find(item=>item.id===model.value),choices=current?.efforts||[];
    effort.replaceChildren(option('',current?.defaultEffort?'기본값 · '+current.defaultEffort:'제공자 기본값'),...choices.map(item=>{const value=option(item.value,item.value);value.title=item.description;return value;}));
    if(selected&&!choices.some(item=>item.value===selected))effort.append(option(selected,selected+' · 저장된 설정, 목록에서 확인되지 않음'));
    effort.value=selected;
  }
  function render(selectedModel='',selectedEffort=''){
    model.replaceChildren(option('','자동 · 제공자 설정 사용'),...models.map(item=>option(item.id,item.name)));
    if(selectedModel&&!models.some(item=>item.id===selectedModel))model.append(option(selectedModel,selectedModel+' · 저장된 모델, 목록에서 확인되지 않음'));
    model.value=selectedModel;setEfforts(selectedEffort);
  }
  async function load(selectedModel=model.value,selectedEffort=effort.value){
    const current=++version;model.disabled=true;effort.disabled=true;retry.hidden=true;status.textContent='구독 연결의 모델 목록을 불러오는 중…';render(selectedModel,selectedEffort);
    try{const result=await window.room.request('workspace.provider.models');if(current!==version)return;models=result;render(selectedModel,selectedEffort);status.textContent=profile?.legacy?.providerUnconfirmed?'이전 제공자 정보가 없습니다. 현재 선택을 확인하고 저장하면 실행에 사용합니다.':'변경한 모델과 추론 강도는 다음 작업부터 적용됩니다.';}
    catch(error){if(current!==version)return;status.textContent='목록을 불러오지 못했습니다. 저장된 설정은 유지됩니다. '+error.message;retry.hidden=false;}
    finally{if(current===version){model.disabled=false;effort.disabled=false;}}
  }
  function configure(agent){
    if($('agent-provider').value!=='codex'){version++;models=[];render(agent?.model||'',agent?.effort||'');model.disabled=true;effort.disabled=true;retry.hidden=true;status.textContent='이 제공자의 구조화 실행 연결은 준비 중입니다. 저장된 모델과 추론 강도는 그대로 유지합니다.';return;}
    load(agent?.model||'',agent?.effort||'');
  }
  model.onchange=()=>setEfforts('');retry.onclick=()=>load();
  $('agent-provider').onchange=()=>configure(profile?.provider===$('agent-provider').value?profile:null);
  window.addEventListener('workspace:agent-editor',event=>{models=[];profile=event.detail;configure(profile);});
  render();
})();
