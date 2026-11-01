const path=require('node:path');
const fs=require('node:fs');

function sameFile(first,second){
  const fold=value=>process.platform==='win32'?value.toLowerCase():value;
  if(fold(path.resolve(first))===fold(path.resolve(second)))return true;
  if(!fs.existsSync(first)||!fs.existsSync(second))return false;
  const source=fs.statSync(first),target=fs.statSync(second);
  return source.ino!==0&&source.dev===target.dev&&source.ino===target.ino||fold(fs.realpathSync(first))===fold(fs.realpathSync(second));
}

async function exportDocument({backend,showSaveDialog,writeFile},params){
  if(typeof params?.id!=='string'||!params.id||!Number.isSafeInteger(params.expectedRevision)||params.expectedRevision<1)throw new Error('내보낼 저장 문서와 버전을 선택해주세요.');
  const item=await backend.request('workspace.document.get',{id:params.id});
  if(item.revision!==params.expectedRevision)throw new Error('문서가 변경됐습니다. 최신 저장본을 확인한 뒤 다시 내보내세요.');
  let name=item.title.replace(/[<>:"/\\|?*\x00-\x1f]/g,'_').slice(0,120).replace(/[. ]+$/,'')||'document';
  if(/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(name))name='document-'+name;
  const result=await showSaveDialog({title:'문서 저장본 내보내기',defaultPath:name+'.md',filters:[{name:'Markdown 문서',extensions:['md']}]});
  if(result.canceled||!result.filePath)return {saved:false};
  await writeFile(result.filePath,item.body,'utf8');return {saved:true,revision:item.revision};
}

async function downloadAttachment({attachments,showSaveDialog,copyFile},id){
  if(typeof id!=='string'||!id)throw new Error('저장할 파일을 선택해주세요.');
  const source=attachments.get(id);
  const result=await showSaveDialog({title:'파일 사본 저장',defaultPath:path.basename(source.name)});
  if(result.canceled||!result.filePath)return {saved:false};
  if(sameFile(source.path,result.filePath))throw new Error('원본과 다른 저장 위치를 선택해주세요.');
  await copyFile(source.path,result.filePath);return {saved:true};
}

async function exportTable({attachments,showSaveDialog,writeFile},params){
  const json=params?.format==='json';
  if(typeof params?.id!=='string'||!params.id||typeof params.text!=='string'||params.text.length>200000||params.text.includes('\0')||params.format!==undefined&&!json||!json&&![',',';','\t'].includes(params.separator))throw new Error('표 내용과 저장 형식을 확인해주세요. 최대 200,000자까지 저장할 수 있습니다.');
  const source=attachments.metadata(params.id);
  if(!(json?/\.json$/i:/\.(csv|tsv)$/i).test(source.name))throw new Error('선택한 표 형식과 원본 첨부 파일이 일치하지 않습니다.');
  if(json){
    let rows;try{rows=JSON.parse(params.text);}catch{throw new Error('저장할 JSON 문법을 확인해주세요.');}
    if(!Array.isArray(rows)||!rows.length||rows.length>200)throw new Error('JSON 표는 비어 있지 않은 행 배열이며 최대 200행입니다.');
    const objectRows=rows[0]!==null&&typeof rows[0]==='object'&&!Array.isArray(rows[0]);
    if(objectRows&&rows.some(row=>row===null||typeof row!=='object'||Array.isArray(row)))throw new Error('객체 행과 다른 종류의 행을 함께 저장할 수 없습니다.');
    const rowKeys=objectRows?rows.map(row=>Object.keys(row)):null,keys=objectRows?[...new Set(rowKeys.flat())]:null,width=keys?.length??rows[0]?.length;
    if(!Number.isInteger(width)||width<(objectRows?0:1)||width>50||rows.length*width>5000||keys?.some(key=>!key||key.length>200)||rows.some(row=>objectRows?Object.values(row).some(cell=>cell!==null&&!['string','number','boolean'].includes(typeof cell)):!Array.isArray(row)||row.length!==width||row.some(cell=>cell!==null&&!['string','number','boolean'].includes(typeof cell))))throw new Error('JSON 표의 행·열·셀 형식을 확인해주세요. 행 배열은 같은 열 수, 객체 배열은 스칼라 셀만 지원합니다.');
    const tokens=params.text.match(/"(?:\\[\s\S]|[^"\\])*"|true|false|null|-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/g)||[];
    if(tokens.length!==(objectRows?rowKeys.reduce((sum,keys)=>sum+keys.length,0)*2:rows.length*width))throw new Error('중복 JSON 키를 저장할 수 없습니다.');
  }
  const extension=json?'json':params.separator==='\t'?'tsv':'csv',name=path.parse(path.basename(source.name)).name.replace(/[<>:"/\\|?*\x00-\x1f]/g,'_').slice(0,100)||'table';
  const result=await showSaveDialog({title:'편집한 표 사본 저장',defaultPath:name+'-편집본.'+extension,filters:[{name:'표 파일',extensions:[extension]}]});
  if(result.canceled||!result.filePath)return {saved:false};
  if(sameFile(source.path,result.filePath))throw new Error('원본과 다른 저장 위치를 선택해주세요.');
  await writeFile(result.filePath,params.text,'utf8');return {saved:true};
}

async function exportSpreadsheet({attachments,backend,showSaveDialog,writeFile},params){
  if(!params||Object.keys(params).some(key=>!['id','sheet','revision','text','mode','startRow','startColumn','edits'].includes(key))||typeof params.id!=='string'||typeof params.sheet!=='string'||params.sheet.length>200||typeof params.revision!=='string'||!/^[a-f0-9]{64}$/.test(params.revision)||typeof params.text!=='string'||params.text.length>200000||params.mode!==undefined&&!['values','preserve'].includes(params.mode)||params.startRow!==undefined&&(!Number.isSafeInteger(params.startRow)||params.startRow<1||params.startRow>1048576)||params.startColumn!==undefined&&(!Number.isSafeInteger(params.startColumn)||params.startColumn<1||params.startColumn>16384))throw new Error('XLSX 사본의 원본·시트·저장 방식·시작 셀을 확인해주세요.');
  const mode=params.mode||'values';
  if(params.edits!==undefined){
    if(mode!=='preserve'||!Array.isArray(params.edits)||params.edits.length>5000)throw new Error('누적 편집은 보존 사본에서 최대 5,000셀까지 저장합니다.');
    let length=0;const seen=new Set(),groups=new Set();
    for(const item of params.edits){
      if(!item||Object.keys(item).length!==4||Object.keys(item).some(key=>!['sheet','row','column','text'].includes(key))||typeof item.sheet!=='string'||!item.sheet||item.sheet.length>200||!Number.isSafeInteger(item.row)||item.row<1||item.row>1048576||!Number.isSafeInteger(item.column)||item.column<1||item.column>16384||typeof item.text!=='string'||item.text.length>60002)throw new Error('누적 셀 편집의 시트·좌표·내용을 확인해주세요.');
      length+=item.text.length;const key=JSON.stringify([item.sheet,item.row,item.column]);groups.add(JSON.stringify([item.sheet,Math.floor((item.row-1)/100),Math.floor((item.column-1)/30)]));
      if(length>200000||seen.has(key)||groups.size>20)throw new Error('누적 편집의 중복 셀 또는 200,000자·20개 구간 한도를 확인해주세요.');seen.add(key);
    }
  }
  const startRow=params.startRow??1,startColumn=params.startColumn??1;
  const source=attachments.metadata(params.id);if(!/\.xlsx$/i.test(source.name))throw new Error('XLSX 첨부를 선택해주세요.');
  const result=await backend.request('workspace.runtime.spreadsheet.export',{path:source.path,sheet:params.sheet,revision:params.revision,text:params.text,mode,startRow,startColumn,...(params.edits!==undefined?{edits:params.edits}:{})});
  if(typeof result.data!=='string'||result.data.length>28*1024*1024||result.revision!==params.revision||result.mode!==mode||result.startRow!==startRow||result.startColumn!==startColumn)throw new Error('생성한 XLSX 사본의 저장 방식·시작 셀을 확인하지 못했습니다.');
  const data=Buffer.from(result.data,'base64');if(data.length>20*1024*1024||!data.length||data.toString('base64')!==result.data)throw new Error('XLSX 사본의 형식·크기를 확인하지 못했습니다.');
  const name=path.parse(path.basename(source.name)).name.replace(/[<>:"/\\|?*\x00-\x1f]/g,'_').slice(0,100)||'table';
  const selected=await showSaveDialog({title:mode==='preserve'?'원본 구조 보존 사본 저장 · '+(params.edits!==undefined?'누적 '+params.edits.length+'셀 편집':'선택 구간 셀 수정')+' · 다시 계산 필요':'현재 구간의 셀 값만 XLSX 사본 저장 · A1부터 배치 · 다른 구간/서식 제외',defaultPath:name+(mode==='preserve'?'-보존사본.xlsx':'-구간셀값사본.xlsx'),filters:[{name:'Excel 사본',extensions:['xlsx']}]});
  if(selected.canceled||!selected.filePath)return {saved:false};
  if(sameFile(source.path,selected.filePath))throw new Error('원본과 다른 저장 위치를 선택해주세요.');
  await writeFile(selected.filePath,data);return {saved:true};
}
async function exportSpreadsheetDraft({attachments,backend,showSaveDialog,writeFile},params){
  if(!params||Object.keys(params).some(key=>!['id','revision','expectedRevision'].includes(key))||typeof params.id!=='string'||typeof params.revision!=='string'||!/^[a-f0-9]{64}$/.test(params.revision)||!Number.isSafeInteger(params.expectedRevision)||params.expectedRevision<1)throw new Error('내보낼 초안의 원본·버전을 확인해주세요.');
  const source=attachments.metadata(params.id);if(!/\.xlsx$/i.test(source.name))throw new Error('XLSX 첨부를 선택해주세요.');
  const result=await backend.request('workspace.runtime.spreadsheet.draft.get',{attachmentId:params.id,revision:params.revision});
  const item=result.draft;if(!item||item.baseRevision!==params.revision||item.draftRevision!==params.expectedRevision)throw new Error('초안이 변경됐거나 없습니다. 목록을 새로 열어주세요.');
  const text=JSON.stringify({format:'empty-room.spreadsheet-draft.v1',originalName:path.basename(source.name),attachmentId:params.id,baseRevision:item.baseRevision,draftRevision:item.draftRevision,updatedAt:item.updatedAt,unsaved:item.unsaved,view:item.view,edits:item.edits},null,2)+'\n';
  if(Buffer.byteLength(text,'utf8')>4*1024*1024)throw new Error('초안 사본의 크기 한도를 넘었습니다.');
  const name=path.parse(path.basename(source.name)).name.replace(/[<>:"/\\|?*\x00-\x1f]/g,'_').slice(0,100)||'table';
  const selected=await showSaveDialog({title:'편집 초안 JSON 사본 저장 · XLSX에 적용하지 않음',defaultPath:name+'-초안-'+params.revision.slice(0,12)+'.json',filters:[{name:'편집 초안 JSON',extensions:['json']}]});
  if(selected.canceled||!selected.filePath)return {saved:false};
  if(sameFile(source.path,selected.filePath))throw new Error('원본과 다른 저장 위치를 선택해주세요.');
  await writeFile(selected.filePath,text,'utf8');return {saved:true};
}
async function importSpreadsheetDraft({attachments,backend,showOpenDialog},params){
  if(!params||Object.keys(params).some(key=>!['id','revision'].includes(key))||typeof params.id!=='string'||typeof params.revision!=='string'||!/^[a-f0-9]{64}$/.test(params.revision))throw new Error('초안을 가져올 원본과 버전을 확인해주세요.');
  const source=attachments.metadata(params.id);if(!/\.xlsx$/i.test(source.name))throw new Error('XLSX 첨부를 선택해주세요.');
  const selected=await showOpenDialog({title:'보관 초안 JSON 선택 · 내용 검토 후 합치기',properties:['openFile'],filters:[{name:'편집 초안 JSON',extensions:['json']}]});
  if(selected.canceled||selected.filePaths.length!==1)return {selected:false};
  const filename=selected.filePaths[0];if(path.extname(filename).toLowerCase()!=='.json')throw new Error('초안 JSON 파일을 선택해주세요.');
  const before=await fs.promises.lstat(filename),limit=4*1024*1024;
  if(!before.isFile()||before.isSymbolicLink()||before.size>limit)throw new Error('초안은 최대 4MiB의 일반 JSON 파일이어야 합니다.');
  const handle=await fs.promises.open(filename,'r');let raw;
  try{
    const opened=await handle.stat();if(opened.dev!==before.dev||opened.ino!==before.ino||opened.size!==before.size||opened.mtimeMs!==before.mtimeMs)throw new Error('선택한 초안 파일이 바뀌었습니다. 다시 선택해주세요.');
    const buffer=Buffer.alloc(limit+1);let length=0;
    while(length<buffer.length){const part=await handle.read(buffer,length,buffer.length-length,length);if(!part.bytesRead)break;length+=part.bytesRead;}
    const after=await handle.stat();if(length>limit||length!==opened.size||after.size!==opened.size||after.mtimeMs!==opened.mtimeMs)throw new Error('읽는 동안 초안 파일이 바뀌었습니다. 다시 선택해주세요.');raw=buffer.subarray(0,length);
  }finally{await handle.close();}
  const text=raw.toString('utf8');if(!Buffer.from(text,'utf8').equals(raw))throw new Error('초안 파일은 UTF-8 JSON이어야 합니다.');
  let item;try{item=JSON.parse(text.replace(/^\uFEFF/,''));}catch{throw new Error('초안 JSON 문법을 확인해주세요.');}
  if(!item||Array.isArray(item)||typeof item!=='object'||Object.keys(item).some(key=>!['format','originalName','attachmentId','baseRevision','draftRevision','updatedAt','unsaved','view','edits'].includes(key))||item.format!=='empty-room.spreadsheet-draft.v1'||item.baseRevision!==params.revision||!Array.isArray(item.edits)||item.edits.length>5000)throw new Error('지원하는 초안 형식과 같은 원본 버전의 파일을 선택해주세요. 원본 버전이 다른 초안 병합은 아직 지원하지 않습니다.');
  const result=await backend.request('workspace.runtime.spreadsheet.draft.check',{path:source.path,revision:params.revision,edits:item.edits});
  if(result.revision!==params.revision||result.count!==item.edits.length)throw new Error('초안 대상과 원본을 확인하지 못했습니다.');
  return {selected:true,baseRevision:params.revision,edits:item.edits};
}
async function exportPresentation({attachments,backend,showSaveDialog,writeFile},params){
  if(!params||Object.keys(params).some(key=>!['id','revision','edits','slideOrder','deletedSlides'].includes(key))||typeof params.id!=='string'||typeof params.revision!=='string'||!/^[a-f0-9]{64}$/.test(params.revision)||!Array.isArray(params.edits)||params.edits.length>1000||JSON.stringify(params).length>2000000)throw new Error('PPTX 원본·버전·텍스트 편집 한도를 확인해주세요.');
  const source=attachments.metadata(params.id);if(!/\.pptx$/i.test(source.name))throw new Error('PPTX 첨부를 선택해주세요.');
  const result=await backend.request('workspace.runtime.presentation.export',{path:source.path,revision:params.revision,edits:params.edits,slideOrder:params.slideOrder??[],deletedSlides:params.deletedSlides??[]});
  if(typeof result.data!=='string'||result.data.length>28*1024*1024||result.revision!==params.revision)throw new Error('생성한 PPTX 사본의 원본 버전을 확인하지 못했습니다.');
  const data=Buffer.from(result.data,'base64');if(!data.length||data.length>20*1024*1024||data.toString('base64')!==result.data)throw new Error('PPTX 사본의 형식·크기를 확인하지 못했습니다.');
  const name=path.parse(path.basename(source.name)).name.replace(/[<>:"/\\|?*\x00-\x1f]/g,'_').slice(0,100)||'presentation';
  const selected=await showSaveDialog({title:'슬라이드 편집 사본 저장 · 원본 유지',defaultPath:name+'-편집본.pptx',filters:[{name:'PowerPoint 사본',extensions:['pptx']}]});
  if(selected.canceled||!selected.filePath)return {saved:false};
  if(sameFile(source.path,selected.filePath))throw new Error('원본과 다른 저장 위치를 선택해주세요.');
  await writeFile(selected.filePath,data);return {saved:true};
}
async function exportPresentationDraft({attachments,backend,showSaveDialog,writeFile},params){
  if(!params||Object.keys(params).some(key=>!['id','revision','expectedRevision'].includes(key))||typeof params.id!=='string'||typeof params.revision!=='string'||!/^[a-f0-9]{64}$/.test(params.revision)||!Number.isSafeInteger(params.expectedRevision)||params.expectedRevision<1)throw new Error('내보낼 PPTX 초안과 버전을 확인해주세요.');
  const source=attachments.metadata(params.id);if(!/\.pptx$/i.test(source.name))throw new Error('PPTX 첨부를 선택해주세요.');
  const result=await backend.request('workspace.runtime.presentation.draft.get',{attachmentId:params.id,revision:params.revision}),draft=result.draft;
  if(!draft||draft.draftRevision!==params.expectedRevision||draft.baseRevision!==params.revision||draft.attachmentId!==params.id)throw new Error('보관 초안이 변경됐습니다. 내용을 다시 열어 확인해주세요.');
  const payload={format:'empty-room.presentation-draft.v1',originalName:path.basename(source.name),attachmentId:params.id,baseRevision:draft.baseRevision,draftRevision:draft.draftRevision,updatedAt:draft.updatedAt,unsaved:draft.unsaved,slideIndex:draft.slideIndex,slideOrder:draft.slideOrder??[],deletedSlides:draft.deletedSlides??[],edits:draft.edits};
  const text=JSON.stringify(payload,null,2)+'\n';if(Buffer.byteLength(text,'utf8')>4*1024*1024)throw new Error('PPTX 초안 JSON 사본의 크기 한도를 넘었습니다.');
  const name=path.parse(path.basename(source.name)).name.replace(/[<>:"/\\|?*\x00-\x1f]/g,'_').slice(0,100)||'presentation';
  const selected=await showSaveDialog({title:'보관된 PPTX 텍스트 초안 JSON 사본 저장',defaultPath:name+'-텍스트초안-'+params.revision.slice(0,8)+'.json',filters:[{name:'PPTX 텍스트 초안 JSON',extensions:['json']}]});
  if(selected.canceled||!selected.filePath)return {saved:false};
  const current=await backend.request('workspace.runtime.presentation.draft.get',{attachmentId:params.id,revision:params.revision});
  if(current.draft?.draftRevision!==params.expectedRevision)throw new Error('저장 위치를 선택하는 동안 초안이 변경됐습니다. 다시 확인해주세요.');
  if(sameFile(source.path,selected.filePath))throw new Error('원본 PPTX와 다른 저장 위치를 선택해주세요.');
  await writeFile(selected.filePath,text,'utf8');return {saved:true,draftRevision:draft.draftRevision};
}
async function importPresentationDraft({attachments,backend,showOpenDialog},params){
  if(!params||Object.keys(params).some(key=>!['id','revision'].includes(key))||typeof params.id!=='string'||typeof params.revision!=='string'||!/^[a-f0-9]{64}$/.test(params.revision))throw new Error('초안을 가져올 PPTX 원본 버전을 확인해주세요.');
  const source=attachments.metadata(params.id);if(!/\.pptx$/i.test(source.name))throw new Error('PPTX 첨부를 선택해주세요.');
  const selected=await showOpenDialog({title:'PPTX 텍스트 초안 JSON 선택 · 검토 후 적용',properties:['openFile'],filters:[{name:'PPTX 텍스트 초안 JSON',extensions:['json']}]});
  if(selected.canceled||selected.filePaths.length!==1)return {selected:false};
  const filename=selected.filePaths[0],limit=4*1024*1024;if(path.extname(filename).toLowerCase()!=='.json')throw new Error('초안 JSON 파일을 선택해주세요.');
  const before=await fs.promises.lstat(filename);if(!before.isFile()||before.isSymbolicLink()||before.size>limit)throw new Error('초안은 최대 4MiB의 일반 JSON 파일이어야 합니다.');
  const handle=await fs.promises.open(filename,'r');let raw;
  try{
    const opened=await handle.stat();if(opened.dev!==before.dev||opened.ino!==before.ino||opened.size!==before.size||opened.mtimeMs!==before.mtimeMs)throw new Error('선택한 초안 파일이 바뀌었습니다. 다시 선택해주세요.');
    const buffer=Buffer.alloc(limit+1);let length=0;
    while(length<buffer.length){const part=await handle.read(buffer,length,buffer.length-length,length);if(!part.bytesRead)break;length+=part.bytesRead;}
    const after=await handle.stat();if(length>limit||length!==opened.size||after.size!==opened.size||after.mtimeMs!==opened.mtimeMs)throw new Error('읽는 동안 초안 파일이 바뀌었습니다. 다시 선택해주세요.');raw=buffer.subarray(0,length);
  }finally{await handle.close();}
  const text=raw.toString('utf8');if(!Buffer.from(text,'utf8').equals(raw))throw new Error('초안 파일은 UTF-8 JSON이어야 합니다.');
  let item;try{item=JSON.parse(text.replace(/^\uFEFF/,''));}catch{throw new Error('초안 JSON 문법을 확인해주세요.');}
  if(!item||Array.isArray(item)||typeof item!=='object'||Object.keys(item).some(key=>!['format','originalName','attachmentId','baseRevision','draftRevision','updatedAt','unsaved','slideIndex','slideOrder','deletedSlides','edits'].includes(key))||item.format!=='empty-room.presentation-draft.v1'||item.baseRevision!==params.revision||!Array.isArray(item.edits)||item.edits.length>1000)throw new Error('같은 원본 버전의 PPTX 텍스트 초안 JSON을 선택해주세요. 다른 원본 버전의 자동 병합은 지원하지 않습니다.');
  const result=await backend.request('workspace.runtime.presentation.review',{path:source.path,revision:params.revision,edits:item.edits,slideOrder:item.slideOrder??[],deletedSlides:item.deletedSlides??[]});
  if(result.revision!==params.revision||!Array.isArray(result.edits)||result.edits.length!==item.edits.length)throw new Error('초안 텍스트의 원본 위치를 확인하지 못했습니다.');
  return {selected:true,revision:result.revision,edits:result.edits,slideOrder:result.slideOrder,deletedSlides:result.deletedSlides};
}
module.exports={exportDocument,downloadAttachment,exportTable,exportSpreadsheet,exportSpreadsheetDraft,importSpreadsheetDraft,exportPresentation,exportPresentationDraft,importPresentationDraft};
