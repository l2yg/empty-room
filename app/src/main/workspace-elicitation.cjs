const object=value=>!!value&&typeof value==='object'&&!Array.isArray(value);
const text=(value,limit)=>typeof value==='string'&&value.length<=limit;
const allowed=(value,keys)=>object(value)&&Object.keys(value).every(key=>keys.includes(key));
const keyName=value=>text(value,200)&&!!value&&!/[\u0000-\u001f\uD800-\uDFFF\uFFFE\uFFFF]/u.test(value);
const fail=()=>{throw new Error('지원하지 않거나 잘못된 외부 도구 입력 형식입니다.');};
const selectionItems=source=>allowed(source,['type','enum'])&&source.type==='string'&&Array.isArray(source.enum)&&source.enum.every(value=>text(value,10000))||allowed(source,['type','anyOf'])&&[undefined,'string'].includes(source.type)&&Array.isArray(source.anyOf)&&source.anyOf.every(item=>allowed(item,['const','title'])&&text(item.const,10000)&&text(item.title,1000));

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
    if(Object.hasOwn(schema,'items'))result.items=schema.items===false?false:visit(schema.items,depth+1,stack);
    if(Object.hasOwn(schema,'prefixItems')){if(!Array.isArray(schema.prefixItems)||!schema.prefixItems.length||schema.prefixItems.length>20)fail();result.prefixItems=schema.prefixItems.map(item=>visit(item,depth+1,stack));}
    if(object(schema.additionalProperties))result.additionalProperties=visit(schema.additionalProperties,depth+1,stack);
    for(const name of ['anyOf','oneOf'])if(Object.hasOwn(schema,name)){if(!Array.isArray(schema[name])||!schema[name].length||schema[name].length>100)fail();result[name]=schema[name].map(item=>visit(item,depth+1,stack));}
    return result;
  }
  const resolved=visit(root);if(Buffer.byteLength(JSON.stringify(resolved),'utf8')>512*1024)fail();return resolved;
}

function objectLimits(schema,capacity,required){
  for(const name of ['minProperties','maxProperties'])if(schema[name]!==undefined&&(!Number.isSafeInteger(schema[name])||schema[name]<0))fail();
  const minProperties=schema.minProperties??0,maxProperties=Math.min(schema.maxProperties??Infinity,capacity);
  if(minProperties>maxProperties||required>maxProperties)fail();return {minProperties,maxProperties};
}

function normalizeElicitation(params){
  if(!text(params.serverName,500)||!params.serverName||!text(params.message,16000))fail();
  if(params.mode==='url'){
    if(!text(params.url,16000))fail();let url;try{url=new URL(params.url);}catch{fail();}if(url.protocol!=='https:'||url.username||url.password||!text(params.elicitationId,1000)||!params.elicitationId)fail();
    return {mode:'url',serverName:params.serverName,message:params.message,origin:url.origin,url:url.href};
  }
  if(!['form','openai/form'].includes(params.mode))fail();
  const schema=params.mode==='openai/form'?resolveLocalDefinitions(params.requestedSchema):params.requestedSchema;
  const composed=params.mode==='openai/form'&&(Object.hasOwn(schema,'anyOf')||Object.hasOwn(schema,'oneOf'));
  if(params.mode==='openai/form'&&(composed||object(schema.additionalProperties)||Object.hasOwn(schema,'dependentRequired'))){
    let {$schema,...root}=schema;
    if(composed){
      if(schema.type!==undefined&&schema.type!=='object')fail();const variants=schema.anyOf??schema.oneOf;
      if(!Array.isArray(variants)||variants.some(variant=>!object(variant)||variant.type!=='object'))fail();
      const {type,...composition}=root;root=composition;
    }else if(schema.type!=='object')fail();
    const fields=normalizeFields({type:'object',properties:{value:{...root,title:root.title||'입력 항목'}},required:['value']},true,-1,{remaining:101});
    return {mode:params.mode,serverName:params.serverName,message:params.message,title:schema.title||'',description:schema.description||'',fields,rootObject:true};
  }
  const extended=params.mode==='openai/form',limited=extended&&(Object.hasOwn(schema,'minProperties')||Object.hasOwn(schema,'maxProperties'));
  const {minProperties,maxProperties,...shape}=schema||{};
  const fields=normalizeFields(limited?shape:schema,extended),limits=limited?objectLimits(schema,fields.length,fields.filter(field=>field.required).length):{};
  return {mode:params.mode,serverName:params.serverName,message:params.message,title:schema.title||'',description:schema.description||'',fields,...limits};
}

function normalizeFields(schema,extended,depth=0,budget={remaining:100}){
  if(depth>5||!allowed(schema,['$schema','type','title','description','default','properties','required','additionalProperties'])||schema.type!=='object'||!object(schema.properties)||Object.keys(schema.properties).length>40||schema.title!=null&&!text(schema.title,1000)||schema.description!=null&&!text(schema.description,4000)||schema.additionalProperties!==undefined&&schema.additionalProperties!==false)fail();
  const required=schema.required??[];if(!Array.isArray(required)||!required.every(key=>typeof key==='string'&&Object.hasOwn(schema.properties,key))||new Set(required).size!==required.length)fail();
  return Object.entries(schema.properties).map(([key,original])=>{
    if(!object(original))fail();let source=original,nullable=false;
    const legacyChoices=source.type==='string'&&Array.isArray(source.oneOf)&&source.oneOf.every(item=>allowed(item,['const','title'])&&text(item.const,10000)&&text(item.title,1000));
    if(extended&&(Object.hasOwn(source,'anyOf')||Object.hasOwn(source,'oneOf')&&!legacyChoices)){
      const operation=Object.hasOwn(source,'anyOf')?'anyOf':'oneOf',variants=source[operation];
      if(--budget.remaining<0||!keyName(key)||!allowed(source,[operation,'title','description','default'])||!Array.isArray(variants)||!variants.length||variants.length>10||source.title!==undefined&&!text(source.title,1000)||source.description!==undefined&&!text(source.description,4000))fail();
      return {key,type:'choice',operation,label:source.title||key,description:source.description||'',required:required.includes(key),variants:variants.map(variant=>normalizeFields({type:'object',properties:{[key]:variant},required:[key]},true,depth+1,budget)[0])};
    }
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
        const common=['type','title','description','default'],keywords={string:['minLength','maxLength','format'],number:['minimum','maximum','exclusiveMinimum','exclusiveMaximum','multipleOf'],integer:['minimum','maximum','exclusiveMinimum','exclusiveMaximum','multipleOf'],boolean:[],null:[],object:['properties','required','additionalProperties','minProperties','maxProperties','dependentRequired'],array:['items','prefixItems','minItems','maxItems','uniqueItems']};
        if(--budget.remaining<0||!allowed(source,[...common,...types.flatMap(type=>keywords[type])]))fail();
        const variants=types.map(type=>normalizeFields({type:'object',properties:{[key]:Object.fromEntries(Object.entries({...source,type}).filter(([name])=>[...common,...keywords[type]].includes(name)))},required:required.includes(key)?[key]:[]},true,depth+1,budget)[0]);
        return {key,type:'union',label:variants[0].label,description:variants[0].description,required:required.includes(key),variants};
      }else{nullable=true;source={...source,type:types.find(type=>type!=='null')};}
      // enum/oneOf also constrain null; do not silently broaden those schemas.
      if(source.enum!==undefined||source.oneOf!==undefined)fail();
    }
    if(--budget.remaining<0||!text(key,200)||!key||!['string','number','integer','boolean','array',...(extended?['object','null']:[])].includes(source.type)||source.title!=null&&!text(source.title,1000)||source.description!=null&&!text(source.description,4000))fail();
    const common=['type','title','description','default'],extra=source.type==='object'?['properties','required','additionalProperties','minProperties','maxProperties','dependentRequired']:source.type==='string'?['minLength','maxLength','format','enum','enumNames','oneOf']:source.type==='array'?['items','minItems','maxItems',...(extended?['uniqueItems','prefixItems']:[])]:['number','integer'].includes(source.type)?['minimum','maximum',...(extended?['exclusiveMinimum','exclusiveMaximum','multipleOf']:[])]:[];
    if(!allowed(source,[...common,...extra]))fail();
    const field={key,type:source.type,label:source.title||key,description:source.description||'',required:required.includes(key),...(nullable?{nullable:true}:{})};
    if(source.type==='object'){
      if(source.properties!==undefined&&!object(source.properties))fail();
      if(source.additionalProperties!==undefined&&source.additionalProperties!==false&&!object(source.additionalProperties))fail();
      const properties=source.properties??{},required=source.required??[];
      if(!Array.isArray(required)||required.length>60||required.some(key=>typeof key!=='string'||!key||key.length>200||/[\u0000-\u001f\uD800-\uDFFF\uFFFE\uFFFF]/u.test(key))||new Set(required).size!==required.length)fail();
      field.requiredAdditional=required.filter(key=>!Object.hasOwn(properties,key));
      if(field.requiredAdditional.length>20||field.requiredAdditional.length&&!object(source.additionalProperties))fail();
      Object.assign(field,objectLimits(source,Object.keys(properties).length+(object(source.additionalProperties)?20:0),required.length));
      const dependencies=source.dependentRequired??{};
      if(!object(dependencies)||Object.keys(dependencies).length>20||Object.entries(dependencies).some(([key,names])=>!keyName(key)||!Array.isArray(names)||names.length>20||names.some(name=>!keyName(name))||new Set(names).size!==names.length))fail();
      if(source.dependentRequired===null)fail();field.dependentRequired=Object.fromEntries(Object.entries(dependencies).map(([key,names])=>[key,[...names]]));
      const closure=new Set(required),queue=[...required];for(let index=0;index<queue.length;index++)for(const name of Object.hasOwn(dependencies,queue[index])?dependencies[queue[index]]:[])if(!closure.has(name)){closure.add(name);queue.push(name);}
      if(closure.size>field.maxProperties||[...closure].filter(name=>!Object.hasOwn(properties,name)).length>(object(source.additionalProperties)?20:0))fail();
      const {minProperties,maxProperties,dependentRequired,...fixedSource}=source;
      field.fields=normalizeFields({...fixedSource,properties,required:required.filter(key=>Object.hasOwn(properties,key)),additionalProperties:false},true,depth+1,budget);
      if(object(source.additionalProperties))field.additional=normalizeFields({type:'object',properties:{item:source.additionalProperties},required:['item']},true,depth+1,budget)[0];return field;
    }
    if(source.type==='array'&&extended&&source.prefixItems!==undefined){
      if(!Array.isArray(source.prefixItems)||!source.prefixItems.length||source.prefixItems.length>20||source.items!==false&&!object(source.items))fail();
      for(const name of ['minItems','maxItems'])if(source[name]!==undefined&&(!Number.isSafeInteger(source[name])||source[name]<0||source[name]>20))fail();
      field.minItems=source.minItems??0;field.maxItems=Math.min(source.maxItems??20,source.items===false?source.prefixItems.length:20);
      if(field.minItems>field.maxItems||source.uniqueItems!==undefined&&typeof source.uniqueItems!=='boolean')fail();field.uniqueItems=source.uniqueItems===true;
      const normalize=item=>normalizeFields({type:'object',properties:{item},required:['item']},true,depth+1,budget)[0];
      field.prefix=source.prefixItems.map(normalize);if(source.items!==false)field.item=normalize(source.items);return field;
    }
    if(source.type==='array'&&extended&&object(source.items)&&!selectionItems(source.items)){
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
  if(form.rootObject){if(!object(content))throw new Error('입력 폼 응답은 객체여야 합니다.');return readFields(form.fields,{value:content},{remaining:1001}).value;}
  const result=readFields(form.fields,content,{remaining:1000}),count=Object.keys(result).length;
  if(count<form.minProperties||count>form.maxProperties)throw new Error('입력 폼의 전체 항목 개수 범위를 확인해주세요.');return result;
}

function readFields(fields,content,budget){
  if(!object(content)||Object.keys(content).some(key=>!fields.some(field=>field.key===key)))throw new Error('요청된 입력 항목만 전송해주세요.');
  const entries=[];
  for(const field of fields){
    if(!Object.hasOwn(content,field.key)){if(field.required)throw new Error(field.label+' 항목을 입력해주세요.');continue;}
    if(--budget.remaining<0)throw new Error('입력 항목의 전체 개수 한도를 넘었습니다.');
    const value=content[field.key];let valid=true;
    if(field.type==='choice'){
      let matches=0,result;
      for(const variant of field.variants){try{const candidate=readFields([variant],{[field.key]:value},budget);matches++;result??=candidate;if(field.operation==='anyOf'||matches>1)break;}catch(error){if(budget.remaining<0)throw error;}}
      if(matches!==1)throw new Error(field.label+' 항목이 '+(field.operation==='oneOf'?'정확히 하나의':'하나 이상의')+' 입력 형식을 만족해야 합니다.');entries.push([field.key,result[field.key]]);continue;
    }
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
    if(field.type==='object'){
      if(!object(value))throw new Error(field.label+' 항목의 객체 형식을 확인해주세요.');
      const count=Object.keys(value).length;if(count<field.minProperties||count>field.maxProperties)throw new Error(field.label+' 항목의 키 개수 범위를 확인해주세요.');
      const known=new Set(field.fields.map(child=>child.key)),extra=Object.keys(value).filter(key=>!known.has(key));
      if(field.requiredAdditional?.some(key=>!Object.hasOwn(value,key)))throw new Error(field.label+' 항목의 필수 추가 키를 입력해주세요.');
      for(const [key,names]of Object.entries(field.dependentRequired||{}))if(Object.hasOwn(value,key)&&names.some(name=>!Object.hasOwn(value,name)))throw new Error(field.label+' 항목에서 '+key+'와 함께 필요한 키를 입력해주세요.');
      if(extra.length&&(!field.additional||extra.length>20))throw new Error(field.label+' 항목의 추가 키 개수와 허용 범위를 확인해주세요.');
      const fixed=readFields(field.fields,Object.fromEntries(Object.entries(value).filter(([key])=>known.has(key))),budget),additional=[];
      for(const key of extra){if(!key||key.length>200||/[\u0000-\u001f\uD800-\uDFFF\uFFFE\uFFFF]/u.test(key))throw new Error(field.label+' 항목의 추가 키 이름을 확인해주세요.');additional.push([key,readFields([field.additional],{item:value[key]},budget).item]);}
      entries.push([field.key,Object.fromEntries([...Object.entries(fixed),...additional])]);continue;
    }
    if(field.type==='array'&&(field.item||field.prefix)){
      if(!Array.isArray(value)||value.length<field.minItems||value.length>field.maxItems)throw new Error(field.label+' 항목의 개수 범위를 확인해주세요.');
      const values=value.map((item,index)=>{const schema=field.prefix?.[index]??field.item;if(!schema)throw new Error(field.label+' 항목의 허용 위치를 넘었습니다.');return readFields([schema],{item},budget).item;});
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
