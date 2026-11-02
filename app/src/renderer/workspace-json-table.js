(function(root){
  function readValue(text){
    if(typeof text!=='string'||text.length>200000)throw new Error('JSON 내용은 최대 200,000자입니다.');
    const source=text.replace(/^\uFEFF/,'');
    JSON.parse(source);
    let offset=0,count=0;
    const space=()=>{while(/\s/.test(source[offset]||'')&&offset<source.length)offset++;};
    function value(depth){
      if(depth>24||++count>50000)throw new Error('JSON 중첩은 최대 24단계·50,000개 값까지 지원합니다.');
      space();const start=offset,opening=source[offset];let kind='scalar',children;
      if(opening==='['||opening==='{'){
        kind=opening==='['?'array':'object';children=[];offset++;space();const closing=opening==='['?']':'}',seen=new Set();
        if(source[offset]!==closing)for(;;){
          let key;
          if(kind==='object'){
            const token=string();key=JSON.parse(token);
            if(seen.has(key))throw new Error('중첩 값을 포함해 중복 JSON 키는 편집할 수 없습니다.');
            seen.add(key);space();offset++;
          }
          const child=value(depth+1);children.push(kind==='object'?{key,value:child}:child);space();
          if(source[offset]!==',')break;
          offset++;space();
        }
        offset++;
      }else if(opening==='"')string();
      else{const match=/^(?:true|false|null|-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?)/.exec(source.slice(offset));offset+=match[0].length;}
      return {kind,children,raw:source.slice(start,offset)};
    }
    function string(){
      const start=offset++;
      while(offset<source.length){const char=source[offset++];if(char==='\\')offset++;else if(char==='"')break;}
      return source.slice(start,offset);
    }
    return value(0);
  }
  function parseTable(text){
    const table=readValue(text),items=table.children;
    if(table.kind!=='array'||!items.length||items.length>200)throw new Error('JSON 표는 비어 있지 않은 행 배열이며 최대 200행입니다.');
    const objectRows=items[0].kind==='object';
    if(items.some(row=>row.kind!==(objectRows?'object':'array')))throw new Error('JSON 표의 행 종류를 통일해주세요.');
    const keys=objectRows?[...new Set(items.flatMap(row=>row.children.map(entry=>entry.key)))]:null,width=keys?.length??items[0].children.length;
    if(width<(objectRows?0:1)||width>50||items.length*width>5000||keys?.some(key=>!key||key.length>200)||!objectRows&&items.some(row=>row.children.length!==width))throw new Error('JSON 표는 같은 열 수의 행 배열 또는 객체 배열이며 최대 50열·5,000셀입니다. 키는 1~200자입니다.');
    const rows=items.map(row=>{if(!objectRows)return row.children.map(cell=>cell.raw);const cells=new Map(row.children.map(entry=>[entry.key,entry.value.raw]));return keys.map(key=>cells.get(key)??'');});
    return {rows,keys};
  }
  const api={readValue,parseTable};
  if(typeof module==='object'&&module.exports)module.exports=api;
  else root.WorkspaceJsonTable=api;
})(globalThis);
