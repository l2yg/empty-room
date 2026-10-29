(() => {
  const disclosure=document.querySelector('#workspace-tools-disclosure'),list=disclosure.querySelector('.workspace-tools'),search=document.querySelector('#workspace-tools-search'),summary=document.querySelector('#workspace-tools-summary'),empty=document.querySelector('#workspace-tools-empty');
  const normalized=value=>value.normalize('NFKC').toLocaleLowerCase().trim();
  function filter(){
    const terms=normalized(search.value).split(/\s+/).filter(Boolean),buttons=[...list.children].filter(item=>item.tagName==='BUTTON');let count=0;
    for(const button of buttons){const matches=terms.every(term=>normalized(button.textContent).includes(term));button.hidden=!matches;if(matches)count++;}
    summary.textContent='작업 도구 · '+buttons.length;empty.hidden=count>0;
  }
  try{disclosure.open=localStorage.getItem('empty-room-tools-expanded')==='true';}catch{}
  disclosure.addEventListener('toggle',()=>{try{localStorage.setItem('empty-room-tools-expanded',String(disclosure.open));}catch{}if(!disclosure.open){search.value='';filter();}});
  search.addEventListener('input',filter);search.addEventListener('keydown',event=>{if(event.key==='Escape'&&search.value){event.preventDefault();event.stopPropagation();search.value='';filter();}});
  const observer=new MutationObserver(filter);observer.observe(list,{childList:true});filter();
  window.addEventListener('pagehide',()=>observer.disconnect(),{once:true});
})();
