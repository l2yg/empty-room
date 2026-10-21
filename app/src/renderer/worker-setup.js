window.RoomWorkerSetup = ({ getState, getCoordinator, request, navigate, openTerminal, showSettings, onError }) => {
  const U = window.RoomUI, $ = id => document.getElementById(id);
  const logos = {claude:'claude-color',codex:'openai',gemini:'gemini-color',copilot:'copilot-color',opencode:'opencode',grok:'grok',cursor:'cursor',goose:'goose',amp:'amp-color',qwen:'qwen-color',kimi:'kimi-color',cline:'cline',kiro:'kiro-color',trae:'trae-color',antigravity:'antigravity-color',vibe:'mistral-color',devin:'devin-color',openclaw:'openclaw-color'};
  function providerIcon(id) {
    if(id==='codex')return U.icon('openai');
    if(!logos[id]) return U.icon('terminal');
    const image=U.node('img','worker-provider-logo');image.src='../../resources/icons/providers/'+logos[id]+'.svg';image.alt='';image.width=21;image.height=21;image.decoding='async';image.loading='lazy';
    image.onerror=()=>image.replaceWith(U.icon('terminal'));return image;
  }
  let saved = {};
  try { saved = JSON.parse(localStorage.getItem('empty-room-workers') || '{}'); } catch {}
  let count = Math.max(1, Math.min(4, Number(saved.count) || 4));
  const slots = Array.from({ length:4 }, (_, index) => saved.slots?.[index] || null);
  let selected = 0, paletteOpen = false;
  let providerListKey = '', renderKey = '';
  let modelPickers=[];
  const root = U.node('section', 'worker-setup'); root.id = 'workers-view'; root.hidden = true;
  root.setAttribute('aria-label', '워커 설정'); $('home-view').after(root);
  const header = U.node('header', 'worker-setup-header'), heading = U.node('div');
  const back = U.button({text:'돌아가기',icon:'arrow_forward',variant:'ghost',onClick:()=>navigate('home',true)});
  back.querySelector('.ui-icon').classList.add('worker-back-icon');
  const navigation=U.node('div','worker-page-navigation');navigation.append(back);
  heading.append(U.node('span','eyebrow','YOUR TEAM'),U.node('h1','','작은 팀, 함께하는 작업'),U.node('p','','함께할 모델을 고르세요. 역할은 코디네이터가 나눕니다.'));
  const actions = U.node('div','worker-setup-actions');
  const fewer = U.button({text:'−',label:'워커 한 명 줄이기',variant:'ghost',size:'icon',onClick:()=>resize(count-1)});
  const more = U.button({icon:'add',label:'워커 한 명 추가',variant:'ghost',size:'icon',onClick:()=>resize(count+1)});
  const total=U.node('strong','worker-total');total.setAttribute('aria-live','polite');
  const counter=U.node('div','worker-counter');counter.setAttribute('role','group');counter.setAttribute('aria-label','총 워커 수');counter.append(fewer,total,more);
  const providers = U.button({text:'프로바이더 설정',icon:'settings',variant:'outline',onClick:()=>openProviders(selected)});
  const reset=U.button({text:'재설정',icon:'refresh',variant:'ghost',onClick:async()=>{
    reset.disabled=true;
    try {
      const accepted=await U.confirm({title:'워커 설정을 재설정할까요?',message:'워커 4명과 기본 프로바이더로 되돌립니다.\n수동 모델 선택을 해제하고 모두 코디네이터 모델·추론 강도를 자동으로 따릅니다.',confirmText:'네',cancelText:'아니요'});
      if(!accepted)return;
      count=4;selected=0;slots.fill(null);persist();render();
      U.toast({title:'워커 설정을 기본값으로 되돌렸습니다.',variant:'success'});
    } catch(error) {onError(error);} finally {reset.disabled=false;}
  }});
  actions.append(counter,reset,providers); header.append(heading,actions);
  const layout = U.node('div','worker-setup-layout'), grid = U.node('div','worker-card-grid');
  const sidePanel=U.sidePanel({title:'프로바이더 선택',onClose:()=>{paletteOpen=false;renderKey='';layout.classList.remove('has-palette');providers.setAttribute('aria-expanded','false');grid.querySelectorAll('.is-selected').forEach(card=>card.classList.remove('is-selected'));}});
  const panel=sidePanel.body;layout.append(grid,sidePanel.element);
  function openProviders(index) {selected=index;paletteOpen=true;render();sidePanel.open();}
  const mcp = U.node('section','worker-mcp'), status = U.node('div','worker-mcp-list'); status.setAttribute('role','status');
  let checking = false, mcpConnected = false;
  async function refresh(reload=false) {
    if(checking) return; checking=true; status.textContent='MCP 연결을 확인하고 있습니다…';
    try {
      const result = await request(reload?'mcp.reload':'mcp.status');
      status.replaceChildren();
      if(!result.servers.length) status.append(U.node('p','ui-hint','작업을 시작하면 CLI마다 작업실 MCP를 연결합니다. 외부 MCP는 각 CLI의 설정을 사용합니다.'));
      for(const server of result.servers) {
        const row=U.node('div','worker-mcp-row');
        row.append(U.node('strong','',server.name),U.node('span','',`${server.tools}개 도구 · ${server.status}`)); status.append(row);
      }
    } catch(error) {
      const message=error.message||String(error);
      status.textContent=/지원하지 않는 요청|허용되지 않은 메서드/.test(message)?'실행 중인 앱과 백엔드 버전이 일치하지 않습니다. 개발 앱은 완전히 종료 후 다시 실행하고, 배포 앱은 최신 빌드로 교체해주세요.':/먼저.*CLI|연결.*먼저/.test(message)?'CLI 연결 완료 후 MCP 상태를 자동 확인합니다.':'MCP 조회 실패 · '+message;
    }
    finally {checking=false;}
  }
  function help() {
    const content=U.node('div');
    content.append(U.node('p','','작업실 통신 MCP는 각 CLI에 자동 연결합니다. 외부 MCP 추가·로그인은 해당 프로바이더 CLI에서 설정하세요. 외부 서버 목록은 이 화면에서 통합 조회하지 않습니다.'));
    content.append(U.button({text:'기본 CLI에서 설정',icon:'terminal',variant:'primary',onClick:()=>{dialog.close();openTerminal(getState().defaultProvider);}}));
    const dialog=U.modal({title:'MCP 설정 도움',content});dialog.open();
  }
  const mcpActions=U.node('div','worker-setup-actions');
  mcpActions.append(U.button({text:'연결 확인',icon:'refresh',variant:'ghost',onClick:()=>refresh()}),U.button({text:'상태 새로고침',icon:'refresh',variant:'outline',onClick:()=>refresh(true)}),U.button({text:'MCP 설정',icon:'settings',variant:'outline',onClick:help}));
  mcp.append(status,mcpActions);
  const toolDetails=U.disclosure({title:'도구 연결 · MCP',icon:'terminal',content:mcp});
  const demo=$('demo'),demoChoice=U.choice({type:'checkbox',label:'데모 모드',checked:demo.checked});
  demoChoice.querySelector('input').id='demo';demo.closest('label').replaceWith(demoChoice);
  const advanced=U.disclosure({title:'실행 옵션',icon:'settings',content:$('run-settings')});
  const details=U.node('div','worker-setup-details');details.append(toolDetails.element,advanced.element);
  root.append(navigation,header,layout,details);
  const trigger=U.button({text:'워커 설정 · 4명',icon:'groups',variant:'ghost',size:'sm',onClick:async()=>{await navigate('workers');refresh();}});
  $('home-settings-trigger').append(trigger);
  function connectedProviders() {
    const state=getState(), connection=state.connection;
    return state.agents.filter(agent=>agent.installed&&agent.enabled&&agent.orchestration&&connection.providers?.some(provider=>provider.id===agent.id));
  }
  function config(index) {
    const available=connectedProviders();
    const provider=available.find(agent=>agent.id===slots[index]?.provider)||available.find(agent=>agent.id===getState().defaultProvider)||available[0];
    const saved=slots[index];
    const model=(getState().connection.models||[]).find(item=>item.provider===provider?.id&&item.id===saved?.model);
    return {provider:provider?.id||'',mode:saved?.mode==='manual'?'manual':'auto',model:model?.id||'',effort:model?saved?.effort||null:null};
  }
  function persist() {
    $('max-workers').value=String(count);
    trigger.querySelector('span:not(.ui-icon)').textContent=`워커 설정 · ${count}명`;
    try { localStorage.setItem('empty-room-workers',JSON.stringify({count,slots})); } catch(error) {onError(error);}
  }
  function resize(value) {count=Math.max(1,Math.min(4,value));selected=Math.min(selected,count-1);persist();render();}
  function assign(index,provider) {if(!connectedProviders().some(agent=>agent.id===provider))return;slots[index]={provider,model:''};persist();render();}
  function render() {
    const state=getState();
    if(state.connection.connected&&!mcpConnected) {mcpConnected=true;refresh();}
    else if(!state.connection.connected) {mcpConnected=false;status.textContent='CLI 연결 완료 후 MCP 상태를 자동 확인합니다.';}
    const available=connectedProviders();
    const key=JSON.stringify([count,slots,selected,paletteOpen,state.defaultProvider,getCoordinator(),state.connection.models,available.map(agent=>[agent.id,agent.name])]);
    if(key===renderKey)return;renderKey=key;
    modelPickers.forEach(picker=>picker.destroy());modelPickers=[];
    layout.classList.toggle('has-palette',paletteOpen);
    total.textContent=`${count}명`;total.title='최대 4명';
    providers.setAttribute('aria-expanded',String(paletteOpen)); fewer.disabled=count===1;more.disabled=count===4;
    grid.replaceChildren(...Array.from({length:count},(_,index)=>{
      const setting=config(index),agent=state.agents.find(item=>item.id===setting.provider);
      const card=U.node('article','worker-card'+(paletteOpen&&selected===index?' is-selected':''));
      card.tabIndex=0;card.setAttribute('aria-label',`워커 ${index+1} · ${agent?.name||'연결 필요'}`);
      card.addEventListener('click',event=>{if(event.target.closest('button,.worker-provider-name,[role="combobox"],[role="option"]'))return;if(selected!==index){selected=index;render();}});
      card.addEventListener('keydown',event=>{if(event.target===card&&['Enter',' '].includes(event.key)){event.preventDefault();openProviders(index);}});
      card.addEventListener('dragover',event=>{if(event.dataTransfer.types.includes('application/x-room-provider')){event.preventDefault();event.dataTransfer.dropEffect='copy';card.classList.add('is-drop');}});
      card.addEventListener('dragleave',()=>card.classList.remove('is-drop'));
      card.addEventListener('drop',event=>{event.preventDefault();card.classList.remove('is-drop');assign(index,event.dataTransfer.getData('application/x-room-provider'));});
      const top=U.node('div','worker-card-heading');top.append(U.node('strong','',`워커 ${String(index+1).padStart(2,'0')}`),U.badge({text:'역할 배정 대기',status:'pending'}));
      const providerRow=U.node('div','worker-provider-row');
      const changeProvider=event=>{event.stopPropagation();openProviders(index);};
      const name=U.node('div','worker-provider-name');name.append(U.node('span','',agent?.name||'프로바이더 연결'));
      name.prepend(providerIcon(setting.provider));
      const change=U.button({text:'변경',icon:'expand_more',iconPosition:'end',variant:'outline',size:'sm',label:`워커 ${index+1} 프로바이더 변경`,onClick:changeProvider});
      providerRow.append(name,change);card.append(top,providerRow);
      const modeControl=U.segmentedControl({label:`워커 ${index+1} 모델 설정`,value:setting.mode,items:[{value:'auto',label:'자동',icon:'refresh'},{value:'manual',label:'수동',icon:'settings'}],onChange:mode=>{
          const coordinator=getCoordinator(),models=(state.connection.models||[]).filter(item=>item.provider===setting.provider),defaultModel=models.find(item=>item.id===coordinator.model)||models.find(item=>item.default)||models[0];
          const effort=(defaultModel?.efforts||[]).some(item=>item.reasoningEffort===coordinator.effort)?coordinator.effort:defaultModel?.defaultEffort||null;
          slots[index]={...config(index),mode,...(mode==='manual'&&!setting.model?{model:defaultModel?.id||'',effort}:{})};persist();render();
      }});modeControl.element.classList.add('worker-model-mode');card.append(modeControl.element);
      if(setting.mode==='manual') {
        const picker=window.RoomModelPicker({title:`워커 ${index+1} 모델`,getModels:()=>(getState().connection.models||[]).filter(item=>item.provider===config(index).provider),getValue:()=>config(index),onError,onChange:value=>{slots[index]={...config(index),mode:'manual',...value};persist();render();}});modelPickers.push(picker);card.append(picker.element);
      } else {
        const coordinator=getCoordinator(),models=(state.connection.models||[]).filter(item=>item.provider===setting.provider),model=models.find(item=>item.id===coordinator.model)||models.find(item=>item.default)||models[0];
        const note=U.node('p','worker-auto-model');note.append(U.icon('refresh'),U.node('span','',model?`${model.name||model.id} · 코디네이터 따라가기`:'코디네이터 모델 따라가기'));card.append(note);
        const effort=model?.provider===state.defaultProvider?coordinator.effort||model?.defaultEffort:model?.defaultEffort;
        card.append(U.node('p','worker-auto-effort','추론 강도 · '+(effort||'CLI 기본값')+' · 자동'));
      }
      if(!agent) card.append(U.node('p','worker-warning','연결된 프로바이더가 없습니다. 설치 · 연결 관리에서 연결해주세요.'));
      return card;
    }));
    const nextProviderKey=JSON.stringify([state.defaultProvider,available.map(agent=>[agent.id,agent.name])]);
    const hint=`카드로 끌어 놓거나 클릭하면 워커 ${selected+1}에 배정됩니다.`;
    if(nextProviderKey===providerListKey) {panel.querySelector('.ui-hint').textContent=hint;return;}
    providerListKey=nextProviderKey;
    panel.replaceChildren(U.node('p','ui-hint',hint));
    const list=U.node('div','worker-provider-list');
    if(!available.length) list.append(U.node('p','ui-hint','연결된 프로바이더가 없습니다. 먼저 CLI 연결을 완료해주세요.'));
    for(const agent of [...available].sort((a,b)=>Number(b.id===state.defaultProvider)-Number(a.id===state.defaultProvider))) {
      const item=U.button({text:agent.name+(agent.id===state.defaultProvider?' · 기본':''),icon:agent.id==='codex'?'openai':'terminal',variant:'outline',onClick:()=>assign(selected,agent.id)});
      item.classList.add('worker-provider-item');item.draggable=true;
      item.addEventListener('dragstart',event=>{event.dataTransfer.setData('application/x-room-provider',agent.id);event.dataTransfer.effectAllowed='copy';});list.append(item);
    }
    const manage=U.button({text:'설치 · 연결 관리',icon:'settings',variant:'ghost',onClick:()=>showSettings()});
    manage.classList.add('worker-provider-manage');panel.append(list,manage);
  }
  function snapshot() {return Array.from({length:count},(_,index)=>({...config(index)}));}
  function validate() {
    for(const setting of snapshot()) {
      const agent=getState().agents.find(item=>item.id===setting.provider);
      if(!agent?.installed||!agent?.enabled||!agent?.orchestration) throw new Error(`${agent?.name||setting.provider} 워커의 자동 실행 연결이 준비되지 않았습니다. 워커 설정에서 연결 가능한 도구를 선택하세요.`);
    }
  }
  persist();render();
  return {render,snapshot,validate};
};
