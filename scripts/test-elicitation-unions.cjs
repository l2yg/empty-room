const test=require('node:test');
const assert=require('node:assert/strict');
const {normalizeElicitation,elicitationContent}=require('../app/src/main/workspace-elicitation.cjs');
const form=source=>normalizeElicitation({serverName:'fixture',message:'union',mode:'openai/form',requestedSchema:{type:'object',properties:{value:source},required:['value']}});
test('union branches preserve actual JSON types and apply only relevant constraints',()=>{
  const schema=form({type:['string','number','boolean','null'],minLength:2,minimum:2});
  for(const value of ['ok',2,2.5,true,false,null])assert.deepEqual(elicitationContent(schema,{value}),{value});
  for(const value of ['',1,[],{},'x'])assert.throws(()=>elicitationContent(schema,{value}));assert.throws(()=>elicitationContent(schema,{}));
});
test('object and array union branches validate children and cannot accept other JSON shapes',()=>{
  const schema=form({type:['object','array'],properties:{name:{type:'string',minLength:2}},required:['name'],additionalProperties:false,items:{type:['string','integer'],minLength:2,minimum:1},minItems:1});
  for(const value of [{name:'ok'},['ok',1]])assert.deepEqual(elicitationContent(schema,{value}),{value});
  for(const value of [{name:'x'},{name:'ok',extra:1},{},[],['x'],[0],null,1])assert.throws(()=>elicitationContent(schema,{value}));
});
test('redundant numeric union validates all alternatives without coercion and malformed unions fail',()=>{
  const schema=form({type:['integer','number'],minimum:1});assert.deepEqual(elicitationContent(schema,{value:1.5}),{value:1.5});assert.throws(()=>elicitationContent(schema,{value:'2'}));
  for(const source of [{type:['string','string']},{type:['string','unknown']},{type:['boolean','number'],minLength:1},{type:['string','number'],oneOf:[]}])assert.throws(()=>form(source));
  assert.deepEqual(elicitationContent(form({type:['integer'],minimum:1}),{value:1}),{value:1});
});
