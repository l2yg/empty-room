const test=require('node:test');
const assert=require('node:assert/strict');
const {normalizeElicitation,elicitationContent}=require('../app/src/main/workspace-elicitation.cjs');
const form=(value,extra={})=>normalizeElicitation({serverName:'fixture',message:'boolean conditions',mode:'openai/form',requestedSchema:{type:'object',properties:{value},required:['value'],...extra}});

test('true false and empty exclusions preserve their exact logical meaning',()=>{
  for(const not of [true,{}]){const schema=form({type:'string',not});for(const value of ['', 'text'])assert.throws(()=>elicitationContent(schema,{value}));}
  const allowed=form({type:'string',not:false});assert.deepEqual(elicitationContent(allowed,{value:'kept'}),{value:'kept'});assert.throws(()=>elicitationContent(allowed,{value:1}));
});

test('boolean conditions select only the applicable branch',()=>{
  for(const condition of [true,{}]){
    const schema=form({type:'integer',if:condition,then:{minimum:1},else:false});
    assert.deepEqual(elicitationContent(schema,{value:1}),{value:1});assert.throws(()=>elicitationContent(schema,{value:0}));
  }
  const schema=form({type:'integer',if:false,then:false,else:{maximum:0}});
  assert.deepEqual(elicitationContent(schema,{value:0}),{value:0});assert.throws(()=>elicitationContent(schema,{value:1}));
});

test('boolean references retain false even when annotations are present',()=>{
  const schema=form({type:'integer',if:{$ref:'#/$defs/no',title:'never'},then:false,else:true},{$defs:{no:false}});
  assert.deepEqual(elicitationContent(schema,{value:0}),{value:0});
  const reject=form({type:'integer',not:{$ref:'#/$defs/yes'}},{$defs:{yes:true}});assert.throws(()=>elicitationContent(reject,{value:0}));
});

test('bounded input intersections and dependencies can use boolean predicates',()=>{
  const allowed=form({allOf:[true,{type:'integer'},{}]});assert.deepEqual(elicitationContent(allowed,{value:0}),{value:0});
  const rejected=form({type:'integer',allOf:[false]});assert.throws(()=>elicitationContent(rejected,{value:0}));
  const dependent=form({type:'object',properties:{flag:{type:'boolean'}},additionalProperties:false,dependentSchemas:{flag:false}});
  assert.deepEqual(elicitationContent(dependent,{value:{}}),{value:{}});assert.throws(()=>elicitationContent(dependent,{value:{flag:false}}));
});

test('boolean contains counts all or no positions while the root still needs an object schema',()=>{
  const all=form({type:'array',items:{type:'integer'},contains:true,minContains:2,maxContains:2});
  assert.deepEqual(elicitationContent(all,{value:[1,2]}),{value:[1,2]});assert.throws(()=>elicitationContent(all,{value:[1]}));
  const none=form({type:'array',items:{type:'integer'},contains:false,minContains:0});assert.deepEqual(elicitationContent(none,{value:[1,2]}),{value:[1,2]});
  assert.throws(()=>normalizeElicitation({serverName:'fixture',message:'root boolean',mode:'openai/form',requestedSchema:true}));
});
