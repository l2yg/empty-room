const test=require('node:test');
const assert=require('node:assert/strict');
const {normalizeElicitation,elicitationContent}=require('../app/src/main/workspace-elicitation.cjs');

const form=source=>normalizeElicitation({serverName:'fixture',message:'untyped conditions',mode:'openai/form',requestedSchema:{type:'object',properties:{value:source},required:['value']}});
const accepts=(schema,values)=>{for(const value of values)assert.deepEqual(elicitationContent(schema,{value}),{value});};
const rejects=(schema,values)=>{for(const value of values)assert.throws(()=>elicitationContent(schema,{value}));};

test('untyped scalar conditions apply only to their actual JSON primitive',()=>{
  const schema=form({minLength:2,minimum:0});
  accepts(schema,['ab',0,1.5,true,false,null,[],{}]);
  rejects(schema,['a',-1]);
  const optional=normalizeElicitation({serverName:'fixture',message:'optional',mode:'openai/form',requestedSchema:{type:'object',properties:{value:{minLength:2}}}});
  assert.deepEqual(elicitationContent(optional,{}),{});
});

test('untyped object and array conditions retain unrelated value types and extra keys',()=>{
  const schema=form({properties:{name:{minLength:2}},required:['name'],items:{minimum:0},minItems:1});
  accepts(schema,[null,false,'text',0,{name:'ok',extra:true},{name:2},[0,'negative text'],[null]]);
  rejects(schema,[{}, {name:'a'}, [], [-1]]);
  const closed=form({properties:{name:true},additionalProperties:false});
  accepts(closed,[{name:null},[],false]);rejects(closed,[{other:true}]);
});

test('pattern child constraints do not infer a value type',()=>{
  const schema=form({type:'object',patternProperties:{'^key':{minLength:2}},additionalProperties:false});
  accepts(schema,[{key:'ok'},{key:0},{key:null},{key:[]}]);
  rejects(schema,[{key:'a'},{other:0}]);
});

test('untyped enums and common composition siblings preserve cross-type semantics',()=>{
  const choices=form({minLength:2,enum:['a','ab',1,null]});
  assert.deepEqual(choices.fields[0].choices.map(choice=>choice.value),['ab',1,null]);
  accepts(choices,['ab',1,null]);rejects(choices,['a',2]);
  const mixed=form({minLength:2,minimum:0,anyOf:[true],oneOf:[{type:'string'},{type:'number'},{type:'null'}]});
  accepts(mixed,['ab',0,null]);rejects(mixed,['a',-1,true,{}]);
  const operations=form({anyOf:[{type:'string'},{type:'number'}],oneOf:[{minimum:0},{type:'boolean'}]});
  accepts(operations,['text',0]);rejects(operations,[-1,true,null]);
});

test('untyped if and not do not turn irrelevant assertions into type restrictions',()=>{
  const conditional=form({if:{minimum:0},then:{minLength:2},else:{maximum:-2}});
  accepts(conditional,['ab',0,-2,null]);rejects(conditional,['a',-1]);
  const excluded=form({not:{minimum:0}});
  accepts(excluded,[-1]);rejects(excluded,[0,'text',null,false,[],{}]);
  for(const source of [{unknown:true},{minLength:-1},{minimum:'0'},{items:{unknown:true}}])assert.throws(()=>form(source));
});
