const test=require('node:test');
const assert=require('node:assert/strict');
const {normalizeElicitation,elicitationContent}=require('../app/src/main/workspace-elicitation.cjs');
const form=(format,extra={},mode='openai/form')=>normalizeElicitation({serverName:'fixture',message:'string formats',mode,requestedSchema:{type:'object',properties:{value:{type:'string',format,...extra}},required:['value']}});

test('UUID format accepts plain hyphenated text and preserves case without accepting URNs',()=>{
  const schema=form('uuid');
  for(const value of ['f81d4fae-7dec-11d0-a765-00a0c91e6bf6','F81D4FAE-7DEC-11D0-A765-00A0C91E6BF6','00000000-0000-0000-0000-000000000000','ffffffff-ffff-ffff-ffff-ffffffffffff'])assert.deepEqual(elicitationContent(schema,{value}),{value});
  for(const value of ['', 'urn:uuid:f81d4fae-7dec-11d0-a765-00a0c91e6bf6','{f81d4fae-7dec-11d0-a765-00a0c91e6bf6}','f81d4fae7dec11d0a76500a0c91e6bf6','f81d4fae-7dec-11d0-a765-00a0c91e6bfg',' f81d4fae-7dec-11d0-a765-00a0c91e6bf6',null,0])assert.throws(()=>elicitationContent(schema,{value}));
});

test('hostname format checks labels and absolute trailing dots without resolving names',()=>{
  const schema=form('hostname'),long='a'.repeat(63)+'.'+'b'.repeat(63)+'.'+'c'.repeat(63)+'.'+'d'.repeat(61);
  for(const value of ['example.com','EXAMPLE.COM.','localhost','3com.example','xn--bcher-kva.example',long,long+'.'])assert.deepEqual(elicitationContent(schema,{value}),{value});
  for(const value of ['', '.', 'example..com','-example.com','example-.com','_service.example','example.com:443','https://example.com','bücher.example','a'.repeat(64)+'.example',long+'x','example.com..',' example.com','example.com\n'])assert.throws(()=>elicitationContent(schema,{value}));
});

test('IP formats retain exact address spelling and reject alternate address families and qualifiers',()=>{
  const ipv4=form('ipv4'),ipv6=form('ipv6');
  for(const value of ['0.0.0.0','127.0.0.1','192.0.2.1','255.255.255.255'])assert.deepEqual(elicitationContent(ipv4,{value}),{value});
  for(const value of ['::','::1','2001:DB8::1','2001:db8:0:0:0:0:0:1','::ffff:192.0.2.1'])assert.deepEqual(elicitationContent(ipv6,{value}),{value});
  for(const value of ['127.000.0.1','256.0.0.1','127.1','0x7f000001','192.0.2.1/24','192.0.2.1:80','::1',' 192.0.2.1'])assert.throws(()=>elicitationContent(ipv4,{value}));
  for(const value of ['192.0.2.1','[::1]','fe80::1%eth0','2001:db8::1/64','2001:::1','::ffff:192.000.2.1','::1 '])assert.throws(()=>elicitationContent(ipv6,{value}));
});

test('extended formats intersect enums and nullable constraints while ordinary form is unchanged',()=>{
  const schema=form('ipv4',{enum:['192.0.2.1','not-an-address']});assert.deepEqual(schema.fields[0].choices.map(choice=>choice.value),['192.0.2.1']);
  const nullable=form('uuid',{type:['string','null']});assert.deepEqual(elicitationContent(nullable,{value:null}),{value:null});
  assert.throws(()=>elicitationContent(form('hostname',{maxLength:3}),{value:'example.com'}));
  for(const format of ['uuid','hostname','ipv4','ipv6'])assert.throws(()=>form(format,{},'form'));
  assert.throws(()=>form('idn-hostname'));
});

test('JSON pointers preserve escaped tokens and distinguish strings from URI fragments',()=>{
  const schema=form('json-pointer');
  for(const value of ['', '/', '/items/0/name', '/a~1b/~0key', '/~01', '/한글/😀', '/a%20b', '/a#b', '/01', '/-'])assert.deepEqual(elicitationContent(schema,{value}),{value});
  for(const value of ['#', '#/items', 'items/0', '/~', '/~2', '/a~b', '/\ud800', 0, null])assert.throws(()=>elicitationContent(schema,{value}));
  assert.deepEqual(elicitationContent(form('json-pointer',{enum:['/valid','#/invalid']}),{value:'/valid'}),{value:'/valid'});
  assert.deepEqual(elicitationContent(form('json-pointer',{type:['string','null']}),{value:null}),{value:null});
  assert.throws(()=>elicitationContent(form('json-pointer',{maxLength:3}),{value:'/long'}));
  assert.throws(()=>form('json-pointer',{},'form'));
});

test('relative JSON pointers preserve arbitrary integer prefixes without numeric conversion',()=>{
  const schema=form('relative-json-pointer');
  for(const value of ['0','1','0#','12#','0/','1/items/0','2/한글/~0/~1','9007199254740993123456789/name','1/a#b','1/~01'])assert.deepEqual(elicitationContent(schema,{value}),{value});
  for(const value of ['', '/', '/items', '#', '#/items', '00', '01/name', '00#', '-1/name', '+1/name', '1.0/name', '1e2/name', '1#extra', '1#\n', '1/~2', '1/~', ' 1/name', '1/\ud800', null, 0])assert.throws(()=>elicitationContent(schema,{value}));
  assert.deepEqual(elicitationContent(form('relative-json-pointer',{type:['string','null']}),{value:null}),{value:null});
  assert.throws(()=>elicitationContent(form('relative-json-pointer',{maxLength:2}),{value:'1/name'}));
  assert.throws(()=>form('relative-json-pointer',{},'form'));
});

test('absolute and relative pointer formats compose without accepting the other syntax implicitly',()=>{
  const schema=normalizeElicitation({serverName:'fixture',message:'pointer alternatives',mode:'openai/form',requestedSchema:{type:'object',properties:{pointer:{oneOf:[{type:'string',format:'json-pointer'},{type:'string',format:'relative-json-pointer'}]}},required:['pointer']}});
  for(const pointer of ['', '/name', '0', '1/name', '0#'])assert.deepEqual(elicitationContent(schema,{pointer}),{pointer});
  assert.throws(()=>elicitationContent(schema,{pointer:'#/name'}));
});

test('time format validates full RFC3339 clocks without converting spelling or offsets',()=>{
  const schema=form('time');
  for(const value of ['00:00:00Z','23:59:59z','09:30:00+09:00','00:00:00-00:00','12:34:56.123456789+05:30','00:00:00+23:59','23:59:60Z','08:59:60+09:00','15:59:60-08:00','23:59:60.5Z'])assert.deepEqual(elicitationContent(schema,{value}),{value});
  for(const value of ['', '09:30', '09:30:00', '24:00:00Z', '00:60:00Z', '00:00:61Z', '00:00:60Z','23:59:60+01:00','09:30:00+24:00','09:30:00+00:60','09:30:00+0900','09:30:00.Z',' 09:30:00Z','09:30:00Z\n',null,0])assert.throws(()=>elicitationContent(schema,{value}));
  assert.deepEqual(elicitationContent(form('time',{type:['string','null']}),{value:null}),{value:null});
  assert.throws(()=>form('time',{},'form'));
});

test('duration format follows RFC3339 ABNF without normalizing units or large components',()=>{
  const schema=form('duration');
  for(const value of ['P0D','PT0S','P2W','P01D','P1Y2M3DT4H5M6S','P1Y2M','P1M2D','P1YT2H','P1DT12H','PT36H','PT1M2S','p1dt2h30m','P'+ '9'.repeat(500)+'D'])assert.deepEqual(elicitationContent(schema,{value}),{value});
  for(const value of ['', 'P','PT','P1YT','P1Y2D','PT1H2S','P1WT1H','P1Y2W','P0Y1W','P2D1Y','PT1D','P1D2H','P1D2T3H','PT0.5S','PT0,5S','-P1D','P-1D','P1e2D','P২D',' P1D','P1D ','P1D\n',null,0])assert.throws(()=>elicitationContent(schema,{value}));
  assert.deepEqual(elicitationContent(form('duration',{type:['string','null']}),{value:null}),{value:null});
  const selected=form('duration',{enum:['P1D','P1Y2D','PT1H2M']});assert.deepEqual(selected.fields[0].choices.map(choice=>choice.value),['P1D','PT1H2M']);
  assert.throws(()=>elicitationContent(form('duration',{maxLength:3}),{value:'P10D'}));assert.throws(()=>form('duration',{},'form'));
});

test('regex format validates Unicode ECMAScript syntax and retains the exact source',()=>{
  const schema=form('regex');
  for(const value of ['', 'a|b', '^[A-Z][0-9]+$', '(?:한글|😀)+', '\\p{Letter}+', '(?<name>a)\\k<name>', 'a{2,3}', '(a+)+$', '/literal/i'])assert.deepEqual(elicitationContent(schema,{value}),{value});
  for(const value of ['(', '[abc', '[z-a]', '*a', 'a)', '\\', 'a{3,2}', '\\u{110000}', 0, null])assert.throws(()=>elicitationContent(schema,{value}));
  assert.deepEqual(elicitationContent(form('regex',{type:['string','null']}),{value:null}),{value:null});
  const choices=form('regex',{enum:['a+','(']});assert.deepEqual(choices.fields[0].choices.map(choice=>choice.value),['a+']);
  assert.throws(()=>elicitationContent(form('regex',{maxLength:2}),{value:'abc'}));assert.throws(()=>form('regex',{},'form'));
});

test('regex format never evaluates a submitted expression against data',()=>{
  const schema=form('regex'),original=RegExp.prototype.exec,source='(a+)+$';let executed=false;
  RegExp.prototype.exec=function(...args){if(this.source===source){executed=true;throw new Error('submitted expression executed');}return original.apply(this,args);};
  try{assert.deepEqual(elicitationContent(schema,{value:source}),{value:source});assert.equal(executed,false);}finally{RegExp.prototype.exec=original;}
});

test('URI references retain relative syntax, encoded spelling and generic authority rules',()=>{
  const schema=form('uri-reference');
  for(const value of ['', '.', '..', '../items?view=all#details', '/items/0', '?view=all', '#details', '?', '#', '//example.com/path', 'https://example.com:443/a%2fb?x=1#part', 'urn:example:item', 'mailto:user@example.com', 'file:///path', '//[2001:db8::1]:80/', '//[v1.example:thing]/', '//user:password@example.com:/', '/%ED%95%9C%EA%B8%80', './a:b', '//', 'custom:'])assert.deepEqual(elicitationContent(schema,{value}),{value});
  for(const value of [' path', '/path ', '/path\n', '/한글', '/%0', '/%gg', '/a[b]', '?a[b]', '#a#b', '1scheme:value', '//[::1', '//[::1]junk', '//[not-an-ip]/', '//[fe80::1%25zone]/', '//2001:db8::1/', '//example.com:port/', '//a@b@example.com/', '/a\\b', '/<x>', null, 0])assert.throws(()=>elicitationContent(schema,{value}));
  assert.deepEqual(elicitationContent(form('uri-reference',{type:['string','null']}),{value:null}),{value:null});
  assert.throws(()=>elicitationContent(form('uri-reference',{maxLength:2}),{value:'/abc'}));assert.throws(()=>form('uri-reference',{},'form'));
  assert.throws(()=>elicitationContent(form('uri'),{value:'../items'}));
});

test('URI reference formats apply to enum intersections and composed values',()=>{
  const selected=form('uri-reference',{enum:['../items','/invalid space','https://example.com']});assert.deepEqual(selected.fields[0].choices.map(choice=>choice.value),['../items','https://example.com']);
  const schema=normalizeElicitation({serverName:'fixture',message:'URI reference constraints',mode:'openai/form',requestedSchema:{type:'object',properties:{ref:{allOf:[{type:'string',format:'uri-reference'},{minLength:1}]},refs:{type:'array',items:{type:'string',format:'uri-reference'},maxItems:2}},required:['ref','refs']}});
  const content={ref:'../items',refs:['?view=all','#part']};assert.deepEqual(elicitationContent(schema,content),content);
  assert.throws(()=>elicitationContent(schema,{...content,ref:''}));assert.throws(()=>elicitationContent(schema,{...content,refs:['/invalid space']}));
});

test('internationalized references preserve Unicode and distinguish absolute IRI requirements',()=>{
  const absolute=form('iri'),relative=form('iri-reference');
  for(const value of ['https://예시.한국/문서?검색=한글#요약','urn:예시:항목','https://example.com/😀','https://example.com/e\u0301','https://example.com/%ED%95%9C','https://[2001:db8::1]/문서']){assert.deepEqual(elicitationContent(absolute,{value}),{value});assert.deepEqual(elicitationContent(relative,{value}),{value});}
  for(const value of ['', '../문서', '//예시.한국/항목', '?검색=한글', '#요약']){assert.deepEqual(elicitationContent(relative,{value}),{value});assert.throws(()=>elicitationContent(absolute,{value}));}
  for(const value of ['스킴:항목','https://example.com/invalid space','https://example.com/%ＡF','https://example.com/%한글','https://[v1.한글]/','https://example.com/\ud800','https://example.com/\uFDD0','https://example.com/\uFFFE'])assert.throws(()=>elicitationContent(relative,{value}));
  assert.throws(()=>form('iri',{},'form'));assert.throws(()=>form('iri-reference',{},'form'));
});

test('IRI Unicode ranges allow private characters only in the query component',()=>{
  const schema=form('iri-reference');
  for(const point of [0xA0,0xD7FF,0xF900,0xFDCF,0xFDF0,0xFFEF,0x10000,0x1FFFD,0xDFFFD,0xE1000,0xEFFFD]){const value='/'+String.fromCodePoint(point);assert.deepEqual(elicitationContent(schema,{value}),{value});}
  for(const point of [0xE000,0xF8FF,0xF0000,0xFFFFD,0x100000,0x10FFFD]){
    const character=String.fromCodePoint(point),value='?q='+character;assert.deepEqual(elicitationContent(schema,{value}),{value});
    for(const other of ['/'+character,'#'+character,'//'+character+'/'])assert.throws(()=>elicitationContent(schema,{value:other}));
  }
  for(const point of [0x80,0x9F,0xD800,0xFDD0,0xFDEF,0xFFFE,0xFFFF,0x1FFFE,0xE0000,0xE0FFF,0xFFFFE,0x10FFFF])assert.throws(()=>elicitationContent(schema,{value:'?q='+String.fromCodePoint(point)}));
});

test('IRI formats retain enum, nullable and composed array constraints',()=>{
  const selected=form('iri',{enum:['https://예시.한국/문서','../문서']});assert.deepEqual(selected.fields[0].choices.map(choice=>choice.value),['https://예시.한국/문서']);
  assert.deepEqual(elicitationContent(form('iri-reference',{type:['string','null']}),{value:null}),{value:null});
  const schema=normalizeElicitation({serverName:'fixture',message:'IRI reference constraints',mode:'openai/form',requestedSchema:{type:'object',properties:{ref:{allOf:[{type:'string',format:'iri-reference'},{minLength:1}]},refs:{type:'array',items:{type:'string',format:'iri'},maxItems:2}},required:['ref','refs']}});
  const content={ref:'../문서',refs:['https://예시.한국/문서']};assert.deepEqual(elicitationContent(schema,content),content);
  assert.throws(()=>elicitationContent(schema,{...content,ref:''}));assert.throws(()=>elicitationContent(schema,{...content,refs:['../문서']}));
});

test('new string formats remain active in composed constraints and arrays',()=>{
  const schema=normalizeElicitation({serverName:'fixture',message:'composed formats',mode:'openai/form',requestedSchema:{type:'object',properties:{pointer:{allOf:[{type:'string',format:'json-pointer'},{minLength:1}]},clocks:{type:'array',items:{type:'string',format:'time'},maxItems:2}},required:['pointer','clocks']}});
  const value={pointer:'/a~1b',clocks:['09:30:00+09:00','00:00:00Z']};assert.deepEqual(elicitationContent(schema,value),value);
  assert.throws(()=>elicitationContent(schema,{...value,pointer:''}));assert.throws(()=>elicitationContent(schema,{...value,pointer:'#/a'}));assert.throws(()=>elicitationContent(schema,{...value,clocks:['09:30']}));
});

test('duration constraints remain active within conjunctions and array items',()=>{
  const schema=normalizeElicitation({serverName:'fixture',message:'duration constraints',mode:'openai/form',requestedSchema:{type:'object',properties:{period:{allOf:[{type:'string',format:'duration'},{maxLength:8}]},periods:{type:'array',items:{type:'string',format:'duration'},maxItems:2}},required:['period','periods']}});
  const content={period:'P1D',periods:['PT30M','P1Y2M']};assert.deepEqual(elicitationContent(schema,content),content);
  assert.throws(()=>elicitationContent(schema,{...content,period:'P1234567D'}));assert.throws(()=>elicitationContent(schema,{...content,periods:['P1Y2D']}));
});
