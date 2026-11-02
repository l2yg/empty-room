(() => {
  function parse(source){
    if(typeof source!=='string'||source.length>131072)throw new Error('JSON 입력은 131,072자 이내여야 합니다.');
    let value;try{value=JSON.parse(source);}catch{throw new Error('JSON 문법을 확인해주세요.');}
    const stack=[];let index=0;
    while(index<source.length){
      const character=source[index];
      if(character==='"'){
        const start=index++;while(index<source.length){if(source[index]==='\\')index+=2;else if(source[index++]==='"')break;}
        const current=stack.at(-1);
        if(current?.object&&current.keyExpected){
          const key=JSON.parse(source.slice(start,index));
          if(current.keys.has(key))throw new Error('같은 객체의 키 이름은 중복될 수 없습니다.');
          current.keys.add(key);current.keyExpected=false;
        }
        continue;
      }
      if(character==='{')stack.push({object:true,keyExpected:true,keys:new Set()});
      else if(character==='[')stack.push({object:false});
      else if(character==='}'||character===']')stack.pop();
      else if(character===','&&stack.at(-1)?.object)stack.at(-1).keyExpected=true;
      index++;
    }
    return value;
  }
  const api={parse};if(typeof module!=='undefined'&&module.exports)module.exports=api;else window.WorkspaceElicitationJSON=api;
})();
