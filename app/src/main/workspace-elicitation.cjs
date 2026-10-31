const object=value=>!!value&&typeof value==='object'&&!Array.isArray(value);
const text=(value,limit)=>typeof value==='string'&&value.length<=limit;
const allowed=(value,keys)=>object(value)&&Object.keys(value).every(key=>keys.includes(key));
const fail=()=>{throw new Error('지원하지 않거나 잘못된 외부 도구 입력 형식입니다.');};

function options(schema,multiple){
  const source=multiple?schema.items:schema,variants=multiple?source?.anyOf:source?.oneOf;
  if(variants!==undefined&&(source.enum!==undefined||!multiple&&schema.enumNames!=null))fail();
  if(variants!==undefined){if(!Array.isArray(variants)||variants.length>100||!variants.every(item=>allowed(item,['const','title'])&&text(item.const,10000)&&text(item.title,1000)))fail();return variants.map(item=>({value:item.const,label:item.title}));}
  if(source?.enum!==undefined){if(!Array.isArray(source.enum)||source.enum.length>100||!source.enum.every(value=>text(value,10000)))fail();if(schema.enumNames!=null&&(!Array.isArray(schema.enumNames)||schema.enumNames.length!==source.enum.length||!schema.enumNames.every(value=>text(value,1000))))fail();return source.enum.map((value,index)=>({value,label:schema.enumNames?.[index]??value}));}
  return null;
}

function resolveLocalDefinitions(root){
  if(!object(root)||Buffer.byteLength(JSON.stringify(root),'utf8')>256*1024)fail();
  const definitions=Object.hasOwn(root,'$defs')?root.$defs:{};
  if(!object(definitions)||Object.keys(definitions).length>100||Object.keys(definitions).some(key=>!key||key.length>200))fail();
  let remaining=1000;
  function visit(schema,depth=0,stack=new Set()){
    if(--remaining<0||depth>12||!object(schema)||depth>0&&Object.hasOwn(schema,'$defs'))fail();
    if(Object.hasOwn(schema,'$ref')){
      if(!allowed(schema,['$ref','title','description'])||typeof schema.$ref!=='string'||schema.$ref.length>1000||!schema.$ref.startsWith('#/$defs/'))fail();
      let pointer;try{pointer=decodeURIComponent(schema.$ref.slice(8));}catch{fail();}
      if(pointer.includes('/')||/~(?:[^01]|$)/.test(pointer))fail();
      const key=pointer.replace(/~1/g,'/').replace(/~0/g,'~');
      if(!Object.hasOwn(definitions,key)||stack.has(key))fail();
      const next=new Set(stack);next.add(key);const resolved=visit(definitions[key],depth+1,next);
      return {...resolved,...(schema.title!==undefined?{title:schema.title}:{}),...(schema.description!==undefined?{description:schema.description}:{})};
    }
    const result=Object.fromEntries(Object.entries(schema).filter(([key])=>key!=='$defs'));
    if(Object.hasOwn(schema,'properties')){
      if(!object(schema.properties)||Object.keys(schema.properties).length>40)fail();
      result.properties=Object.fromEntries(Object.entries(schema.properties).map(([key,value])=>[key,visit(value,depth+1,stack)]));
    }
    if(Object.hasOwn(schema,'items'))result.items=visit(schema.items,depth+1,stack);
    return result;
  }
  const resolved=visit(root);if(Buffer.byteLength(JSON.stringify(resolved),'utf8')>512*1024)fail();return resolved;
}

function normalizeElicitation(params){
  if(!text(params.serverName,500)||!params.serverName||!text(params.message,16000))fail();
  if(params.mode==='url'){
    if(!text(params.url,16000))fail();let url;try{url=new URL(params.url);}catch{fail();}if(url.protocol!=='https:'||url.username||url.password||!text(params.elicitationId,1000)||!params.elicitationId)fail();
    return {mode:'url',serverName:params.serverName,message:params.message,origin:url.origin,url:url.href};
  }
  if(!['form','openai/form'].includes(params.mode))fail();
  const schema=params.mode==='openai/form'?resolveLocalDefinitions(params.requestedSchema):params.requestedSchema;
  const fields=normalizeFields(schema,params.mode==='openai/form');
  return {mode:params.mode,serverName:params.serverName,message:params.message,title:schema.title||'',description:schema.description||'',fields};
}

function normalizeFields(schema,extended,depth=0,budget={remaining:100}){
  if(depth>5||!allowed(schema,['$schema','type','title','description','default','properties','required','additionalProperties'])||schema.type!=='object'||!object(schema.properties)||Object.keys(schema.properties).length>40||schema.title!=null&&!text(schema.title,1000)||schema.description!=null&&!text(schema.description,4000)||schema.additionalProperties!==undefined&&schema.additionalProperties!==false)fail();
  const required=schema.required??[];if(!Array.isArray(required)||!required.every(key=>typeof key==='string'&&Object.hasOwn(schema.properties,key))||new Set(required).size!==required.length)fail();
  return Object.entries(schema.properties).map(([key,original])=>{
    if(!object(original))fail();let source=original,nullable=false;
    if(extended&&(Object.hasOwn(source,'enum')||Object.hasOwn(source,'const'))){
      if(Object.hasOwn(source,'enum')&&Object.hasOwn(source,'const')||source.oneOf!==undefined||--budget.remaining<0)fail();
      const values=Object.hasOwn(source,'const')?[source.const]:source.enum;
      if(!Array.isArray(values)||!values.length||values.length>100||values.some(value=>value!==null&&!['string','number','boolean'].includes(typeof value)||typeof value==='string'&&value.length>10000||typeof value==='number'&&!Number.isFinite(value))||new Set(values.map(value=>JSON.stringify(value))).size!==values.length)fail();
      if(source.enumNames!==undefined&&(!Array.isArray(source.enumNames)||source.enumNames.length!==values.length||source.enumNames.some(label=>!text(label,1000))))fail();
      const {enum:ignoredEnum,const:ignoredConst,enumNames,...baseSource}=source;
      const base=normalizeFields({type:'object',properties:{[key]:baseSource},required:required.includes(key)?[key]:[]},true,depth+1,budget)[0],validationBudget={remaining:1000};
      const choices=[];
      for(const [index,value]of values.entries()){
        try{readFields([base],{[key]:value},validationBudget);}catch(error){if(validationBudget.remaining<0)fail();continue;}
        choices.push({value,label:source.enumNames?.[index]??(value===null?'값 없음 (null)':String(value))});
      }
      if(!choices.length)fail();return {key,type:'enum',base,choices,label:base.label,description:base.description,required:base.required};
    }
    if(extended&&Array.isArray(source.type)){
      const types=source.type;
      if(!types.length||types.length>7||new Set(types).size!==types.length||types.some(type=>!['string','number','integer','boolean','array','object','null'].includes(type)))fail();
      if(types.length===1)source={...source,type:types[0]};
      else if(types.length!==2||!types.includes('null')){
        const common=['type','title','description','default'],keywords={string:['minLength','maxLength','format'],number:['minimum','maximum','exclusiveMinimum','exclusiveMaximum','multipleOf'],integer:['minimum','maximum','exclusiveMinimum','exclusiveMaximum','multipleOf'],boolean:[],null:[],object:['properties','required','additionalProperties'],array:['items','minItems','maxItems','uniqueItems']};
        if(--budget.remaining<0||!allowed(source,[...common,...types.flatMap(type=>keywords[type])]))fail();
        const variants=types.map(type=>normalizeFields({type:'object',properties:{[key]:Object.fromEntries(Object.entries({...source,type}).filter(([name])=>[...common,...keywords[type]].includes(name)))},required:required.includes(key)?[key]:[]},true,depth+1,budget)[0]);
        return {key,type:'union',label:variants[0].label,description:variants[0].description,required:required.includes(key),variants};
      }else{nullable=true;source={...source,type:types.find(type=>type!=='null')};}
      // enum/oneOf also constrain null; do not silently broaden those schemas.
      if(source.enum!==undefined||source.oneOf!==undefined)fail();
    }
    if(--budget.remaining<0||!text(key,200)||!key||!['string','number','integer','boolean','array',...(extended?['object','null']:[])].includes(source.type)||source.title!=null&&!text(source.title,1000)||source.description!=null&&!text(source.description,4000))fail();
    const common=['type','title','description','default'],extra=source.type==='object'?['properties','required','additionalProperties']:source.type==='string'?['minLength','maxLength','format','enum','enumNames','oneOf']:source.type==='array'?['items','minItems','maxItems',...(extended?['uniqueItems']:[])]:['number','integer'].includes(source.type)?['minimum','maximum',...(extended?['exclusiveMinimum','exclusiveMaximum','multipleOf']:[])]:[];
    if(!allowed(source,[...common,...extra]))fail();
    const field={key,type:source.type,label:source.title||key,description:source.description||'',required:required.includes(key),...(nullable?{nullable:true}:{})};
    if(source.type==='object'){field.fields=normalizeFields(source,true,depth+1,budget);return field;}
    if(source.type==='array'&&extended&&object(source.items)&&source.items.enum===undefined&&source.items.anyOf===undefined){
      for(const name of ['minItems','maxItems'])if(source[name]!==undefined&&(!Number.isSafeInteger(source[name])||source[name]<0||source[name]>20))fail();
      if((source.minItems??0)>(source.maxItems??20)||source.uniqueItems!==undefined&&typeof source.uniqueItems!=='boolean')fail();
      field.minItems=source.minItems??0;field.maxItems=source.maxItems??20;field.uniqueItems=source.uniqueItems===true;
      field.item=normalizeFields({type:'object',properties:{item:source.items},required:['item']},true,depth+1,budget)[0];return field;
    }
    if(source.uniqueItems!==undefined&&source.uniqueItems!==true)fail();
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
    if(extended&&['number','integer'].includes(source.type)){
      for(const name of ['exclusiveMinimum','exclusiveMaximum','multipleOf'])if(source[name]!==undefined){if(typeof source[name]!=='number'||!Number.isFinite(source[name])||name==='multipleOf'&&source[name]<=0)fail();field[name]=source[name];}
      const lower=Math.max(field.minimum??-Infinity,field.exclusiveMinimum??-Infinity),upper=Math.min(field.maximum??Infinity,field.exclusiveMaximum??Infinity);
      if(lower>upper||lower===upper&&(field.exclusiveMinimum===lower||field.exclusiveMaximum===upper))fail();
    }
    if((field.minimum??-Infinity)>(field.maximum??Infinity))fail();return field;
  });
}

function validFormat(format,value){
  if(format==='email')return /^[^\s@]+@[^\s@]+$/.test(value);
  if(format==='uri'){try{return !!new URL(value).protocol;}catch{return false;}}
  if(format==='date')return /^\d{4}-\d{2}-\d{2}$/.test(value)&&Number.isFinite(Date.parse(value))&&new Date(value).toISOString().slice(0,10)===value;
  if(format==='date-time')return /^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/i.test(value)&&validFormat('date',value.slice(0,10))&&Number.isFinite(Date.parse(value));
  return true;
}

function multipleOf(value,divisor){
  // Compare finite JSON numbers as decimal rationals, avoiding 0.3 / 0.1 rounding.
  const decimal=number=>{const [coefficient,exponent='0']=String(number).toLowerCase().split('e'),[whole,fraction='']=coefficient.split('.');return {integer:BigInt(whole+fraction),scale:fraction.length-Number(exponent)};};
  const left=decimal(value),right=decimal(divisor),scale=Math.max(left.scale,right.scale);
  return left.integer*10n**BigInt(scale-left.scale)%(right.integer*10n**BigInt(scale-right.scale))===0n;
}

function elicitationContent(form,content){
  if(Buffer.byteLength(JSON.stringify(content)??'','utf8')>128*1024)throw new Error('입력 폼의 전송 크기는 128KiB 이내여야 합니다.');
  return readFields(form.fields,content,{remaining:1000});
}

function readFields(fields,content,budget){
  if(!object(content)||Object.keys(content).some(key=>!fields.some(field=>field.key===key)))throw new Error('요청된 입력 항목만 전송해주세요.');
  const entries=[];
  for(const field of fields){
    if(!Object.hasOwn(content,field.key)){if(field.required)throw new Error(field.label+' 항목을 입력해주세요.');continue;}
    if(--budget.remaining<0)throw new Error('입력 항목의 전체 개수 한도를 넘었습니다.');
    const value=content[field.key];let valid=true;
    if(field.type==='enum'){
      if(!field.choices.some(choice=>choice.value===value))throw new Error(field.label+' 항목의 선택값을 확인해주세요.');
      const result=readFields([field.base],{[field.key]:value},budget);entries.push([field.key,result[field.key]]);continue;
    }
    if(field.type==='union'){
      let accepted=false;
      for(const variant of field.variants){
        const matches=variant.type==='null'?value===null:variant.type==='array'?Array.isArray(value):variant.type==='object'?object(value):['number','integer'].includes(variant.type)?typeof value==='number':typeof value===variant.type;
        if(!matches)continue;
        try{const result=readFields([variant],{[field.key]:value},budget);entries.push([field.key,result[field.key]]);accepted=true;break;}catch(error){if(budget.remaining<0)throw error;}
      }
      if(!accepted)throw new Error(field.label+' 항목의 허용 타입과 입력 범위를 확인해주세요.');continue;
    }
    if(value===null){if(!field.nullable&&field.type!=='null')throw new Error(field.label+' 항목은 null을 허용하지 않습니다.');entries.push([field.key,null]);continue;}
    if(field.type==='object'){entries.push([field.key,readFields(field.fields,value,budget)]);continue;}
    if(field.type==='array'&&field.item){
      if(!Array.isArray(value)||value.length<field.minItems||value.length>field.maxItems)throw new Error(field.label+' 항목의 개수 범위를 확인해주세요.');
      const values=value.map(item=>readFields([field.item],{item},budget).item);
      const stable=item=>Array.isArray(item)?item.map(stable):object(item)?Object.fromEntries(Object.keys(item).sort().map(key=>[key,stable(item[key])])):item;
      if(field.uniqueItems&&new Set(values.map(item=>JSON.stringify(stable(item)))).size!==values.length)throw new Error(field.label+' 항목의 중복 값을 제거해주세요.');
      entries.push([field.key,values]);continue;
    }
    if(field.type==='string')valid=typeof value==='string'&&value.length<=10000&&[...value].length>=(field.minLength??0)&&[...value].length<=(field.maxLength??10000)&&(!field.choices||field.choices.some(choice=>choice.value===value))&&validFormat(field.format,value);
    else if(field.type==='boolean')valid=typeof value==='boolean';
    else if(field.type==='null')valid=false;
    else if(field.type==='array')valid=Array.isArray(value)&&value.length>=(field.minItems??0)&&value.length<=(field.maxItems??100)&&new Set(value).size===value.length&&value.every(item=>field.choices.some(choice=>choice.value===item));
    else valid=typeof value==='number'&&Number.isFinite(value)&&(field.type!=='integer'||Number.isSafeInteger(value))&&value>=(field.minimum??-Infinity)&&value<=(field.maximum??Infinity)&&(field.exclusiveMinimum===undefined||value>field.exclusiveMinimum)&&(field.exclusiveMaximum===undefined||value<field.exclusiveMaximum)&&(field.multipleOf===undefined||multipleOf(value,field.multipleOf));
    if(!valid)throw new Error(field.label+' 항목의 형식과 선택 범위를 확인해주세요.');entries.push([field.key,structuredClone(value)]);
  }
  return Object.fromEntries(entries);
}

module.exports={normalizeElicitation,elicitationContent};
