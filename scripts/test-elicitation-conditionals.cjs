const test=require('node:test');
const assert=require('node:assert/strict');
const {normalizeElicitation,elicitationContent}=require('../app/src/main/workspace-elicitation.cjs');
const form=(value,extra={},mode='openai/form')=>normalizeElicitation({serverName:'fixture',message:'conditional input',mode,requestedSchema:{type:'object',properties:{value},required:['value'],...extra}});

test('if selects exactly one branch and positive bounds remain in force',()=>{
  const schema=form({type:'integer',minimum:-20,if:{minimum:0},then:{maximum:10},else:{minimum:-10}});
  for(const value of [-10,-1,0,10])assert.deepEqual(elicitationContent(schema,{value}),{value});
  for(const value of [-21,-11,11,1.5,'1',null])assert.throws(()=>elicitationContent(schema,{value}));
});

test('missing branches add no constraint while optional omission stays omitted',()=>{
  const positive=form({type:'integer',if:{minimum:0},then:{maximum:10}},{required:[]});
  assert.deepEqual(elicitationContent(positive,{}),{});
  for(const value of [-100,0,10])assert.deepEqual(elicitationContent(positive,{value}),{value});
  assert.throws(()=>elicitationContent(positive,{value:11}));
  const negative=form({type:'integer',if:{minimum:0},else:{minimum:-10}});
  for(const value of [-10,100])assert.deepEqual(elicitationContent(negative,{value}),{value});
  assert.throws(()=>elicitationContent(negative,{value:-11}));
});

test('references arrays and null conditions keep their original values',()=>{
  const schema=form({type:'array',items:{type:'integer',if:{$ref:'#/$defs/even'},then:{minimum:0},else:{maximum:-1}}},{$defs:{even:{type:'integer',multipleOf:2}}});
  assert.deepEqual(elicitationContent(schema,{value:[0,2,-1,-3]}),{value:[0,2,-1,-3]});
  for(const value of [[-2],[1]])assert.throws(()=>elicitationContent(schema,{value}));
  const nullable=form({type:['string','null'],if:{type:'null'},else:{type:'string',minLength:2}});
  assert.deepEqual(elicitationContent(nullable,{value:null}),{value:null});assert.deepEqual(elicitationContent(nullable,{value:'ok'}),{value:'ok'});assert.throws(()=>elicitationContent(nullable,{value:'x'}));
});

test('root object conditions return the object without internal field wrappers',()=>{
  const branch=limits=>({type:'object',properties:{count:{type:'integer',...limits}},required:['count'],additionalProperties:false});
  const schema=normalizeElicitation({serverName:'fixture',message:'root conditional',mode:'openai/form',requestedSchema:{...branch({}),if:branch({minimum:0}),then:branch({maximum:10}),else:branch({minimum:-10})}});
  for(const count of [-10,0,10])assert.deepEqual(elicitationContent(schema,{count}),{count});
  for(const count of [-11,11])assert.throws(()=>elicitationContent(schema,{count}));
});

test('unsupported conditions branch schemas and cyclic references fail closed',()=>{
  for(const value of [{type:'integer',if:null},{type:'integer',if:0,then:{maximum:1}},{type:'integer',if:{minimum:0},then:1},{type:'integer',then:{maximum:1}},{type:'object',properties:{},if:{required:[false]}}])assert.throws(()=>form(value));
  assert.throws(()=>form({type:'integer',if:{minimum:0},then:{maximum:1}},{},'form'));
  assert.throws(()=>form({type:'integer',if:{$ref:'#/$defs/cycle'}},{$defs:{cycle:{$ref:'#/$defs/cycle'}}}));
});

test('object partial conditions inspect only declared properties and key presence',()=>{
  const base={type:'object',properties:{enabled:{type:'boolean'},count:{type:'integer'},name:{type:'string'}},required:['enabled','count','name'],additionalProperties:false};
  const schema=form({...base,if:{properties:{enabled:{const:true}},required:['enabled']},then:{properties:{count:{minimum:1}}},else:{properties:{count:{maximum:0}}}});
  for(const value of [{enabled:true,count:1,name:'kept'},{enabled:false,count:0,name:'kept'}])assert.deepEqual(elicitationContent(schema,{value}),{value});
  for(const value of [{enabled:true,count:0,name:'kept'},{enabled:false,count:1,name:'kept'}])assert.throws(()=>elicitationContent(schema,{value}));
  const presence=form({type:'object',properties:{enabled:{type:'boolean'},name:{type:'string'}},additionalProperties:false,if:{required:['enabled']},then:{required:['name']}});
  assert.deepEqual(elicitationContent(presence,{value:{name:'kept'}}),{value:{name:'kept'}});
  assert.deepEqual(elicitationContent(presence,{value:{enabled:false,name:'kept'}}),{value:{enabled:false,name:'kept'}});
  assert.throws(()=>elicitationContent(presence,{value:{enabled:false}}));
});

test('partial nested object conditions retain fixed fields and enforce extra-key constraints',()=>{
  const schema=form({type:'object',properties:{nested:{type:'object',properties:{count:{type:'integer'},name:{type:'string'}},required:['count','name'],additionalProperties:false}},required:['nested'],additionalProperties:false,if:{properties:{nested:{properties:{count:{minimum:0}}}}},then:{properties:{nested:{required:['count'],minProperties:2}}}});
  const value={nested:{count:1,name:'retained'}};assert.deepEqual(elicitationContent(schema,{value}),{value});
  const closed=form({type:'object',properties:{allowed:{type:'boolean'},other:{type:'boolean'}},additionalProperties:false,if:{required:['allowed']},then:{properties:{allowed:{type:'boolean'}},additionalProperties:false}});
  assert.deepEqual(elicitationContent(closed,{value:{allowed:false}}),{value:{allowed:false}});
  assert.throws(()=>elicitationContent(closed,{value:{allowed:false,other:true}}));
});
