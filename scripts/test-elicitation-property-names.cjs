const test=require('node:test');
const assert=require('node:assert/strict');
const {normalizeElicitation,elicitationContent}=require('../app/src/main/workspace-elicitation.cjs');
const root=(requestedSchema,mode='openai/form')=>normalizeElicitation({serverName:'fixture',message:'object property names',mode,requestedSchema});
const form=(value,extra={})=>root({type:'object',properties:{value},required:['value'],...extra});

test('property names constrain fixed and additional own keys without changing their values',()=>{
  const schema=form({type:'object',properties:{fixed:{type:'boolean'}},required:['fixed'],additionalProperties:true,propertyNames:{minLength:3,maxLength:8}});
  const value={fixed:false,extra:[0,null,false]};assert.deepEqual(elicitationContent(schema,{value}),{value});
  for(const name of ['xy','tooLongKey'])assert.throws(()=>elicitationContent(schema,{value:{fixed:false,[name]:null}}));
  const fixed=form({type:'object',properties:{x:{type:'boolean'}},propertyNames:{minLength:3}});
  assert.deepEqual(elicitationContent(fixed,{value:{}}),{value:{}});assert.throws(()=>elicitationContent(fixed,{value:{x:false}}));
});

test('boolean name schemas and root objects keep vacuous truth for an empty object',()=>{
  for(const propertyNames of [true,{}]){
    const schema=root({type:'object',properties:{},additionalProperties:true,propertyNames});
    assert.deepEqual(elicitationContent(schema,{value:null}),{value:null});
  }
  const none=root({type:'object',properties:{},additionalProperties:true,propertyNames:false});
  assert.deepEqual(elicitationContent(none,{}),{});assert.throws(()=>elicitationContent(none,{any:false}));
  const only=root({type:'object',additionalProperties:true,propertyNames:{const:'value'}});
  assert.deepEqual(elicitationContent(only,{value:{nested:[false,null]}}),{value:{nested:[false,null]}});
  assert.throws(()=>elicitationContent(only,{other:0}));
});

test('nullable and type unions apply name conditions only to their object branch',()=>{
  for(const type of [['object','null'],['object','string','null']]){
    const schema=form({type,properties:{},additionalProperties:true,propertyNames:{minLength:3}});
    for(const value of [null,{}, {abc:false}])assert.deepEqual(elicitationContent(schema,{value}),{value});
    assert.throws(()=>elicitationContent(schema,{value:{ab:false}}));
    if(type.includes('string'))assert.deepEqual(elicitationContent(schema,{value:'text'}),{value:'text'});
    else assert.throws(()=>elicitationContent(schema,{value:'text'}));
  }
});

test('name conditions work in partial object predicates and retain local references',()=>{
  const base={type:'object',properties:{},additionalProperties:true};
  const schema=form({...base,not:{propertyNames:{enum:['blocked']}}});
  for(const value of [{}, {blocked:false}])assert.throws(()=>elicitationContent(schema,{value}));
  const mixed={blocked:false,allowed:null};assert.deepEqual(elicitationContent(schema,{value:mixed}),{value:mixed});
  const referenced=form({...base,propertyNames:{$ref:'#/$defs/key'}},{$defs:{key:{type:'string',enum:['allowed','__proto__']}}});
  const value=JSON.parse('{"allowed":false,"__proto__":null}');assert.deepEqual(elicitationContent(referenced,{value}),{value});
  assert.throws(()=>elicitationContent(referenced,{value:{other:true}}));
});

test('invalid or unsupported name schemas are rejected and ordinary form stays restricted',()=>{
  for(const propertyNames of [null,[],1,{pattern:'(a+)+'},{$ref:'#/$defs/missing'}])assert.throws(()=>form({type:'object',properties:{},propertyNames}));
  assert.throws(()=>root({type:'object',properties:{name:{type:'string'}},propertyNames:{minLength:2}},'form'));
});
