function presentationPage(items,cursor){
  if(!Array.isArray(items)||items.length>200)throw new Error('PPTX 텍스트 구간 목록을 확인하지 못했습니다.');
  let index=cursor?.index??0,offset=cursor?.offset??0;
  if(cursor!==undefined&&(!cursor||Array.isArray(cursor)||typeof cursor!=='object'||Object.keys(cursor).some(key=>!['index','offset'].includes(key))||!Number.isSafeInteger(cursor.index)||!Number.isSafeInteger(cursor.offset)))throw new Error('PPTX 텍스트 커서를 확인해주세요.');
  if(index<0||offset<0||index>=Math.max(1,items.length)||offset>200000||!items.length&&offset!==0)throw new Error('PPTX 텍스트 커서가 범위를 벗어났습니다.');
  const result=[];let remaining=12000;
  while(index<items.length&&result.length<50&&remaining>0){
    const item=items[index];if(typeof item?.text!=='string'||offset>item.text.length)throw new Error('PPTX 텍스트 커서와 원본 구간이 다릅니다.');
    if(offset>0&&offset<item.text.length&&/[\uD800-\uDBFF]/.test(item.text[offset-1])&&/[\uDC00-\uDFFF]/.test(item.text[offset]))throw new Error('PPTX 텍스트 커서가 문자 중간을 가리킵니다. 반환된 nextCursor를 사용해주세요.');
    let end=Math.min(item.text.length,offset+remaining);
    if(end<item.text.length&&end>offset&&/[\uD800-\uDBFF]/.test(item.text[end-1])&&/[\uDC00-\uDFFF]/.test(item.text[end]))end--;
    if(end===offset&&item.text.length>offset)break;
    const text=item.text.slice(offset,end);result.push({...item,index:item.index??index,text,startOffset:offset,endOffset:end,totalCharacters:item.text.length,complete:offset===0&&end===item.text.length});remaining-=text.length;
    if(end<item.text.length){offset=end;break;}
    index++;offset=0;
  }
  return {items:result,nextCursor:index<items.length?{index,offset}:null,totalItems:items.length};
}
module.exports={presentationPage};
