const test=require('node:test');
const assert=require('node:assert/strict');
const {normalizeElicitation,elicitationContent}=require('../app/src/main/workspace-elicitation.cjs');
const form=(value,extra={},mode='openai/form')=>normalizeElicitation({serverName:'fixture',message:'composition',mode,requestedSchema:{type:'object',properties:{value},required:['value'],...extra}});
test('anyOf accepts overlapping alternatives without coercion while oneOf rejects overlap',()=>{
  const variants=[{type:'number',minimum:0},{type:'integer'}],any=form({anyOf:variants}),one=form({oneOf:variants});
  for(const value of [0,1,1.5,-1])assert.deepEqual(elicitationContent(any,{value}),{value});
  for(const value of [1.5,-1])assert.deepEqual(elicitationContent(one,{value}),{value});
  for(const value of [0,1])assert.throws(()=>elicitationContent(one,{value}));
  for(const value of ['1',null,[],{}]){assert.throws(()=>elicitationContent(any,{value}));assert.throws(()=>elicitationContent(one,{value}));}
});
test('object alternatives preserve discriminator types and apply complete nested constraints',()=>{
  const variant=kind=>({type:'object',properties:{kind:{type:'string',const:kind},count:{type:'integer',minimum:1}},required:['kind','count']});
  const schema=form({oneOf:[variant('one'),variant('two')]});
  for(const value of [{kind:'one',count:1},{kind:'two',count:2}])assert.deepEqual(elicitationContent(schema,{value}),{value});
  for(const value of [{kind:'one',count:0},{kind:'other',count:1},{kind:'one',count:'1'},{kind:'one'},{}])assert.throws(()=>elicitationContent(schema,{value}));
});
test('references resolve inside alternatives and null overlap remains ambiguous',()=>{
  const schema=form({oneOf:[{$ref:'#/$defs/name'},{type:'null'}]},{$defs:{name:{type:'string',minLength:2}}});
  for(const value of ['ok',null])assert.deepEqual(elicitationContent(schema,{value}),{value});
  assert.throws(()=>elicitationContent(schema,{value:'x'}));
  const ambiguous=form({oneOf:[{type:['string','null']},{type:'null'}]});assert.throws(()=>elicitationContent(ambiguous,{value:null}));
});
test('legacy named string choices retain their input contract',()=>{
  const source={type:'string',oneOf:[{const:'one',title:'하나'},{const:'two',title:'둘'}]};
  for(const mode of ['form','openai/form']){const schema=form(source,{},mode);assert.equal(schema.fields[0].type,'string');assert.deepEqual(elicitationContent(schema,{value:'one'}),{value:'one'});assert.throws(()=>elicitationContent(schema,{value:'other'}));}
});
test('general array items use composition validation instead of string multi-selection',()=>{
  const item={anyOf:[{type:'integer',minimum:1},{type:'string',minLength:2}]},schema=form({type:'array',items:item,minItems:1,maxItems:3});
  assert.equal(schema.fields[0].item.type,'choice');
  for(const value of [[1,'ok'],['ok','ok'],[2]])assert.deepEqual(elicitationContent(schema,{value}),{value});
  for(const value of [[],[0],['x'],[false],[1,2,3,4]])assert.throws(()=>elicitationContent(schema,{value}));
  const one=form({type:'array',items:{oneOf:[{type:'number'},{type:'integer'}]}});
  assert.deepEqual(elicitationContent(one,{value:[1.5]}),{value:[1.5]});assert.throws(()=>elicitationContent(one,{value:[1]}));
});
test('legacy string multi-selection preserves its distinct metadata and uniqueness',()=>{
  for(const items of [{type:'string',enum:['one','two']},{anyOf:[{const:'one',title:'하나'},{const:'two',title:'둘'}]}]){
    const schema=form({type:'array',items,maxItems:2});assert.equal(schema.fields[0].item,undefined);assert.equal(schema.fields[0].choices.length,2);
    assert.deepEqual(elicitationContent(schema,{value:['one']}),{value:['one']});assert.throws(()=>elicitationContent(schema,{value:['one','one']}));
  }
  assert.throws(()=>form({type:'array',items:{type:'integer',anyOf:[{const:'one',title:'하나'}]}}));
});
test('root object alternatives preserve original content and enforce overlap across branches',()=>{
  const branch=kind=>({type:'object',title:kind,properties:{kind:{type:'string',const:kind},value:{type:'boolean'}},required:['kind','value']});
  const normalize=requestedSchema=>normalizeElicitation({serverName:'fixture',message:'root composition',mode:'openai/form',requestedSchema});
  const schema=normalize({type:'object',oneOf:[branch('one'),branch('two')]});
  for(const content of [{kind:'one',value:false},{kind:'two',value:true}])assert.deepEqual(elicitationContent(schema,content),content);
  for(const content of [{value:false},{kind:'other',value:false},{value:{kind:'one',value:false}},null,[]])assert.throws(()=>elicitationContent(schema,content));
  const overlapping={type:'object',properties:{enabled:{type:'boolean'}}};
  assert.throws(()=>elicitationContent(normalize({oneOf:[overlapping,overlapping]}),{enabled:false}));
  assert.deepEqual(elicitationContent(normalize({anyOf:[overlapping,overlapping]}),{enabled:false}),{enabled:false});
});
test('root composition resolves object references and rejects nonobject branches or ignored common constraints',()=>{
  const normalize=requestedSchema=>normalizeElicitation({serverName:'fixture',message:'root refs',mode:'openai/form',requestedSchema});
  const schema=normalize({$defs:{branch:{type:'object',required:['enabled'],additionalProperties:{type:'boolean'}}},anyOf:[{$ref:'#/$defs/branch'}]});
  assert.deepEqual(elicitationContent(schema,{enabled:false}),{enabled:false});
  const branch={type:'object',properties:{}};
  for(const source of [{oneOf:[{type:'string'}]},{type:'array',oneOf:[branch]},{oneOf:[branch],maxProperties:0},{oneOf:[branch],properties:{name:{type:'string'}}}])assert.throws(()=>normalize(source));
});
test('unsupported siblings malformed variants and expansion limits fail closed',()=>{
  for(const source of [{anyOf:[]},{anyOf:{}},{oneOf:[false]},{oneOf:[{type:'unknown'}]},{anyOf:[{type:'string'}],oneOf:[{type:'string'}]},{type:'string',anyOf:[{type:'string'}]},{oneOf:Array.from({length:11},()=>({type:'string'}))}])assert.throws(()=>form(source));
  assert.throws(()=>form({anyOf:[{type:'string'}]},{},'form'));
  assert.throws(()=>form({oneOf:[{$ref:'#/$defs/cycle'}]},{$defs:{cycle:{$ref:'#/$defs/cycle'}}}));
});
