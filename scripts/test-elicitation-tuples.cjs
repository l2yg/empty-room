const test=require('node:test');
const assert=require('node:assert/strict');
const {normalizeElicitation,elicitationContent}=require('../app/src/main/workspace-elicitation.cjs');
const form=(source,extra={},mode='openai/form')=>normalizeElicitation({serverName:'fixture',message:'tuple',mode,requestedSchema:{type:'object',properties:{value:source},required:['value'],...extra}});
test('closed tuples validate positions without requiring absent prefix positions',()=>{
  const source={type:'array',prefixItems:[{type:'string',minLength:2},{type:'integer',minimum:1},{type:['boolean','null']}],items:false};
  const schema=form(source);
  for(const value of [[],['ok'],['ok',1],['ok',2,false],['ok',2,null]])assert.deepEqual(elicitationContent(schema,{value}),{value});
  for(const value of [['x'],[1,'ok'],['ok',0],['ok',1,'false'],['ok',1,false,4],null,{}])assert.throws(()=>elicitationContent(schema,{value}));
  assert.throws(()=>elicitationContent(form({...source,minItems:2}),{value:['ok']}));
});
test('tuple tails and local references keep nested validation and unique semantics',()=>{
  const schema=form({type:['array','null'],prefixItems:[{$ref:'#/$defs/name'}],items:{type:'object',properties:{enabled:{type:'boolean'}},required:['enabled']},maxItems:3,uniqueItems:true},{$defs:{name:{type:'string',minLength:2}}});
  for(const value of [null,[],['ok',{enabled:false}],['ok',{enabled:false},{enabled:true}]])assert.deepEqual(elicitationContent(schema,{value}),{value});
  for(const value of [['x'],['ok',{}],['ok',{enabled:0}],['ok',{enabled:true},{enabled:true}],['ok',{enabled:true},{enabled:false},{enabled:true}]])assert.throws(()=>elicitationContent(schema,{value}));
});
test('tuple union branches remain distinct from scalar alternatives',()=>{
  const schema=form({type:['array','boolean'],prefixItems:[{type:'integer'}],items:false});
  for(const value of [false,[],[1]])assert.deepEqual(elicitationContent(schema,{value}),{value});
  for(const value of [['1'],[1,2],1])assert.throws(()=>elicitationContent(schema,{value}));
});
test('twenty positions retain exact values without mutating source and reject a twenty-first item',()=>{
  const source={type:'array',prefixItems:Array.from({length:20},(_,index)=>({type:'integer',minimum:index,maximum:index})),items:false,minItems:20,maxItems:20};
  const original=structuredClone(source),schema=form(source),value=Array.from({length:20},(_,index)=>index);
  assert.deepEqual(elicitationContent(schema,{value}),{value});assert.deepEqual(source,original);
  assert.throws(()=>elicitationContent(schema,{value:value.slice(0,19)}));assert.throws(()=>elicitationContent(schema,{value:[...value,20]}));
  const changed=[...value];changed[19]=18;assert.throws(()=>elicitationContent(schema,{value:changed}));
});
test('unique tuples compare nested objects independently of property insertion order',()=>{
  const item={type:'object',properties:{a:{type:'integer'},b:{type:'string'}},required:['a','b']};
  const schema=form({type:'array',prefixItems:[item],items:item,uniqueItems:true});
  assert.throws(()=>elicitationContent(schema,{value:[{a:1,b:'x'},{b:'x',a:1}]}));
  assert.deepEqual(elicitationContent(schema,{value:[{a:1,b:'x'},{b:'y',a:1}]}),{value:[{a:1,b:'x'},{b:'y',a:1}]});
});
test('unbounded or malformed tuples fail closed and ordinary forms do not gain tuple support',()=>{
  const base={type:'array',prefixItems:[{type:'string'}],items:false};
  for(const source of [{...base,prefixItems:[]},{...base,prefixItems:{}},{...base,prefixItems:Array(21).fill({type:'string'})},{...base,items:undefined},{...base,items:true},{...base,minItems:2},{...base,maxItems:21},{...base,prefixItems:[false]},{...base,uniqueItems:1}])assert.throws(()=>form(source));
  assert.throws(()=>form(base,{},'form'));
  const definitions={cycle:{$ref:'#/$defs/cycle'}};
  assert.throws(()=>form({...base,prefixItems:[{$ref:'#/$defs/cycle'}]},{$defs:definitions}));
});
