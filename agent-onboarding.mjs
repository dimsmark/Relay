// Read-only onboarding. Commands are displayed for the user, never executed here.
import path from 'node:path';
import {statSync} from 'node:fs';
import {command,probe} from './agent-setup.mjs';

const sources={codex:'https://learn.chatgpt.com/docs/codex/cli',claude:'https://code.claude.com/docs/en/setup'};
// PowerShell treats typographic single quotes as delimiters too.
const quote=value=>"'"+value.replace(/['\u2018\u2019\u201a\u201b]/g,"$&$&")+"'";
export function agentGuide(agent,{resolve=command,platform=process.platform}={}){
  if(!Object.hasOwn(sources,agent))throw Error('Unknown agent.');
  const base={source:sources[agent],shell:platform==='win32'?'PowerShell':null,install:null,signin:null};
  if(platform!=='win32')return base;
  const bin=resolve(agent);
  // Quote every argument, including a shim's JS entry point. Never compose cmd.exe syntax.
  const args=agent==='codex'?['login']:['auth','login'];
  if(bin&&[bin.file,...bin.args].every(s=>typeof s==='string'&&!/[\x00-\x1f\x7f]/.test(s)))
    base.signin='& '+[bin.file,...bin.args,...args].map(quote).join(' ');
  base.install=agent==='codex'?'powershell -ExecutionPolicy ByPass -c "irm https://chatgpt.com/codex/install.ps1 | iex"':'irm https://claude.ai/install.ps1 | iex';
  return base;
}

function executable(file){
  if(!file||!path.isAbsolute(file)||!file.toLowerCase().endsWith('.exe'))return null;
  try{if(statSync(file).isFile())return {path:file,file,args:[]};}catch{}
  return null;
}
export function toolInventory({env=process.env,platform=process.platform,resolve=name=>command(name,{env,paths:{}}),file=executable}={}){
  const git=resolve('git');
  const powershell=resolve('pwsh')||resolve('powershell')||(env.SystemRoot?file(path.join(env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe')):null);
  // Do not mistake Windows' WSL bash.exe for Git Bash. Respect an explicit override.
  let bash=null;
  if(env.CLAUDE_CODE_GIT_BASH_PATH)bash=file(env.CLAUDE_CODE_GIT_BASH_PATH);
  else if(platform==='win32'){
    const roots=[git?.path?path.dirname(path.dirname(git.path)):null,
      env.ProgramFiles?path.join(env.ProgramFiles,'Git'):null,
      env['ProgramFiles(x86)']?path.join(env['ProgramFiles(x86)'],'Git'):null,
      env.LOCALAPPDATA?path.join(env.LOCALAPPDATA,'Programs','Git'):null].filter(Boolean);
    for(const root of roots){bash=file(path.join(root,'bin','bash.exe'));if(bash)break;}
  }
  return [
    {id:'powershell',label:'PowerShell',bin:powershell,args:['-NoLogo','-NoProfile','-NonInteractive','-Command','$PSVersionTable.PSVersion.ToString()'],pattern:/^\s*(\d+\.\d+(?:\.\d+){0,2})\s*$/m,help:'Used for the Windows setup commands below.'},
    {id:'git',label:'Git',bin:git,args:['--version'],pattern:/\bgit version (\d+\.\d+\.\d+(?:[.\w-]*))/i,help:'Needed for Relay’s Git workspaces and repository actions. Install Git for Windows, then restart Relay if PATH changed.'},
    {id:'git-bash',label:'Git Bash',bin:bash,args:['--version'],pattern:/\bGNU bash, version (\d+\.\d+\.\d+)/i,help:'Optional for current Claude Code on Windows; enables Bash tools. Detection does not verify Claude’s shell configuration.'},
  ];
}
export async function checkTools({inventory=toolInventory,run=probe,platform=process.platform}={}){
  if(platform!=='win32')return {supported:false,tools:[]};
  const tools=[];
  for(const tool of inventory()){
    let status='missing',version=null;
    if(tool.bin){
      const result=await run(tool.bin,tool.args);
      version=(result.stdout+'\n'+result.stderr).match(tool.pattern)?.[1]||null;
      status=result.timeout?'timeout':result.error||result.code!==0?'error':version?'available':'unknown';
      if(status!=='available')version=null;
    }
    tools.push({id:tool.id,label:tool.label,path:tool.bin?.path||null,status,version,help:tool.help});
  }
  return {supported:true,tools};
}
