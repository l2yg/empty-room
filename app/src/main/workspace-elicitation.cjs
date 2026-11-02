const {isIP}=require('node:net');
const {checkPattern}=require('./workspace-elicitation-pattern.cjs');

const object=value=>!!value&&typeof value==='object'&&!Array.isArray(value);
const text=(value,limit)=>typeof value==='string'&&value.length<=limit;
const allowed=(value,keys)=>object(value)&&Object.keys(value).every(key=>keys.includes(key));
const keyName=value=>text(value,200)&&!!value&&!/[\u0000-\u001f\uD800-\uDFFF\uFFFE\uFFFF]/u.test(value);
const fail=()=>{throw new Error('지원하지 않거나 잘못된 외부 도구 입력 형식입니다.');};
const choiceIdentity=value=>{const stable=item=>Array.isArray(item)?item.map(stable):object(item)?Object.fromEntries(Object.keys(item).sort().map(key=>[key,stable(item[key])])):item;return JSON.stringify(stable(value));};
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
    if(--remaining<0||depth>12)fail();if(typeof schema==='boolean')return schema;
    if(!object(schema)||depth>0&&Object.hasOwn(schema,'$defs'))fail();
    if(Object.hasOwn(schema,'$ref')){
      if(!allowed(schema,['$ref','title','description'])||typeof schema.$ref!=='string'||schema.$ref.length>1000||!schema.$ref.startsWith('#/$defs/'))fail();
      let pointer;try{pointer=decodeURIComponent(schema.$ref.slice(8));}catch{fail();}
      if(pointer.includes('/')||/~(?:[^01]|$)/.test(pointer))fail();
      const key=pointer.replace(/~1/g,'/').replace(/~0/g,'~');
      if(!Object.hasOwn(definitions,key)||stack.has(key))fail();
      const next=new Set(stack);next.add(key);const resolved=visit(definitions[key],depth+1,next);
      if(typeof resolved==='boolean')return resolved;
      return {...resolved,...(schema.title!==undefined?{title:schema.title}:{}),...(schema.description!==undefined?{description:schema.description}:{})};
    }
    const result=Object.fromEntries(Object.entries(schema).filter(([key])=>key!=='$defs'));
    if(Object.hasOwn(schema,'properties')){
      if(!object(schema.properties)||Object.keys(schema.properties).length>40)fail();
      result.properties=Object.fromEntries(Object.entries(schema.properties).map(([key,value])=>[key,visit(value,depth+1,stack)]));
    }
    if(Object.hasOwn(schema,'patternProperties')){
      if(!object(schema.patternProperties)||Object.keys(schema.patternProperties).length>20||Object.keys(schema.patternProperties).some(pattern=>!text(pattern,10000)))fail();
      result.patternProperties=Object.fromEntries(Object.entries(schema.patternProperties).map(([pattern,value])=>[pattern,visit(value,depth+1,stack)]));
    }
    if(Object.hasOwn(schema,'items'))result.items=schema.items===false?false:visit(schema.items,depth+1,stack);
    if(Object.hasOwn(schema,'prefixItems')){if(!Array.isArray(schema.prefixItems)||!schema.prefixItems.length||schema.prefixItems.length>20)fail();result.prefixItems=schema.prefixItems.map(item=>visit(item,depth+1,stack));}
    if(object(schema.additionalProperties))result.additionalProperties=visit(schema.additionalProperties,depth+1,stack);
    if(Object.hasOwn(schema,'dependentSchemas')){if(!object(schema.dependentSchemas)||Object.keys(schema.dependentSchemas).length>20||Object.keys(schema.dependentSchemas).some(key=>!keyName(key)))fail();result.dependentSchemas=Object.fromEntries(Object.entries(schema.dependentSchemas).map(([key,value])=>[key,visit(value,depth+1,stack)]));}
    if(Object.hasOwn(schema,'not'))result.not=visit(schema.not,depth+1,stack);
    if(Object.hasOwn(schema,'contains'))result.contains=visit(schema.contains,depth+1,stack);
    if(Object.hasOwn(schema,'propertyNames'))result.propertyNames=visit(schema.propertyNames,depth+1,stack);
    for(const name of ['if','then','else'])if(Object.hasOwn(schema,name))result[name]=visit(schema[name],depth+1,stack);
    for(const name of ['anyOf','oneOf','allOf'])if(Object.hasOwn(schema,name)){if(!Array.isArray(schema[name])||!schema[name].length||schema[name].length>100)fail();result[name]=schema[name].map(item=>visit(item,depth+1,stack));}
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
  const composed=params.mode==='openai/form'&&['anyOf','oneOf','allOf'].some(key=>Object.hasOwn(schema,key));
  if(params.mode==='openai/form'&&(composed||schema.additionalProperties===true||object(schema.additionalProperties)||Object.hasOwn(schema,'patternProperties')||Object.hasOwn(schema,'dependentRequired')||Object.hasOwn(schema,'dependentSchemas')||Object.hasOwn(schema,'propertyNames')||Object.hasOwn(schema,'not')||Object.hasOwn(schema,'if'))){
    let {$schema,...root}=schema;
    if(composed){
      if(schema.type!==undefined&&schema.type!=='object')fail();const variants=schema.anyOf??schema.oneOf??schema.allOf;
      if(!Array.isArray(variants))fail();
      const commonObject=schema.type==='object'&&(object(schema.properties)||object(schema.patternProperties)||schema.additionalProperties===true||object(schema.additionalProperties)),requiredObject=Array.isArray(schema.allOf)&&schema.allOf.some(variant=>object(variant)&&variant.type==='object');
      if(variants.some(variant=>typeof variant==='boolean'?!(commonObject||requiredObject):!object(variant)||!(commonObject||requiredObject)&&variant.type!=='object'))fail();
      if(Object.keys(root).every(key=>['type','anyOf','oneOf','allOf','title','description','default'].includes(key))){const {type,...composition}=root;root=composition;}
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
    if(extended&&(typeof original==='boolean'||object(original)&&!Object.keys(original).length)){
      if(--budget.remaining<0||!keyName(key))fail();
      return {key,type:original===false?'forbidden':'json',label:key,description:'',required:required.includes(key)};
    }
    if(!object(original))fail();let source=original,nullable=false;
    if(extended&&Object.hasOwn(source,'if')){
      if(--budget.remaining<0||!keyName(key))fail();
      const {if:condition,then:consequent,else:alternative,...base}=source;
      const input=normalizeFields({type:'object',properties:{[key]:base},required:required.includes(key)?[key]:[]},true,depth+1,budget)[0];
      const normalize=branch=>normalizeCondition(key,branch,base,depth+1,budget);
      return {key,type:'conditional',label:input.label,description:input.description,required:input.required,base:input,when:normalize(condition),...(Object.hasOwn(source,'then')?{then:normalize(consequent)}:{}),...(Object.hasOwn(source,'else')?{otherwise:normalize(alternative)}:{})};
    }
    if(extended&&Object.hasOwn(source,'not')){
      if(--budget.remaining<0||!keyName(key)||typeof source.not!=='boolean'&&!object(source.not))fail();
      const {not:excluded,...base}=source;
      const input=normalizeFields({type:'object',properties:{[key]:base},required:required.includes(key)?[key]:[]},true,depth+1,budget)[0];
      const rejected=normalizeCondition(key,excluded,base,depth+1,budget);
      return {key,type:'not',label:input.label,description:input.description,required:input.required,base:input,excluded:rejected};
    }
    if(extended&&source.type==='object'&&Object.hasOwn(source,'dependentSchemas')){
      if(--budget.remaining<0||!keyName(key))fail();
      const {dependentSchemas,...base}=source;
      const input=normalizeFields({type:'object',properties:{[key]:base},required:[key]},true,depth+1,budget)[0];
      const condition=normalizeCondition(key,{dependentSchemas},base,depth+1,budget);
      return {key,type:'all',label:input.label,description:input.description,required:required.includes(key),variants:[input,condition]};
    }
    if(extended&&source.type==='array'&&Object.hasOwn(source,'contains')){
      if(--budget.remaining<0||!keyName(key))fail();
      const {contains,minContains,maxContains,...base}=source;
      const input=normalizeFields({type:'object',properties:{[key]:base},required:[key]},true,depth+1,budget)[0];
      const condition=normalizeCondition(key,{contains,...(Object.hasOwn(source,'minContains')?{minContains}:{}),...(Object.hasOwn(source,'maxContains')?{maxContains}:{})},base,depth+1,budget);
      return {key,type:'all',label:input.label,description:input.description,required:required.includes(key),variants:[input,condition]};
    }
    const legacyChoices=source.type==='string'&&Array.isArray(source.oneOf)&&source.oneOf.every(item=>allowed(item,['const','title'])&&text(item.const,10000)&&text(item.title,1000));
    const operations=['allOf','anyOf','oneOf'].filter(name=>Object.hasOwn(source,name)&&!(name==='oneOf'&&legacyChoices));
    if(extended&&operations.length>1){
      if(--budget.remaining<0||!keyName(key))fail();
      let base=Object.fromEntries(Object.entries(source).filter(([name])=>!operations.includes(name)));
      if(!Object.hasOwn(base,'type')){
        if(Object.keys(base).some(name=>!['title','description','default'].includes(name)))fail();
        const input=Array.isArray(source.allOf)?source.allOf.find(variant=>object(variant)&&Object.hasOwn(variant,'type')):null;
        if(!input)fail();base={...input,...base};
      }
      if(base.type==='object'&&!object(base.properties)&&!object(base.patternProperties)&&base.additionalProperties!==true&&!object(base.additionalProperties))fail();
      const common=normalizeFields({type:'object',properties:{[key]:base},required:[key]},true,depth+1,budget)[0];
      const conditions=operations.map(operation=>normalizeCondition(key,{[operation]:source[operation]},base,depth+1,budget));
      return {key,type:'all',label:common.label,description:common.description,required:required.includes(key),variants:[common,...conditions]};
    }
    if(extended&&operations.length===1){
      const operation=operations[0],annotations=[operation,'title','description','default'];
      if(Object.keys(source).some(name=>!annotations.includes(name))){
        if(--budget.remaining<0||source.type==='object'&&!object(source.properties)&&!object(source.patternProperties)&&source.additionalProperties!==true&&!object(source.additionalProperties))fail();
        const {[operation]:variants,...base}=source;
        if(!Array.isArray(variants))fail();
        const common=normalizeFields({type:'object',properties:{[key]:base},required:[key]},true,depth+1,budget)[0];
        const composition=normalizeCondition(key,{[operation]:variants},base,depth+1,budget);
        return {key,type:'all',label:common.label,description:common.description,required:required.includes(key),variants:[common,composition]};
      }
    }
    if(extended&&Object.hasOwn(source,'allOf')){
      const variants=source.allOf;
      if(--budget.remaining<0||!keyName(key)||!allowed(source,['allOf','title','description','default'])||!Array.isArray(variants)||!variants.length||variants.length>10||source.title!==undefined&&!text(source.title,1000)||source.description!==undefined&&!text(source.description,4000))fail();
      const inputIndex=variants.findIndex(variant=>object(variant)&&Object.hasOwn(variant,'type')),base=inputIndex>=0?variants[inputIndex]:{};
      const ordered=inputIndex>0?[base,...variants.filter((_,index)=>index!==inputIndex)]:variants;
      const normalized=ordered.map(variant=>normalizeCondition(key,variant,base,depth+1,budget));
      if(normalized.every(field=>field.type==='booleanSchema'))normalized.unshift(normalizeFields({type:'object',properties:{[key]:true},required:[key]},true,depth+1,budget)[0]);
      if(['booleanSchema','objectCondition','arrayCondition'].includes(normalized[0].type))fail();
      return {key,type:'all',label:source.title||key,description:source.description||'',required:required.includes(key),variants:normalized};
    }
    if(extended&&(Object.hasOwn(source,'anyOf')||Object.hasOwn(source,'oneOf')&&!legacyChoices)){
      const operation=Object.hasOwn(source,'anyOf')?'anyOf':'oneOf',variants=source[operation];
      if(--budget.remaining<0||!keyName(key)||!allowed(source,[operation,'title','description','default'])||!Array.isArray(variants)||!variants.length||variants.length>10||source.title!==undefined&&!text(source.title,1000)||source.description!==undefined&&!text(source.description,4000))fail();
      return {key,type:'choice',operation,label:source.title||key,description:source.description||'',required:required.includes(key),variants:variants.map(variant=>normalizeFields({type:'object',properties:{[key]:variant},required:[key]},true,depth+1,budget)[0])};
    }
    if(extended&&(Object.hasOwn(source,'enum')||Object.hasOwn(source,'const'))){
      if(source.oneOf!==undefined||--budget.remaining<0)fail();
      const raw=Object.hasOwn(source,'enum')?source.enum:[source.const],valueBudget={remaining:1000};
      if(!Array.isArray(raw)||!raw.length||raw.length>100)fail();
      let values,constant;
      try{values=Array.from(raw,value=>readJSONValue(value,valueBudget));if(Object.hasOwn(source,'const'))constant=choiceIdentity(Object.hasOwn(source,'enum')?readJSONValue(source.const,valueBudget):values[0]);}catch{fail();}
      if(new Set(values.map(choiceIdentity)).size!==values.length)fail();
      if(source.enumNames!==undefined&&(!Array.isArray(source.enumNames)||source.enumNames.length!==values.length||source.enumNames.some(label=>!text(label,1000))))fail();
      const {enum:ignoredEnum,const:ignoredConst,enumNames,...baseSource}=source;
      const base=normalizeFields({type:'object',properties:{[key]:baseSource},required:required.includes(key)?[key]:[]},true,depth+1,budget)[0],validationBudget={remaining:1000,patternWork:(budget.patternWork||={used:0})};
      const choices=[];
      for(const [index,value]of values.entries()){
        if(constant!==undefined&&choiceIdentity(value)!==constant)continue;
        try{readFields([base],{[key]:value},validationBudget);}catch(error){if(validationBudget.remaining<0)fail();continue;}
        const label=object(value)||Array.isArray(value)?(index+1)+'. '+JSON.stringify(value):value===null?'값 없음 (null)':String(value);
        choices.push({value,label:source.enumNames?.[index]??(label.length>1000?label.slice(0,997)+'...':label)});
      }
      if(!choices.length)fail();return {key,type:'enum',base,choices,label:base.label,description:base.description,required:base.required};
    }
    if(extended&&!Object.hasOwn(source,'type')){
      const annotations=['title','description','default'],groups={string:['minLength','maxLength','format','pattern'],number:['minimum','maximum','exclusiveMinimum','exclusiveMaximum','multipleOf'],object:['properties','patternProperties','required','additionalProperties','minProperties','maxProperties','dependentRequired','dependentSchemas','propertyNames'],array:['items','prefixItems','minItems','maxItems','uniqueItems','contains','minContains','maxContains']};
      if(--budget.remaining<0||!keyName(key)||!allowed(source,[...annotations,...Object.values(groups).flat()])||source.title!=null&&!text(source.title,1000)||source.description!=null&&!text(source.description,4000))fail();
      const conditions=[];
      for(const [kind,names]of Object.entries(groups)){
        if(!names.some(name=>Object.hasOwn(source,name)))continue;
        const child=Object.fromEntries(Object.entries(source).filter(([name])=>annotations.includes(name)||names.includes(name)));child.type=kind;
        if(kind==='object'){if(child.properties===undefined)child.properties={};if(child.additionalProperties===undefined)child.additionalProperties=true;}
        if(kind==='array'&&child.items===undefined)child.items=true;
        conditions.push({kind,field:normalizeFields({type:'object',properties:{[key]:child},required:[key]},true,depth+1,budget)[0]});
      }
      return {key,type:conditions.length?'typeConditions':'json',label:source.title||key,description:source.description||'',required:required.includes(key),...(conditions.length?{conditions}:{})};
    }
    if(extended&&Array.isArray(source.type)){
      const types=source.type;
      if(!types.length||types.length>7||new Set(types).size!==types.length||types.some(type=>!['string','number','integer','boolean','array','object','null'].includes(type)))fail();
      if(types.length===1)source={...source,type:types[0]};
      else if(types.length!==2||!types.includes('null')){
        const common=['type','title','description','default'],keywords={string:['minLength','maxLength','format','pattern'],number:['minimum','maximum','exclusiveMinimum','exclusiveMaximum','multipleOf'],integer:['minimum','maximum','exclusiveMinimum','exclusiveMaximum','multipleOf'],boolean:[],null:[],object:['properties','patternProperties','required','additionalProperties','minProperties','maxProperties','dependentRequired','propertyNames'],array:['items','prefixItems','minItems','maxItems','uniqueItems']};
        if(--budget.remaining<0||!allowed(source,[...common,...types.flatMap(type=>keywords[type])]))fail();
        const variants=types.map(type=>normalizeFields({type:'object',properties:{[key]:Object.fromEntries(Object.entries({...source,type}).filter(([name])=>[...common,...keywords[type]].includes(name)))},required:required.includes(key)?[key]:[]},true,depth+1,budget)[0]);
        return {key,type:'union',label:variants[0].label,description:variants[0].description,required:required.includes(key),variants};
      }else{nullable=true;source={...source,type:types.find(type=>type!=='null')};}
      // enum/oneOf also constrain null; do not silently broaden those schemas.
      if(source.enum!==undefined||source.oneOf!==undefined)fail();
    }
    if(--budget.remaining<0||!text(key,200)||!key||!['string','number','integer','boolean','array',...(extended?['object','null']:[])].includes(source.type)||source.title!=null&&!text(source.title,1000)||source.description!=null&&!text(source.description,4000))fail();
    const common=['type','title','description','default'],extra=source.type==='object'?['properties','patternProperties','required','additionalProperties','minProperties','maxProperties','dependentRequired','propertyNames']:source.type==='string'?['minLength','maxLength','format','enum','enumNames','oneOf',...(extended?['pattern']:[])]:source.type==='array'?['items','minItems','maxItems',...(extended?['uniqueItems','prefixItems']:[])]:['number','integer'].includes(source.type)?['minimum','maximum',...(extended?['exclusiveMinimum','exclusiveMaximum','multipleOf']:[])]:[];
    if(!allowed(source,[...common,...extra]))fail();
    const field={key,type:source.type,label:source.title||key,description:source.description||'',required:required.includes(key),...(nullable?{nullable:true}:{})};
    if(Object.hasOwn(source,'pattern')){if(source.type!=='string'||!text(source.pattern,10000))fail();checkPattern(source.pattern,undefined,budget,true);field.pattern=source.pattern;}
    if(source.type==='object'){
      if(source.properties!==undefined&&!object(source.properties))fail();
      if(source.additionalProperties!==undefined&&typeof source.additionalProperties!=='boolean'&&!object(source.additionalProperties))fail();
      const patterned=Object.hasOwn(source,'patternProperties'),patterns=normalizePatterns(source.patternProperties,depth,budget);
      const hasAdditional=source.additionalProperties===true||object(source.additionalProperties)||patterned&&source.additionalProperties===undefined,hasDynamic=hasAdditional||patterns.length>0;
      if(patterned)field.patterns=patterns;
      const properties=source.properties??{},required=source.required??[];
      if(!Array.isArray(required)||required.length>60||required.some(key=>typeof key!=='string'||!key||key.length>200||/[\u0000-\u001f\uD800-\uDFFF\uFFFE\uFFFF]/u.test(key))||new Set(required).size!==required.length)fail();
      field.requiredAdditional=required.filter(key=>!Object.hasOwn(properties,key));
      if(field.requiredAdditional.length>20||field.requiredAdditional.length&&!hasDynamic)fail();
      if(!hasAdditional&&field.requiredAdditional.some(name=>!patterns.some(entry=>checkPattern(entry.pattern,name,budget))))fail();
      Object.assign(field,objectLimits(source,Object.keys(properties).length+(hasDynamic?20:0),required.length));
      const dependencies=source.dependentRequired??{};
      if(!object(dependencies)||Object.keys(dependencies).length>20||Object.entries(dependencies).some(([key,names])=>!keyName(key)||!Array.isArray(names)||names.length>20||names.some(name=>!keyName(name))||new Set(names).size!==names.length))fail();
      if(source.dependentRequired===null)fail();field.dependentRequired=Object.fromEntries(Object.entries(dependencies).map(([key,names])=>[key,[...names]]));
      const closure=new Set(required),queue=[...required];for(let index=0;index<queue.length;index++)for(const name of Object.hasOwn(dependencies,queue[index])?dependencies[queue[index]]:[])if(!closure.has(name)){closure.add(name);queue.push(name);}
      if(closure.size>field.maxProperties||[...closure].filter(name=>!Object.hasOwn(properties,name)).length>(hasDynamic?20:0))fail();
      const {minProperties,maxProperties,dependentRequired,propertyNames,patternProperties,...fixedSource}=source;
      field.fields=normalizeFields({...fixedSource,properties,required:required.filter(key=>Object.hasOwn(properties,key)),additionalProperties:false},true,depth+1,budget);
      if(Object.hasOwn(source,'propertyNames'))field.propertyNames=normalizeCondition('item',propertyNames,{type:'string'},depth+1,budget);
      if(hasAdditional)field.additional=normalizeFields({type:'object',properties:{item:source.additionalProperties??true},required:['item']},true,depth+1,budget)[0];
      if(patterns.length)field.dynamicInput=normalizeFields({type:'object',properties:{item:true},required:['item']},true,depth+1,budget)[0];return field;
    }
    if(source.type==='array'&&extended&&source.prefixItems!==undefined){
      if(!Array.isArray(source.prefixItems)||!source.prefixItems.length||source.prefixItems.length>20||typeof source.items!=='boolean'&&!object(source.items))fail();
      for(const name of ['minItems','maxItems'])if(source[name]!==undefined&&(!Number.isSafeInteger(source[name])||source[name]<0||source[name]>20))fail();
      field.minItems=source.minItems??0;field.maxItems=Math.min(source.maxItems??20,source.items===false?source.prefixItems.length:20);
      if(field.minItems>field.maxItems||source.uniqueItems!==undefined&&typeof source.uniqueItems!=='boolean')fail();field.uniqueItems=source.uniqueItems===true;
      const normalize=item=>normalizeFields({type:'object',properties:{item},required:['item']},true,depth+1,budget)[0];
      field.prefix=source.prefixItems.map(normalize);if(source.items!==false)field.item=normalize(source.items);return field;
    }
    if(source.type==='array'&&extended&&(typeof source.items==='boolean'||object(source.items)&&!selectionItems(source.items))){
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
      if(source.format!=null){if(!['email','uri','date','date-time',...(extended?['uuid','hostname','ipv4','ipv6','json-pointer','relative-json-pointer','time','duration','regex','uri-reference','iri','iri-reference']:[])].includes(source.format))fail();field.format=source.format;}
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

function normalizePatterns(patterns,depth,budget){
  if(patterns===undefined)return [];
  if(!object(patterns)||Object.keys(patterns).length>20)fail();
  return Object.entries(patterns).map(([pattern,schema])=>{
    if(!text(pattern,10000))fail();checkPattern(pattern,undefined,budget,true);
    return {pattern,field:normalizeFields({type:'object',properties:{item:schema},required:['item']},true,depth+1,budget)[0]};
  });
}

function normalizeCondition(key,source,base,depth,budget){
  base=base||{};
  if(typeof source==='boolean'||object(source)&&!Object.keys(source).length){
    if(depth>5||--budget.remaining<0||!keyName(key))fail();
    return {key,type:'booleanSchema',label:key,description:'',required:true,accept:source!==false};
  }
  const operations=object(source)?['allOf','anyOf','oneOf'].filter(name=>Object.hasOwn(source,name)):[];
  if(operations.length>1&&!Object.hasOwn(source,'type')&&base.type!==undefined){
    if(depth>5||--budget.remaining<0||!keyName(key)||!allowed(source,[...operations,'title','description','default'])||source.title!=null&&!text(source.title,1000)||source.description!=null&&!text(source.description,4000))fail();
    return {key,type:'all',label:source.title||key,description:source.description||'',required:true,variants:operations.map(operation=>normalizeCondition(key,{[operation]:source[operation]},base,depth+1,budget))};
  }
  if(operations.length===1&&!Object.hasOwn(source,'type')&&base.type!==undefined){
    const operation=operations[0],variants=source[operation];
    if(depth>5||--budget.remaining<0||!keyName(key)||!allowed(source,[operation,'title','description','default'])||!Array.isArray(variants)||!variants.length||variants.length>10||source.title!=null&&!text(source.title,1000)||source.description!=null&&!text(source.description,4000))fail();
    return {key,type:operation==='allOf'?'all':'choice',operation,label:source.title||key,description:source.description||'',required:true,variants:variants.map(variant=>normalizeCondition(key,variant,base,depth+1,budget))};
  }
  if(object(source)&&!Object.hasOwn(source,'type')&&base.type==='array'&&Object.keys(source).some(name=>!['title','description','default'].includes(name))&&Object.keys(source).every(name=>['title','description','default','minItems','maxItems','uniqueItems','items','prefixItems','contains','minContains','maxContains'].includes(name))){
    if(depth>5||--budget.remaining<0||!keyName(key)||!allowed(source,['title','description','default','minItems','maxItems','uniqueItems','items','prefixItems','contains','minContains','maxContains'])||source.title!=null&&!text(source.title,1000)||source.description!=null&&!text(source.description,4000))fail();
    for(const name of ['minItems','maxItems'])if(source[name]!==undefined&&(!Number.isSafeInteger(source[name])||source[name]<0))fail();
    const minItems=source.minItems??0,maxItems=Math.min(source.maxItems??100,100);
    if(minItems>maxItems||source.uniqueItems!==undefined&&typeof source.uniqueItems!=='boolean'||source.items!==undefined&&typeof source.items!=='boolean'&&!object(source.items)||source.prefixItems!==undefined&&(!Array.isArray(source.prefixItems)||source.prefixItems.length>20))fail();
    const baseItem=selectionItems(base.items)?{type:'string'}:base.items;
    const prefix=(source.prefixItems||[]).map((child,index)=>normalizeCondition('item',child,base.prefixItems?.[index]||baseItem,depth+1,budget));
    const field={key,type:'arrayCondition',label:source.title||key,description:source.description||'',required:true,minItems,maxItems,uniqueItems:source.uniqueItems===true,prefix,allowRest:source.items!==false};
    if(object(source.items))field.item=normalizeCondition('item',source.items,base.prefixItems?{}:baseItem,depth+1,budget);
    if(Object.hasOwn(source,'contains')){
      for(const name of ['minContains','maxContains'])if(source[name]!==undefined&&(!Number.isSafeInteger(source[name])||source[name]<0))fail();
      field.minContains=source.minContains??1;field.maxContains=Math.min(source.maxContains??100,100);
      if(field.minContains>field.maxContains)fail();
      field.contains=normalizeCondition('item',source.contains,base.prefixItems?{}:baseItem,depth+1,budget);
    }else if(Object.hasOwn(source,'minContains')||Object.hasOwn(source,'maxContains'))fail();
    return field;
  }
  if(object(source)&&!Object.hasOwn(source,'type')&&base.type==='object'&&Object.keys(source).some(name=>!['title','description','default'].includes(name))&&Object.keys(source).every(name=>['title','description','default','properties','patternProperties','required','additionalProperties','minProperties','maxProperties','dependentRequired','dependentSchemas','propertyNames'].includes(name))){
    if(depth>5||--budget.remaining<0||!keyName(key)||!allowed(source,['title','description','default','properties','patternProperties','required','additionalProperties','minProperties','maxProperties','dependentRequired','dependentSchemas','propertyNames'])||source.title!=null&&!text(source.title,1000)||source.description!=null&&!text(source.description,4000))fail();
    const properties=source.properties===undefined?{}:source.properties,required=source.required===undefined?[]:source.required,dependencies=source.dependentRequired===undefined?{}:source.dependentRequired;
    if(!object(properties)||Object.keys(properties).length>40||Object.keys(properties).some(name=>!keyName(name))||!Array.isArray(required)||required.length>60||required.some(name=>!keyName(name))||new Set(required).size!==required.length)fail();
    if(!object(dependencies)||Object.keys(dependencies).length>20||Object.entries(dependencies).some(([name,values])=>!keyName(name)||!Array.isArray(values)||values.length>20||values.some(value=>!keyName(value))||new Set(values).size!==values.length))fail();
    if(source.additionalProperties!==undefined&&typeof source.additionalProperties!=='boolean'&&!object(source.additionalProperties))fail();
    const patterns=normalizePatterns(source.patternProperties,depth,budget);
    if(source.additionalProperties===false&&required.some(name=>!Object.hasOwn(properties,name)&&!patterns.some(entry=>checkPattern(entry.pattern,name,budget))))fail();
    const fields=Object.entries(properties).map(([name,child])=>({...normalizeCondition(name,child,Object.hasOwn(base.properties||{},name)?base.properties[name]:base.additionalProperties,depth+1,budget),required:false}));
    const field={key,type:'objectCondition',label:source.title||key,description:source.description||'',required:true,fields,patterns,requiredKeys:[...required],dependentRequired:dependencies,allowOther:source.additionalProperties!==false,...objectLimits(source,60,required.length)};
    if(object(source.additionalProperties))field.additional=normalizeFields({type:'object',properties:{item:source.additionalProperties},required:['item']},true,depth+1,budget)[0];
    const schemas=source.dependentSchemas===undefined?{}:source.dependentSchemas;
    if(!object(schemas)||Object.keys(schemas).length>20||Object.keys(schemas).some(name=>!keyName(name)))fail();
    field.dependentSchemas=Object.fromEntries(Object.entries(schemas).map(([name,condition])=>[name,normalizeCondition(key,condition,base,depth+1,budget)]));
    if(Object.hasOwn(source,'propertyNames'))field.propertyNames=normalizeCondition('item',source.propertyNames,{type:'string'},depth+1,budget);
    return field;
  }
  return normalizeFields({type:'object',properties:{[key]:source},required:[key]},true,depth,budget)[0];
}

function readJSONValue(value,budget,depth=0){
  if(depth>5||--budget.remaining<0)throw new Error('JSON 값의 깊이와 전체 항목 한도를 확인해주세요.');
  if(value===null||typeof value==='boolean')return value;
  if(typeof value==='string'&&value.length<=10000)return value;
  if(typeof value==='number'&&Number.isFinite(value)&&(!Number.isInteger(value)||Number.isSafeInteger(value)))return value;
  if(Array.isArray(value))return Array.from(value,item=>readJSONValue(item,budget,depth+1));
  if(object(value)&&[Object.prototype,null].includes(Object.getPrototypeOf(value))){
    if(Object.keys(value).some(key=>key.length>200))throw new Error('JSON 값의 키 이름은 200자 이내여야 합니다.');
    return Object.fromEntries(Object.entries(value).map(([key,item])=>[key,readJSONValue(item,budget,depth+1)]));
  }
  throw new Error('JSON 값의 형식·문자열 길이·정확한 숫자 범위를 확인해주세요.');
}

function validURIReference(value){
  const whole=(pattern,part)=>pattern.exec(part)?.[0]===part;
  const fragments=value.split('#');if(fragments.length>2)return false;
  const queryChars=/^(?:[a-z0-9._~!$&'()*+,;=:@/?-]|%[0-9a-f]{2})*$/i;
  if(fragments.length===2&&!whole(queryChars,fragments[1]))return false;
  const queryAt=fragments[0].indexOf('?');
  if(queryAt>=0&&!whole(queryChars,fragments[0].slice(queryAt+1)))return false;
  let path=queryAt<0?fragments[0]:fragments[0].slice(0,queryAt);
  const scheme=/^[a-z][a-z0-9+.-]*:/i.exec(path);if(scheme)path=path.slice(scheme[0].length);
  if(path.startsWith('//')){
    const slash=path.indexOf('/',2),authority=slash<0?path.slice(2):path.slice(2,slash);path=slash<0?'':path.slice(slash);
    const at=authority.lastIndexOf('@');let host=authority;
    if(at>=0){if(!whole(/^(?:[a-z0-9._~!$&'()*+,;=:-]|%[0-9a-f]{2})*$/i,authority.slice(0,at)))return false;host=authority.slice(at+1);}
    if(host.startsWith('[')){
      const close=host.indexOf(']');if(close<0)return false;
      const literal=host.slice(1,close),port=host.slice(close+1);
      if(port!==''&&!whole(/^:[0-9]*$/,port))return false;
      if(literal.includes('%')||isIP(literal)!==6&&!whole(/^v[0-9a-f]+\.[a-z0-9._~!$&'()*+,;=:-]+$/i,literal))return false;
    }else{
      const colon=host.lastIndexOf(':');if(colon>=0){if(!whole(/^[0-9]*$/,host.slice(colon+1)))return false;host=host.slice(0,colon);}
      if(!whole(/^(?:[a-z0-9._~!$&'()*+,;=-]|%[0-9a-f]{2})*$/i,host))return false;
    }
  }else if(!scheme&&!path.startsWith('/')&&path.split('/',1)[0].includes(':'))return false;
  return whole(/^(?:[a-z0-9._~!$&'()*+,;=:@/-]|%[0-9a-f]{2})*$/i,path);
}

function validIRIReference(value,absolute){
  if(/%(?![0-9a-f]{2})/i.test(value))return false;
  const scheme=/^[a-z][a-z0-9+.-]*:/i,hasScheme=scheme.test(value);
  if(absolute&&!hasScheme)return false;
  const characters=[];let query=false,fragment=false,literal=false;
  for(const character of value){
    const point=character.codePointAt(0);
    if(point<128){
      if(character==='#'){fragment=true;query=false;}else if(character==='?'&&!fragment)query=true;
      if(character==='[')literal=true;else if(character===']')literal=false;
      characters.push(character);continue;
    }
    const unicode=point>=0xA0&&point<=0xD7FF||point>=0xF900&&point<=0xFDCF||point>=0xFDF0&&point<=0xFFEF||point>=0x10000&&point<=0xDFFFD&&(point&0xFFFF)<=0xFFFD||point>=0xE1000&&point<=0xEFFFD;
    const privatePoint=point>=0xE000&&point<=0xF8FF||point>=0xF0000&&point<=0xFFFFD||point>=0x100000&&point<=0x10FFFD;
    if(literal||!unicode&&!(query&&privatePoint))return false;
    // 문법 검사에만 대체값을 사용하며 원래 IRI를 바꾸거나 주소로 해석하지 않는다.
    characters.push('a');
  }
  const shape=characters.join('');if(scheme.test(shape)&&!hasScheme)return false;
  return validURIReference(shape);
}

function validFormat(format,value){
  if(format==='iri'||format==='iri-reference')return validIRIReference(value,format==='iri');
  if(format==='uri-reference')return validURIReference(value);
  if(format==='regex'){try{new RegExp(value,'u');return true;}catch{return false;}}
  if(format==='duration'){
    if(!/^p/i.test(value))return false;
    const parts=value.slice(1).split(/t/i);if(parts.length>2)return false;
    const [date,time]=parts,whole=(pattern,part)=>pattern.exec(part)?.[0]===part;
    if(time===undefined&&whole(/^[0-9]+w$/i,date))return true;
    const validDate=date===''||whole(/^(?:[0-9]+y(?:[0-9]+m(?:[0-9]+d)?)?|[0-9]+m(?:[0-9]+d)?|[0-9]+d)$/i,date);
    const validTime=time===undefined||whole(/^(?:[0-9]+h(?:[0-9]+m(?:[0-9]+s)?)?|[0-9]+m(?:[0-9]+s)?|[0-9]+s)$/i,time);
    return validDate&&validTime&&(date!==''||time!==undefined);
  }
  if(format==='relative-json-pointer'){
    const prefix=/^(?:0|[1-9][0-9]*)/.exec(value);if(!prefix)return false;
    const suffix=value.slice(prefix[0].length);return suffix==='#'||validFormat('json-pointer',suffix);
  }
  if(format==='json-pointer')return (value===''||value.startsWith('/'))&&!/~(?:[^01]|$)/.test(value)&&!/[\ud800-\udfff]/u.test(value);
  if(format==='time'){
    const match=/^([01]\d|2[0-3]):([0-5]\d):([0-5]\d|60)(?:\.\d+)?(?:z|([+-])([01]\d|2[0-3]):([0-5]\d))$/i.exec(value);
    if(!match||match[0]!==value)return false;
    if(match[3]!=='60')return true;
    const offset=match[4]?(Number(match[5])*60+Number(match[6]))*(match[4]==='+'?1:-1):0;
    return ((Number(match[1])*60+Number(match[2])-offset)%1440+1440)%1440===1439;
  }
  if(format==='uuid')return value.length===36&&/^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i.test(value);
  if(format==='hostname'){const name=value.endsWith('.')?value.slice(0,-1):value;return name.length>0&&name.length<=253&&!/[^a-z0-9.-]/i.test(name)&&name.split('.').every(label=>/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(label));}
  if(format==='ipv4'||format==='ipv6')return !value.includes('%')&&isIP(value)===(format==='ipv4'?4:6);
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

function readPatterns(field,value,budget){
  const matched=new Set();
  for(const [name,item]of Object.entries(value))for(const entry of field.patterns||[]){
    if(!checkPattern(entry.pattern,name,budget))continue;
    matched.add(name);readFields([entry.field],{item},budget);
  }
  return matched;
}

function readFields(fields,content,budget){
  if(!object(content)||Object.keys(content).some(key=>!fields.some(field=>field.key===key)))throw new Error('요청된 입력 항목만 전송해주세요.');
  const entries=[];
  for(const field of fields){
    if(!Object.hasOwn(content,field.key)){if(field.required)throw new Error(field.label+' 항목을 입력해주세요.');continue;}
    if(--budget.remaining<0)throw new Error('입력 항목의 전체 개수 한도를 넘었습니다.');
    const value=content[field.key];let valid=true;
    if(field.type==='json'){entries.push([field.key,readJSONValue(value,budget)]);continue;}
    if(field.type==='typeConditions'){
      const checked=readJSONValue(value,budget);
      for(const condition of field.conditions){
        const applies=condition.kind==='array'?Array.isArray(checked):condition.kind==='object'?object(checked):typeof checked===condition.kind;
        if(applies)readFields([condition.field],{[field.key]:checked},budget);
      }
      entries.push([field.key,checked]);continue;
    }
    if(field.type==='forbidden')throw new Error(field.label+' 항목은 전송할 수 없습니다.');
    if(field.type==='booleanSchema'){
      if(!field.accept)throw new Error(field.label+' 항목은 이 조건에서 허용되지 않습니다.');
      entries.push([field.key,structuredClone(value)]);continue;
    }
    if(field.type==='arrayCondition'){
      if(!Array.isArray(value)||value.length<field.minItems||value.length>field.maxItems)throw new Error(field.label+' 항목의 목록 길이 조건을 확인해주세요.');
      for(const [index,item]of value.entries()){
        const condition=field.prefix[index]||field.item;
        if(index>=field.prefix.length&&!field.allowRest)throw new Error(field.label+' 항목의 추가 위치는 허용되지 않습니다.');
        if(condition)readFields([condition],{item},budget);
      }
      const stable=item=>Array.isArray(item)?item.map(stable):object(item)?Object.fromEntries(Object.keys(item).sort().map(key=>[key,stable(item[key])])):item;
      if(field.uniqueItems&&new Set(value.map(item=>JSON.stringify(stable(item)))).size!==value.length)throw new Error(field.label+' 항목은 중복 값을 허용하지 않습니다.');
      if(field.contains){
        let matches=0;for(const item of value){try{readFields([field.contains],{item},budget);matches++;}catch(error){if(budget.remaining<0)throw error;}}
        if(matches<field.minContains||matches>field.maxContains)throw new Error(field.label+' 항목에서 포함 조건에 맞는 값을 '+field.minContains+'~'+field.maxContains+'개 입력해주세요.');
      }
      entries.push([field.key,structuredClone(value)]);continue;
    }
    if(field.type==='objectCondition'){
      if(!object(value))throw new Error(field.label+' 항목의 객체 조건을 확인해주세요.');
      const keys=Object.keys(value),known=new Set(field.fields.map(child=>child.key)),extra=keys.filter(name=>!known.has(name));
      if(field.propertyNames)for(const name of keys)readFields([field.propertyNames],{item:name},budget);
      if(keys.length<field.minProperties||keys.length>field.maxProperties||field.requiredKeys.some(name=>!Object.hasOwn(value,name)))throw new Error(field.label+' 항목의 필수 키와 개수 조건을 확인해주세요.');
      for(const [name,required]of Object.entries(field.dependentRequired))if(Object.hasOwn(value,name)&&required.some(key=>!Object.hasOwn(value,key)))throw new Error(field.label+' 항목의 함께 필요한 키를 확인해주세요.');
      const matched=readPatterns(field,value,budget),unmatched=extra.filter(name=>!matched.has(name));
      if(unmatched.length&&!field.allowOther&&!field.additional)throw new Error(field.label+' 항목의 추가 키 조건을 확인해주세요.');
      readFields(field.fields,Object.fromEntries(Object.entries(value).filter(([name])=>known.has(name))),budget);
      if(field.additional)for(const name of unmatched)readFields([field.additional],{item:value[name]},budget);
      for(const [name,condition]of Object.entries(field.dependentSchemas))if(Object.hasOwn(value,name))readFields([condition],{[field.key]:value},budget);
      entries.push([field.key,structuredClone(value)]);continue;
    }
    if(field.type==='conditional'){
      const result=readFields([field.base],{[field.key]:value},budget);let matches=false;
      try{readFields([field.when],{[field.key]:value},budget);matches=true;}catch(error){if(budget.remaining<0)throw error;}
      const branch=matches?field.then:field.otherwise;if(branch)readFields([branch],{[field.key]:value},budget);
      entries.push([field.key,result[field.key]]);continue;
    }
    if(field.type==='all'){
      let result;
      for(const variant of field.variants){const candidate=readFields([variant],{[field.key]:value},budget);result??=candidate;}
      entries.push([field.key,result[field.key]]);continue;
    }
    if(field.type==='not'){
      const result=readFields([field.base],{[field.key]:value},budget);let rejected=false;
      try{readFields([field.excluded],{[field.key]:value},budget);rejected=true;}catch(error){if(budget.remaining<0)throw error;}
      if(rejected)throw new Error(field.label+' 항목이 허용하지 않는 제외 조건에 해당합니다.');
      entries.push([field.key,result[field.key]]);continue;
    }
    if(field.type==='choice'){
      let matches=0,result;
      for(const variant of field.variants){try{const candidate=readFields([variant],{[field.key]:value},budget);matches++;result??=candidate;if(field.operation==='anyOf'||matches>1)break;}catch(error){if(budget.remaining<0)throw error;}}
      if(matches!==1)throw new Error(field.label+' 항목이 '+(field.operation==='oneOf'?'정확히 하나의':'하나 이상의')+' 입력 형식을 만족해야 합니다.');entries.push([field.key,result[field.key]]);continue;
    }
    if(field.type==='enum'){
      const result=readFields([field.base],{[field.key]:value},budget),identity=choiceIdentity(result[field.key]);
      if(!field.choices.some(choice=>choiceIdentity(choice.value)===identity))throw new Error(field.label+' 항목의 선택값을 확인해주세요.');
      entries.push([field.key,result[field.key]]);continue;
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
      if(field.propertyNames)for(const name of Object.keys(value))readFields([field.propertyNames],{item:name},budget);
      const count=Object.keys(value).length;if(count<field.minProperties||count>field.maxProperties)throw new Error(field.label+' 항목의 키 개수 범위를 확인해주세요.');
      const known=new Set(field.fields.map(child=>child.key)),extra=Object.keys(value).filter(key=>!known.has(key));
      if(field.requiredAdditional?.some(key=>!Object.hasOwn(value,key)))throw new Error(field.label+' 항목의 필수 추가 키를 입력해주세요.');
      for(const [key,names]of Object.entries(field.dependentRequired||{}))if(Object.hasOwn(value,key)&&names.some(name=>!Object.hasOwn(value,name)))throw new Error(field.label+' 항목에서 '+key+'와 함께 필요한 키를 입력해주세요.');
      if(extra.length>20)throw new Error(field.label+' 항목의 추가 키 개수와 허용 범위를 확인해주세요.');
      const matched=readPatterns(field,value,budget);
      if(extra.some(name=>!matched.has(name))&&!field.additional)throw new Error(field.label+' 항목의 추가 키 조건을 확인해주세요.');
      const fixed=readFields(field.fields,Object.fromEntries(Object.entries(value).filter(([key])=>known.has(key))),budget),additional=[];
      for(const key of extra){if(!key||key.length>200||/[\u0000-\u001f\uD800-\uDFFF\uFFFE\uFFFF]/u.test(key))throw new Error(field.label+' 항목의 추가 키 이름을 확인해주세요.');additional.push([key,matched.has(key)?structuredClone(value[key]):readFields([field.additional],{item:value[key]},budget).item]);}
      entries.push([field.key,Object.fromEntries([...Object.entries(fixed),...additional])]);continue;
    }
    if(field.type==='array'&&(field.item||field.prefix)){
      if(!Array.isArray(value)||value.length<field.minItems||value.length>field.maxItems)throw new Error(field.label+' 항목의 개수 범위를 확인해주세요.');
      const values=value.map((item,index)=>{const schema=field.prefix?.[index]??field.item;if(!schema)throw new Error(field.label+' 항목의 허용 위치를 넘었습니다.');return readFields([schema],{item},budget).item;});
      const stable=item=>Array.isArray(item)?item.map(stable):object(item)?Object.fromEntries(Object.keys(item).sort().map(key=>[key,stable(item[key])])):item;
      if(field.uniqueItems&&new Set(values.map(item=>JSON.stringify(stable(item)))).size!==values.length)throw new Error(field.label+' 항목의 중복 값을 제거해주세요.');
      entries.push([field.key,values]);continue;
    }
    if(field.type==='string')valid=typeof value==='string'&&value.length<=10000&&[...value].length>=(field.minLength??0)&&[...value].length<=(field.maxLength??10000)&&(!field.choices||field.choices.some(choice=>choice.value===value))&&validFormat(field.format,value)&&(field.pattern===undefined||checkPattern(field.pattern,value,budget));
    else if(field.type==='boolean')valid=typeof value==='boolean';
    else if(field.type==='null')valid=false;
    else if(field.type==='array')valid=Array.isArray(value)&&value.length>=(field.minItems??0)&&value.length<=(field.maxItems??100)&&new Set(value).size===value.length&&value.every(item=>field.choices.some(choice=>choice.value===item));
    else valid=typeof value==='number'&&Number.isFinite(value)&&(field.type!=='integer'||Number.isSafeInteger(value))&&value>=(field.minimum??-Infinity)&&value<=(field.maximum??Infinity)&&(field.exclusiveMinimum===undefined||value>field.exclusiveMinimum)&&(field.exclusiveMaximum===undefined||value<field.exclusiveMaximum)&&(field.multipleOf===undefined||multipleOf(value,field.multipleOf));
    if(!valid)throw new Error(field.label+' 항목의 형식과 선택 범위를 확인해주세요.');entries.push([field.key,structuredClone(value)]);
  }
  return Object.fromEntries(entries);
}

module.exports={normalizeElicitation,elicitationContent};
