(() => {
  window.WorkspaceVideoTrim=({id,media})=>{
    const node=(tag,text)=>{const element=document.createElement(tag);if(text!==undefined)element.textContent=text;return element;};
    const root=node('section'),heading=node('h3','영상 구간 사본'),help=node('p','Windows에서 최대 512MiB·1시간 영상을 MP4 사본으로 저장합니다. 720p 또는 1080p로 다시 인코딩하며 원본 화질·태그·정확한 프레임 경계는 유지되지 않을 수 있습니다. 지원 코덱은 Windows 환경에 따라 다릅니다.');
    root.className='table-editor';help.className='field-help';
    const controls=node('div'),status=node('p','영상 정보 확인 중…'),error=node('p');controls.className='detail-actions';status.className='field-help';status.setAttribute('role','status');error.className='form-error';error.setAttribute('role','alert');
    const start=node('input'),end=node('input'),quality=node('select');
    for(const [input,text]of [[start,'시작 (초)'],[end,'끝 (초)']]){input.type='number';input.min='0';input.step='any';const label=node('label',text);label.append(input);controls.append(label);}
    for(const [value,text]of [['hd720p','720p'],['hd1080p','1080p']]){const option=node('option',text);option.value=value;quality.append(option);}
    const qualityLabel=node('label','사본 해상도');qualityLabel.append(quality);controls.append(qualityLabel);
    const preview=node('button','선택 구간 보기'),save=node('button','MP4 사본 저장'),reset=node('button','전체 구간으로'),refresh=node('button','원본 다시 확인'),cancel=node('button','처리 중단');
    for(const button of [preview,save,reset,refresh,cancel]){button.type='button';button.className='secondary-button';controls.append(button);}
    root.append(heading,help,controls,status,error);
    let info=null,loading=true,saving=false,modified=false,disposed=false,jobId=crypto.randomUUID(),playingEnd=null,playbackVersion=0;
    const alive=()=>!disposed&&root.isConnected;
    const sync=()=>{const locked=!info||loading||saving;for(const input of [start,end,quality,preview,save,reset])input.disabled=locked;refresh.disabled=loading||saving;cancel.hidden=!(loading||saving);cancel.disabled=!(loading||saving);root.setAttribute('aria-busy',String(loading||saving));};
    const cancelRequest=()=>{if(jobId)window.room.request('workspace.video.cancel',{jobId}).catch(()=>{});};
    window.addEventListener('pagehide',cancelRequest,{once:true});
    cancel.onclick=()=>{cancel.disabled=true;cancelRequest();status.textContent='중단 요청 · 영상 도우미의 종료를 기다립니다.';};
    const stop=()=>{playbackVersion++;playingEnd=null;if(!media.paused)media.pause();};
    const selection=()=>{const first=Number(start.value),last=Number(end.value);if(!start.value||!end.value||!Number.isFinite(first)||!Number.isFinite(last)||first<0||last>info.duration||last<=first)throw new Error('영상 길이 안에서 시작보다 뒤인 끝 시각을 입력하세요.');return {start:first,end:last};};
    const update=()=>{stop();modified=!!info&&(Number(start.value)!==0||Number(end.value)!==info.duration||quality.value!=='hd720p');error.textContent='';};
    start.oninput=end.oninput=quality.onchange=update;
    reset.onclick=()=>{start.value='0';end.value=String(info.duration);update();status.textContent='전체 구간을 선택했습니다.';};
    const onTime=()=>{if(playingEnd!==null&&media.currentTime>=playingEnd)stop();};
    const onPause=()=>{playingEnd=null;playbackVersion++;};media.addEventListener('timeupdate',onTime);media.addEventListener('pause',onPause);
    preview.onclick=async()=>{let version;try{const range=selection();stop();version=playbackVersion;playingEnd=range.end;media.currentTime=range.start;await media.play();}catch(reason){if(version===undefined||version===playbackVersion){stop();error.textContent=reason.message||'선택 구간을 재생하지 못했습니다.';}}};
    save.onclick=async()=>{
      if(saving||!info)return;let range;try{range=selection();}catch(reason){error.textContent=reason.message;return;}
      stop();saving=true;jobId=crypto.randomUUID();error.textContent='';status.textContent='MP4 사본 변환·저장 중…';sync();
      try{
        const result=await window.room.request('workspace.video.download',{id,jobId,revision:info.revision,...range,quality:quality.value});if(!alive())return;
        if(result.saved){modified=false;status.textContent=result.cleanupPending?'MP4 사본은 저장했습니다. 저장 폴더에 남은 임시 파일을 확인해주세요.':'선택 구간을 MP4 사본으로 저장했습니다.';}
        else status.textContent='저장을 취소했습니다. 선택 구간은 유지합니다.';
      }catch(reason){if(alive()){error.textContent=reason.message;status.textContent='저장 완료를 확인하지 못했습니다. 선택 구간은 유지합니다.';}}
      finally{saving=false;jobId=null;if(alive())sync();}
    };
    async function inspect(){
      stop();loading=true;jobId=crypto.randomUUID();error.textContent='';status.textContent='영상 정보 확인 중…';sync();
      try{
        const value=await window.room.request('workspace.video.inspect',{id,jobId});if(!alive())return;
        info=value;start.max=end.max=String(info.duration);start.value='0';end.value=String(info.duration);quality.value='hd720p';modified=false;
        status.textContent=info.duration.toFixed(3)+'초 · '+info.width+' × '+info.height+' · 원본을 유지하고 MP4 사본을 저장합니다.';
      }catch(reason){if(alive()){info=null;error.textContent=reason.message;status.textContent='영상 정보를 확인하지 못했습니다. 원본 다시 확인으로 재시도하거나 재생·원본 사본 저장을 이용하세요.';}}
      finally{loading=false;jobId=null;if(alive())sync();}
    }
    refresh.onclick=()=>{if(loading||saving||modified&&!confirm('현재 구간 설정을 버리고 원본을 다시 확인할까요?'))return;inspect();};
    sync();queueMicrotask(()=>{if(!disposed)inspect();});
    return {element:root,dirty:()=>modified,busy:()=>loading||saving,beforeClose:async()=>{
      if(loading||saving||modified&&!confirm('저장하지 않은 영상 구간 설정을 버릴까요?'))return false;
      disposed=true;cancelRequest();window.removeEventListener('pagehide',cancelRequest);stop();media.removeEventListener('timeupdate',onTime);media.removeEventListener('pause',onPause);return true;
    }};
  };
})();
