const {Script}=require('node:vm');
const {performance}=require('node:perf_hooks');

const syntax=new Script('new RegExp(source, "u"); true');
const matching=new Script('new RegExp(source, "u").test(input)');

function checkPattern(source,input,budget,syntaxOnly=false){
  const work=(budget.patternWork||={used:0}),remaining=Math.floor(250-work.used);
  if(remaining<1){budget.remaining=-1;throw new Error('정규식 조건의 전체 처리 시간 한도를 넘었습니다. 입력은 유지합니다.');}
  const started=performance.now();
  try{
    return (syntaxOnly?syntax:matching).runInNewContext({source,input},{timeout:Math.min(50,remaining),contextCodeGeneration:{strings:false,wasm:false},displayErrors:false});
  }catch{
    budget.remaining=-1;
    throw new Error('정규식 조건의 문법 또는 처리 시간 한도를 확인해주세요. 입력은 유지합니다.');
  }finally{work.used+=performance.now()-started;}
}

module.exports={checkPattern};
