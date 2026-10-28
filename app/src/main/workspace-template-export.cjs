async function exportTemplate({backend,showSaveDialog,writeFile},id) {
  if(typeof id!=='string'||!id||id.length>100)throw new Error('내보낼 템플릿을 선택해주세요.');
  const bundle=await backend.request('workspace.template.export',{id});
  const result=await showSaveDialog({title:'템플릿 내보내기',defaultPath:'empty-room-agent-template.json',filters:[{name:'에이전트 템플릿 JSON',extensions:['json']}]});
  if(result.canceled||!result.filePath)return {saved:false};
  await writeFile(result.filePath,JSON.stringify(bundle,null,2)+'\n','utf8');
  return {saved:true};
}

module.exports={exportTemplate};
