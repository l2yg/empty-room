const readline=require('node:readline');
const pending=new Map();let sequence=0;
const send=value=>process.stdout.write(JSON.stringify(value)+'\n');
const result=(id,value)=>send({jsonrpc:'2.0',id,result:value});
readline.createInterface({input:process.stdin}).on('line',line=>{
  let request;try{request=JSON.parse(line);}catch{return;}
  if(request.method==='initialize')return result(request.id,{protocolVersion:request.params.protocolVersion,capabilities:{tools:{}},serverInfo:{name:'empty-room-elicitation-fixture',version:'1.0.0'}});
  if(request.method==='ping')return result(request.id,{});
  if(request.method==='tools/list')return result(request.id,{tools:[{name:'collect_preferences',description:'격리 검증용 입력 폼입니다. 외부 서비스·파일·네트워크를 사용하지 않습니다.',inputSchema:{type:'object',properties:{},additionalProperties:false},annotations:{readOnlyHint:true,destructiveHint:false}}]});
  if(request.method==='tools/call'){
    const id='fixture-input-'+(++sequence);pending.set(id,request.id);
    return send({jsonrpc:'2.0',id,method:'elicitation/create',params:{mode:'form',message:'검증용 선호를 입력해주세요. 실제 서비스로 보내지 않습니다.',requestedSchema:{type:'object',required:['label','count','confirm','topics'],properties:{label:{type:'string',title:'표시 이름',minLength:1,maxLength:40},count:{type:'integer',title:'개수',minimum:1,maximum:3},confirm:{type:'boolean',title:'실행 여부'},topics:{type:'array',title:'분류',items:{type:'string',enum:['docs','code']},minItems:1,maxItems:2}}}}});
  }
  if(pending.has(request.id)){
    const call=pending.get(request.id);pending.delete(request.id);const answer=request.result;
    const valid=answer?.action==='accept'&&typeof answer.content?.label==='string'&&answer.content.count===2&&answer.content.confirm===false&&answer.content.topics?.[0]==='docs';
    return result(call,{content:[{type:'text',text:valid?'typed-response-ok':'elicitation-not-accepted'}],isError:!valid});
  }
  if(request.id!==undefined&&request.method)send({jsonrpc:'2.0',id:request.id,error:{code:-32601,message:'Unknown fixture method'}});
});
