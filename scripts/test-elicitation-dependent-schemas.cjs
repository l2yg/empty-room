const test=require('node:test');
const assert=require('node:assert/strict');
const {normalizeElicitation,elicitationContent}=require('../app/src/main/workspace-elicitation.cjs');
const form=(value,extra={})=>normalizeElicitation({serverName:'fixture',message:'dependent schemas',mode:'openai/form',requestedSchema:{type:'object',properties:{value},required:['value'],...extra}});

test('dependent schemas apply to the entire object when false or null trigger keys exist',()=>{
  const schema=form({type:'object',properties:{enabled:{type:['boolean','null']},name:{type:'string'},other:{type:'integer'}},additionalProperties:false,dependentSchemas:{enabled:{required:['name'],properties:{name:{minLength:2}}}}});
  for(const value of [{other:0},{enabled:false,name:'ok',other:1},{enabled:null,name:'ok'}])assert.deepEqual(elicitationContent(schema,{value}),{value});
  for(const value of [{enabled:false},{enabled:null,name:'x'}])assert.throws(()=>elicitationContent(schema,{value}));
});

test('dependent schema references retain unrelated fields and root response shape',()=>{
  const schema=normalizeElicitation({serverName:'fixture',message:'root dependent schemas',mode:'openai/form',requestedSchema:{$defs:{rule:{properties:{count:{minimum:1}},required:['count']}},type:'object',properties:{enabled:{type:'boolean'},count:{type:'integer'},name:{type:'string'}},additionalProperties:false,dependentSchemas:{enabled:{$ref:'#/$defs/rule'}}}});
  const value={enabled:false,count:1,name:'kept'};assert.deepEqual(elicitationContent(schema,value),value);
  assert.throws(()=>elicitationContent(schema,{enabled:false,count:0,name:'kept'}));
  assert.deepEqual(elicitationContent(schema,{count:0,name:'kept'}),{count:0,name:'kept'});
});

test('dependent chains check supplied keys without adding values or reversing dependencies',()=>{
  const schema=form({type:'object',properties:{a:{type:'boolean'},b:{type:'boolean'},c:{type:'boolean'}},additionalProperties:false,dependentSchemas:{a:{required:['b']},b:{required:['c']}}});
  const value={a:true,b:false,c:false};assert.deepEqual(elicitationContent(schema,{value}),{value});
  assert.deepEqual(elicitationContent(schema,{value:{c:false}}),{value:{c:false}});
  assert.throws(()=>elicitationContent(schema,{value:{a:true,b:false}}));
});

test('dependent schema names use own keys including prototype-like names',()=>{
  const properties=Object.fromEntries([['__proto__',{type:'boolean'}],['name',{type:'string'}]]),dependentSchemas=Object.fromEntries([['__proto__',{required:['name']}] ]);
  const schema=form({type:'object',properties,additionalProperties:false,dependentSchemas});
  assert.deepEqual(elicitationContent(schema,{value:{name:'kept'}}),{value:{name:'kept'}});
  assert.throws(()=>elicitationContent(schema,{value:Object.fromEntries([['__proto__',false]])}));
});

test('malformed dependency maps and unsupported branch schemas fail closed',()=>{
  for(const dependentSchemas of [null,[],{enabled:1},{enabled:null},{'':{required:['name']}},Object.fromEntries(Array.from({length:21},(_,index)=>['key'+index,{required:['name']}]))])assert.throws(()=>form({type:'object',properties:{name:{type:'string'}},dependentSchemas}));
  assert.throws(()=>form({type:'object',properties:{},dependentSchemas:{enabled:{$ref:'#/$defs/cycle'}}},{$defs:{cycle:{$ref:'#/$defs/cycle'}}}));
});
