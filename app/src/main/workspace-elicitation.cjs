const object=value=>!!value&&typeof value==='object'&&!Array.isArray(value);
const text=(value,limit)=>typeof value==='string'&&value.length<=limit;
const allowed=(value,keys)=>object(value)&&Object.keys(value).every(key=>keys.includes(key));
const fail=()=>{throw new Error('지원하지 않거나 잘못된 외부 도구 입력 형식입니다.');};

function options(schema,multiple){
  const source=multiple?schema.items:schema,variants=multiple?source?.anyOf:source?.oneOf;
  if(variants!==undefined&&(source.enum!==undefined||!multiple&&schema.enumNames!=null))fail();
  if(variants!==undefined){if(!Array.isArray(variants)||!variants.every(item=>allowed(item,['const','title'])&&text(item.const,10000)&&text(item.title,1000)))fail();return variants.map(item=>({value:item.const,label:item.title}));}
  if(source?.enum!==undefined){if(!Array.isArray(source.enum)||!source.enum.every(value=>text(value,10000)))fail();if(schema.enumNames!=null&&(!Array.isArray(schema.enumNames)||schema.enumNames.length!==source.enum.length||!schema.enumNames.every(value=>text(value,1000))))fail();return source.enum.map((value,index)=>({value,label:schema.enumNames?.[index]??value}));}
  return null;
}

function normalizeElicitation(params){
  if(!text(params.serverName,500)||!params.serverName||!text(params.message,16000))fail();
  if(params.mode==='url'){
    if(!text(params.url,16000))fail();let url;try{url=new URL(params.url);}catch{fail();}if(url.protocol!=='https:'||url.username||url.password||!text(params.elicitationId,1000)||!params.elicitationId)fail();
    return {mode:'url',serverName:params.serverName,message:params.message,origin:url.origin,url:url.href};
  }
  if(params.mode!=='form')fail();
  const schema=params.requestedSchema;
  if(!allowed(schema,['$schema','type','properties','required'])||schema.type!=='object'||!object(schema.properties)||Object.keys(schema.properties).length>40)fail();
  const required=schema.required??[];if(!Array.isArray(required)||!required.every(key=>typeof key==='string'&&Object.hasOwn(schema.properties,key))||new Set(required).size!==required.length)fail();
  const fields=Object.entries(schema.properties).map(([key,source])=>{
    if(!text(key,200)||!key||!object(source)||!['string','number','integer','boolean','array'].includes(source.type)||source.title!=null&&!text(source.title,1000)||source.description!=null&&!text(source.description,4000))fail();
    const common=['type','title','description','default'],extra=source.type==='string'?['minLength','maxLength','format','enum','enumNames','oneOf']:source.type==='array'?['items','minItems','maxItems']:['number','integer'].includes(source.type)?['minimum','maximum']:[];
    if(!allowed(source,[...common,...extra]))fail();
    const field={key,type:source.type,label:source.title||key,description:source.description||'',required:required.includes(key)};
    if(source.type==='string'||source.type==='array'){
      field.choices=options(source,source.type==='array');
      if(source.type==='array'&&(!allowed(source.items,['type','enum','anyOf'])||source.items.enum!==undefined&&source.items.type!=='string'||!field.choices))fail();
      if(field.choices&&(!field.choices.length||field.choices.length>100||new Set(field.choices.map(item=>item.value)).size!==field.choices.length))fail();
      const min=source.type==='array'?'minItems':'minLength',max=source.type==='array'?'maxItems':'maxLength';
      for(const name of [min,max])if(source[name]!=null){if(!Number.isSafeInteger(source[name])||source[name]<0)fail();field[name]=source[name];}
      if((field[min]??0)>(field[max]??Infinity)||source.type==='array'&&(field[min]??0)>field.choices.length)fail();
      if(source.format!=null){if(!['email','uri','date','date-time'].includes(source.format))fail();field.format=source.format;}
    }
    if(source.type==='number'||source.type==='integer')for(const name of ['minimum','maximum'])if(source[name]!=null){if(typeof source[name]!=='number'||!Number.isFinite(source[name]))fail();field[name]=source[name];}
    if((field.minimum??-Infinity)>(field.maximum??Infinity))fail();return field;
  });
  return {mode:'form',serverName:params.serverName,message:params.message,fields};
}

function validFormat(format,value){
  if(format==='email')return /^[^\s@]+@[^\s@]+$/.test(value);
  if(format==='uri'){try{return !!new URL(value).protocol;}catch{return false;}}
  if(format==='date')return /^\d{4}-\d{2}-\d{2}$/.test(value)&&Number.isFinite(Date.parse(value))&&new Date(value).toISOString().slice(0,10)===value;
  if(format==='date-time')return /^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/i.test(value)&&validFormat('date',value.slice(0,10))&&Number.isFinite(Date.parse(value));
  return true;
}

function elicitationContent(form,content){
  if(!object(content)||Object.keys(content).some(key=>!form.fields.some(field=>field.key===key)))throw new Error('요청된 입력 항목만 전송해주세요.');
  const entries=[];
  for(const field of form.fields){
    if(!Object.hasOwn(content,field.key)){if(field.required)throw new Error(field.label+' 항목을 입력해주세요.');continue;}
    const value=content[field.key];let valid=true;
    if(field.type==='string')valid=typeof value==='string'&&value.length<=10000&&[...value].length>=(field.minLength??0)&&[...value].length<=(field.maxLength??10000)&&(!field.choices||field.choices.some(choice=>choice.value===value))&&validFormat(field.format,value);
    else if(field.type==='boolean')valid=typeof value==='boolean';
    else if(field.type==='array')valid=Array.isArray(value)&&value.length>=(field.minItems??0)&&value.length<=(field.maxItems??100)&&new Set(value).size===value.length&&value.every(item=>field.choices.some(choice=>choice.value===item));
    else valid=typeof value==='number'&&Number.isFinite(value)&&(field.type!=='integer'||Number.isSafeInteger(value))&&value>=(field.minimum??-Infinity)&&value<=(field.maximum??Infinity);
    if(!valid)throw new Error(field.label+' 항목의 형식과 선택 범위를 확인해주세요.');entries.push([field.key,structuredClone(value)]);
  }
  return Object.fromEntries(entries);
}

module.exports={normalizeElicitation,elicitationContent};
