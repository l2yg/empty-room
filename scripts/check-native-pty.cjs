const {spawnSync}=require('node:child_process');
const path=require('node:path');

// N-API prebuilds must run under the exact Electron shipped by the app.
const script=String.raw`
  const pty=require('node-pty');
  const windows=process.platform==='win32',marker='EMPTY_ROOM_NATIVE_PTY_OK';
  const command=windows?process.env.ComSpec:'/bin/sh';
  const args=windows?['/d','/q','/c','echo '+marker]:['-c','printf '+marker];
  let output='';
  const child=pty.spawn(command,args,{cwd:process.cwd(),cols:80,rows:24,env:process.env,useConpty:windows});
  const timer=setTimeout(()=>{child.kill();process.exit(1);},10000);
  child.onData(data=>output+=data);
  child.onExit(({exitCode})=>{clearTimeout(timer);const passed=exitCode===0&&output.includes(marker);console.log(JSON.stringify({nativePty:passed,electron:process.versions.electron,platform:process.platform,arch:process.arch}));process.exit(passed?0:1);});
`;
const result=spawnSync(require('electron'),['-e',script],{cwd:path.resolve(__dirname,'..'),env:{...process.env,ELECTRON_RUN_AS_NODE:'1'},encoding:'utf8',timeout:15000,windowsHide:true});
if(result.stdout)process.stdout.write(result.stdout);
if(result.stderr)process.stderr.write(result.stderr);
if(result.error)console.error(result.error.message);
process.exitCode=result.error?1:result.status??1;
