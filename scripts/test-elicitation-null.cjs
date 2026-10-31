const test=require('node:test');
const assert=require('node:assert/strict');
const {normalizeElicitation,elicitationContent}=require('../app/src/main/workspace-elicitation.cjs');
const form=(properties,required=[],mode='openai/form')=>normalizeElicitation({serverName:'fixture',message:'null',mode,requestedSchema:{type:'object',properties,required}});
test('explicit null differs from omitted, empty and false and required still means present',()=>{
  const schema=form({name:{type:['string','null'],minLength:2},optional:{type:['boolean','null']},nothing:{type:'null'}},['name']);
  for(const content of [{name:null},{name:'ok',optional:false},{name:null,optional:null,nothing:null}])assert.deepEqual(elicitationContent(schema,content),content);
  for(const content of [{},{name:''},{name:false},{name:null,nothing:0},{name:null,nothing:'null'}])assert.throws(()=>elicitationContent(schema,content));
  assert.throws(()=>elicitationContent(form({name:{type:'string'}}),{name:null}));
});
test('nullable objects and array items retain non-null constraints and nested required fields',()=>{
  const schema=form({group:{type:['null','object'],properties:{count:{type:['integer','null'],minimum:1}},required:['count']},list:{type:['array','null'],minItems:1,items:{type:['string','null'],minLength:2}}});
  for(const content of [{group:null,list:null},{group:{count:null},list:[null,'ok']},{group:{count:1}}])assert.deepEqual(elicitationContent(schema,content),content);
  for(const content of [{group:{}},{group:{count:0}},{list:[]},{list:['']},{list:[false]}])assert.throws(()=>elicitationContent(schema,content));
});
test('unsupported unions, ambiguous enum nullability and legacy form changes fail closed',()=>{
  for(const source of [{type:[]},{type:['null','null']},{type:['bad','null']},{type:['string','null'],oneOf:[{const:'x',title:'X'}]}])assert.throws(()=>form({value:source}));
  assert.throws(()=>form({value:{type:['string','null']}},[],'form'));assert.throws(()=>form({value:{type:'null'}},[],'form'));
});
