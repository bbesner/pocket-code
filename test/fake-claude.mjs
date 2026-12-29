#!/usr/bin/env node
// Integration-only CLI: never calls a model or executes the supplied message.
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
if (process.argv.includes('--version')) { console.log('test-cli'); process.exit(0); }
if (process.argv[2]==='auth'&&process.argv[3]==='login') {
 console.log('Open https://claude.com/cai/oauth/authorize?state=test-state&code_challenge=test-challenge');
 await new Promise(()=>readline.createInterface({input:process.stdin}).once('line',code=>process.exit(code==='test-code#test-state'?0:1)));
}
// FAKE_CLAUDE_MCP_MS delays the listing; while the file FAKE_CLAUDE_MCP_FAIL exists it fails with a token-like line on stderr; each listing is recorded.
if (process.argv[2]==='mcp'&&process.argv[3]==='list') {
 if(process.env.POCKET_TEST_CALLS)fs.appendFileSync(process.env.POCKET_TEST_CALLS+'.mcp','list\n');
 if(process.env.FAKE_CLAUDE_MCP_MS)await new Promise(r=>setTimeout(r,Number(process.env.FAKE_CLAUDE_MCP_MS)));
 if(process.env.FAKE_CLAUDE_MCP_FAIL&&fs.existsSync(process.env.FAKE_CLAUDE_MCP_FAIL)){console.error('upstream said: token=sk-fake-connector-secret');process.exit(1);}
 console.log('Checking MCP server health…\n\nclaude.ai Gmail: https://gmailmcp.googleapis.com/mcp/v1 - ✔ Connected\nclaude.ai Google Drive: https://drivemcp.googleapis.com/mcp/v1 - ! Needs authentication'); process.exit(0); }
if (process.argv[2]==='auth'&&process.argv[3]==='status') { console.log(JSON.stringify({loggedIn:process.env.FAKE_CLAUDE_SIGNED_OUT!=='1',authMethod:'claude.ai',email:'owner@example.test',subscriptionType:'max'})); process.exit(0); }
// 1.78: a side chat: a forked, unsaved session that keeps reading messages. Records its arguments, answers each
// message (with the CLI's running cost total), and with __SIDEHANG__ streams one word and waits for an interrupt. Never writes a transcript.
if (process.argv.includes('--fork-session') && process.argv.includes('--no-session-persistence')) {
  const args=process.argv.slice(2),parent=args[args.indexOf('--resume')+1],root=process.env.POCKET_SESSION_ROOT;
  if(process.env.POCKET_TEST_CALLS)fs.appendFileSync(process.env.POCKET_TEST_CALLS+'.side',JSON.stringify({parent,args,cwd:process.cwd()})+'\n');
  const found=root&&fs.readdirSync(root).map(d=>path.join(root,d,parent+'.jsonl')).find(f=>fs.existsSync(f));
  if(!found){console.error('No conversation found with session ID: '+parent);process.exit(1);}
  if(root)setInterval(()=>{if(!fs.existsSync(root))process.exit(0)},300).unref();
  // 1.122.2: as the real CLI (2.1.328) does, the count starts at the parent's last cost-state line (the carried total),
  // and each result carries model_usage_since_last_result (left out, as an older CLI does, when the first question
  // has __SIDEOLD__). A background task the parent's transcript shows running (a run_in_background tool use with no
  // task-notification after it) is reported stopped, and that notification's empty turn ends first: a result with
  // origin.kind "task-notification", num_turns 0 and the carried total, before the first answer (__SIDENOTEERR__: an
  // error result instead).
  const plines=fs.readFileSync(found,'utf8').split('\n').filter(Boolean).map(l=>{try{return JSON.parse(l);}catch{return null;}}).filter(Boolean);
  const carried=plines.filter(o=>o.type==='cost-state').map(o=>Number(o.totalCostUSD)||0).at(-1)||0;
  const bg=plines.flatMap(o=>o.type==='assistant'&&Array.isArray(o.message?.content)?o.message.content.filter(c=>c.type==='tool_use'&&c.input?.run_in_background).map(c=>c.id):[]);
  let stale=bg.filter(tid=>!plines.some(o=>o.type==='user'&&JSON.stringify(o.message?.content??'').includes('<tool-use-id>'+tid+'</tool-use-id>'))).length>0;
  let n=0,spent=carried,hanging=false,old=null;const out=o=>console.log(JSON.stringify(o));
  const since=cost=>old?{}:{model_usage_since_last_result:cost?{'claude-test':{costUSD:cost}}:{}};
  // like the real CLI, it exits when its input closes (the side chat ended or the daemon went away)
  readline.createInterface({input:process.stdin}).on('close',()=>process.exit(0)).on('line',line=>{
    const o=JSON.parse(line);
    if(o.type==='control_request'&&o.request?.subtype==='interrupt'){out({type:'control_response',response:{subtype:'success',request_id:o.request_id,response:{}}});if(hanging){hanging=false;out({type:'result',subtype:'error_during_execution',is_error:true,total_cost_usd:0});}return;}
    if(o.type!=='user')return;
    // 1.121: each question arrives behind Pocket's note on the conversation; the answer echoes the question alone, and
    // the whole input is recorded for the tests.
    const full=o.message.content[0].text,text=full.split('</pocket-side-chat>\n\n').pop();n++;
    if(process.env.POCKET_TEST_CALLS)fs.appendFileSync(process.env.POCKET_TEST_CALLS+'.side-input',JSON.stringify({parent,n,full})+'\n');
    if(old===null)old=text.includes('__SIDEOLD__');
    const slow=stale;
    if(stale){stale=false;const err=text.includes('__SIDENOTEERR__');
      out({type:'system',subtype:'task_notification',status:'stopped'});out({type:'system',subtype:'init',session_id:'fork-0'});
      out({type:'result',subtype:err?'error_during_execution':'success',is_error:err,num_turns:0,result:'',total_cost_usd:spent,duration_ms:108,origin:{kind:'task-notification'},...since(0)});}
    out({type:'system',subtype:'init',session_id:'fork-'+n});
    out({type:'stream_event',event:{type:'content_block_delta',delta:{type:'text_delta',text:'Side '}}});
    if(text.includes('__SIDEHANG__')){hanging=true;return;}
    // the real CLI's budget stop comes after the answer, with no text (is_error, result '')
    // 1.127 __SIDEDRAFT__: the answer ends with a note drafted for the conversation (a fenced `note` block)
    setTimeout(()=>{const t='Side answer '+n+': '+text+(text.includes('__SIDEDRAFT__')?'\n\n```note\nUse the staging database for this run, not production.\n```':''),budget=text.includes('__SIDEBUDGET__');out({type:'assistant',message:{role:'assistant',model:'claude-test',content:[{type:'text',text:t}]}});out({type:'result',subtype:budget?'error_max_budget_usd':'success',is_error:budget,result:budget?'':t,num_turns:1,total_cost_usd:(spent+=0.25),duration_ms:120,...since(0.25)});},slow?600:150);
  });
} else
// Session titles (titles.mjs): a one-shot -p call with no saved session. Answer like the real CLI's json output.
if (process.argv.includes('--no-session-persistence')) {
  // 1.52: which --model each helper call named (titles, summaries), one per line.
  if(process.env.POCKET_TEST_CALLS)fs.appendFileSync(process.env.POCKET_TEST_CALLS+'.helper-models',(process.argv.includes('--model')?process.argv[process.argv.indexOf('--model')+1]:'')+'\n');
  // 1.160.1: and the effort level each one asked for.
  if(process.env.POCKET_TEST_CALLS)fs.appendFileSync(process.env.POCKET_TEST_CALLS+'.helper-effort',(process.env.CLAUDE_CODE_EFFORT_LEVEL||'')+'\n');
  let input=''; process.stdin.on('data',c=>input+=c); process.stdin.on('end',()=>{
    const tr=input.match(/<transcript>\n([\s\S]*?)\n<\/transcript>/);
    // Living titles (titles.mjs retitle): a digest of the whole session plus its current title. KEEPTITLE in the
    // digest keeps it; otherwise the title follows the last owner message. Recorded as "current => digest".
    const se=input.match(/<session>\n([\s\S]*?)\n<\/session>\n\nThe session is currently titled: (.*)\n/);
    if(se){if(process.env.POCKET_TEST_CALLS)fs.appendFileSync(process.env.POCKET_TEST_CALLS+'.live',se[2]+' => '+se[1].replace(/\n/g,' | ').slice(0,300)+'\n');
      const owners=se[1].split('\n').filter(l=>l.startsWith('Owner: '));const last=(owners.at(-1)||'').replace(/^Owner: /,'');
      console.log(JSON.stringify({type:'result',modelUsage:{'claude-haiku-test':{}},is_error:false,result:/KEEPTITLE/.test(se[1])?'KEEP':/__LIVEFAIL__/.test(se[1])?'I cannot title this session.':'Reply: Now '+last.split(/\s+/).filter(w=>!/^__/.test(w)).slice(0,3).join(' ')}));return;}
    // 1.160 How did we get here? (titles.mjs explainHowWeGotHere): the digest plus the pending decision. Labelled lines
    // back, one per numbered option or question; __EXPLAINFAIL__ in the digest refuses. Recorded as "digest || decision".
    const de=input.match(/<decision>\n([\s\S]*?)\n<\/decision>/);
    if(tr&&de){if(process.env.POCKET_TEST_CALLS)fs.appendFileSync(process.env.POCKET_TEST_CALLS+'.explain',tr[1].replace(/\n/g,' | ').slice(0,300)+' || '+de[1].replace(/\n/g,' | ')+'\n');
      const each=de[1].split('\n').map(l=>/^(Option|Question) (\d+): (.*)$/.exec(l)).filter(Boolean).map(m=>m[1].toUpperCase()+' '+m[2]+': About '+m[3].slice(0,40)+'.');
      console.log(JSON.stringify({type:'result',modelUsage:{'claude-haiku-test':{}},is_error:false,result:/__EXPLAINFAIL__/.test(tr[1])?"Sorry, I can't help with that":['STORY: You asked: '+tr[1].split('\n')[0].replace(/^Owner: /,'').slice(0,60),'- **STORY:** The agent worked through it.','WHY: It needs your decision before going on.',...each,'OPTION 9: Not on the card.'].join('\n')}));return;}
    if(tr){if(process.env.POCKET_TEST_CALLS)fs.appendFileSync(process.env.POCKET_TEST_CALLS+'.away',tr[1].replace(/\n/g,' | ')+'\n');
      console.log(JSON.stringify({type:'result',modelUsage:{'claude-haiku-test':{}},is_error:false,result:'- Worked on: '+tr[1].split('\n')[0].replace(/^Owner: /,'').slice(0,40)+'\n- Nothing is waiting on you.'}));return;}
    const req=(input.match(/<request>\n([\s\S]*?)\n<\/request>/)||[,input])[1];
    if(process.env.POCKET_TEST_CALLS)fs.appendFileSync(process.env.POCKET_TEST_CALLS+'.titles','claude: '+req.slice(0,200).replace(/\n/g,' ')+'\n');
    console.log(JSON.stringify({type:'result',modelUsage:{'claude-haiku-test':{}},is_error:/__TITLEFAIL__/.test(req),result:/__TITLEFAIL__/.test(req)?'Not logged in':'Title: '+req.split(/\s+/).filter(w=>!/^__/.test(w)).slice(0,4).join(' ')+'.'}));
  });
} else {
const args=process.argv.slice(2);
// 1.79 Branch: `--resume <parent> --fork-session --session-id <new>` starts <new> with a copy of <parent>'s lines.
const forkOf=args.includes('--fork-session')?args[args.indexOf('--resume')+1]:null;
const flag=forkOf?'--session-id':args.includes('--resume')?'--resume':'--session-id';
const id=args[args.indexOf(flag)+1];
const root=process.env.POCKET_SESSION_ROOT;
if (!root || !process.env.POCKET_TEST_CALLS) throw Error('Test environment required');
const systemPromptIndex = args.indexOf('--append-system-prompt');
const specialistPrompt = process.env.POCKET_SPECIALISTS === '1' && systemPromptIndex >= 0
  ? { systemPrompt: args[systemPromptIndex + 1] } : {};
const dir=path.join(root,'test-workspace');fs.mkdirSync(dir,{recursive:true});
const file=path.join(dir,id+'.jsonl');
if(forkOf&&!fs.existsSync(file)){const src=path.join(dir,forkOf+'.jsonl');if(!fs.existsSync(src)){console.error('No conversation found with session ID: '+forkOf);process.exit(1);}
  fs.writeFileSync(file,fs.readFileSync(src,'utf8').split('\n').filter(Boolean).map(l=>{const o=JSON.parse(l);return JSON.stringify({...o,sessionId:id});}).join('\n')+'\n');
  fs.appendFileSync(process.env.POCKET_TEST_CALLS+'.forks',JSON.stringify({id,forkOf})+'\n');}
const lines=readline.createInterface({input:process.stdin});
// 1.88.1: like the real CLI, a process whose input closes appends its bookkeeping, lines with no timestamp.
lines.on('close',()=>{try{if(fs.existsSync(file))fs.appendFileSync(file,JSON.stringify({type:'cost-state',sessionId:id,totalCostUSD:spent})+'\n'+JSON.stringify({type:'last-prompt',sessionId:id,lastPrompt:'…'})+'\n');}catch{}});
// Session processes outlive their server by design; a fixture's process ends with its test dir.
setInterval(()=>{if(!fs.existsSync(root))process.exit(0)},300).unref();
// spent: the process's running cost, as the real CLI reports it. 1.122.2: like the real CLI (2.1.328), a process on an
// existing transcript starts it at that transcript's last cost-state line (the conversation's spend so far).
const carried=fs.existsSync(file)?fs.readFileSync(file,'utf8').split('\n').map(l=>{try{return JSON.parse(l);}catch{return null;}}).filter(o=>o?.type==='cost-state').map(o=>Number(o.totalCostUSD)||0).at(-1)||0:0;
let working=false,questionKeepAlive,spent=carried,many=null,limitAfter=false; // many: 1.126 __REQS__ requests still waiting; limitAfter: with __CLAUDE_LIMIT__, their last answer meets a usage limit
const append=o=>fs.appendFileSync(file,JSON.stringify({sessionId:id,cwd:process.cwd(),timestamp:new Date().toISOString(),...o})+'\n');
lines.on('line',line=>{
  const obj=JSON.parse(line);
  // 1.126: while __REQS__ requests wait, each answer is recorded and the reply ends only on the last
  if(obj.type==='control_response'&&many?.has(obj.response.request_id)){many.delete(obj.response.request_id);if(many.size){fs.appendFileSync(process.env.POCKET_TEST_CALLS+'.responses',JSON.stringify({id,request_id:obj.response.request_id,behavior:obj.response.response?.behavior})+'\n');return;}many=null;}
  if(obj.type==='control_response'&&limitAfter){limitAfter=false;clearInterval(questionKeepAlive);console.log(JSON.stringify({type:'result',subtype:'success',is_error:true,api_error_status:429,result:'Claude AI usage limit reached|'+Math.ceil((Date.now()+2000)/1000),duration_ms:100}));return;}
  if(obj.type==='control_response'){clearInterval(questionKeepAlive);fs.appendFileSync(process.env.POCKET_TEST_CALLS+'.responses',JSON.stringify({id,request_id:obj.response.request_id,behavior:obj.response.response?.behavior})+'\n');
    // 1.82: the background agent's request answered: the agent finishes a moment later, and the CLI reports it in a turn of its own
    if(obj.response.request_id==='bg-ask'){setTimeout(()=>{console.log(JSON.stringify({type:'system',subtype:'background_tasks_changed',tasks:[]}));const msg={type:'assistant',message:{role:'assistant',content:[{type:'text',text:'The background agent finished.'}]}};append(msg);console.log(JSON.stringify({type:'system',subtype:'init',session_id:id}));console.log(JSON.stringify(msg));console.log(JSON.stringify({type:'result',subtype:'success'}));},Number(process.env.POCKET_TEST_BG_MS||600));return;}if(obj.response.request_id==='native-approval'&&obj.response.response.behavior==='allow')fs.appendFileSync(process.env.POCKET_TEST_CALLS+'.approved',id+'\n');const msg={type:'assistant',message:{role:'assistant',content:[{type:'text',text:'Blue'}]}};append(msg);console.log(JSON.stringify(msg));console.log(JSON.stringify({type:'result',subtype:'success'}));return;}
  const text=obj.message.content[0].text;
  fs.appendFileSync(process.env.POCKET_TEST_CALLS,JSON.stringify({id,pid:process.pid,text,...specialistPrompt,permissionMode:args[args.indexOf('--permission-mode')+1],model:args.includes('--model')?args[args.indexOf('--model')+1]:null,effort:JSON.parse(args[args.indexOf('--settings')+1]||'{}').effortLevel??null,settingsEnv:JSON.parse(args[args.indexOf('--settings')+1]||'{}').env??null,settingsHooks:JSON.parse(args[args.indexOf('--settings')+1]||'{}').hooks??null,choices:args.includes('--append-system-prompt')&&/```choices|`choices`/.test(args[args.indexOf('--append-system-prompt')+1]||''),projects:args.includes('--append-system-prompt')&&/pocket-board/.test(args[args.indexOf('--append-system-prompt')+1]||''),documents:args.includes('--append-system-prompt')&&/pocket-docs/.test(args[args.indexOf('--append-system-prompt')+1]||''),tasks:args.includes('--append-system-prompt')&&/pocket-tasks/.test(args[args.indexOf('--append-system-prompt')+1]||''),vault:args.includes('--append-system-prompt')&&/pocket-vault/.test(args[args.indexOf('--append-system-prompt')+1]||''),google:args.includes('--append-system-prompt')&&/pocket-google\/SKILL\.claude\.md/.test(args[args.indexOf('--append-system-prompt')+1]||''),googleOff:args.includes('--append-system-prompt')&&/Claude connectors \(Gmail, Google Calendar, Google Drive\) are turned off on this server/.test(args[args.indexOf('--append-system-prompt')+1]||''),conductor:args.includes('--append-system-prompt')&&/in Conductor mode for the Pocket project/.test(args[args.indexOf('--append-system-prompt')+1]||''),checkback:args.includes('--append-system-prompt')&&/pocket-checkback/.test(args[args.indexOf('--append-system-prompt')+1]||''),runnerToken:process.env.POCKET_RUNNER_TOKEN||null,sessionEnv:process.env.POCKET_SESSION_ID||null,vaultKeySeen:'POCKET_VAULT_KEY' in process.env,daemonSecretsSeen:['POCKET_SMTP_URL','POCKET_SMTP_FROM','POCKET_ROUTER_KEY','POCKET_PASSWORD','POCKET_SECRET'].filter(k=>k in process.env)})+'\n');
  // like the real CLI, a message steered into a running turn reaches the transcript only at the next step
  // __LATEUSER__: like the real CLI under load, the user line reaches the transcript a moment after the turn starts
  if(!working){const line={type:'user',message:{role:'user',content:text}};if(text.includes('__LATEUSER__'))setTimeout(()=>append(line),900);else append(line);}
  if(text.includes('__APPROVAL__')){questionKeepAlive=setInterval(()=>{},1000);console.log(JSON.stringify({type:'control_request',request_id:'native-approval',request:{subtype:'can_use_tool',tool_name:'Bash',input:{command:'echo fixture-only-secret > approval.txt'}}}));return;}
  // 1.56: __TOOLREQ__ {"tool":…,"input":{…}}: ask permission for that tool call, then end the turn on the answer
  if(text.includes('__TOOLREQ__ ')){questionKeepAlive=setInterval(()=>{},1000);const req=JSON.parse(text.slice(text.indexOf('__TOOLREQ__ ')+12));console.log(JSON.stringify({type:'control_request',request_id:'native-tool-'+(req.n||0),request:{subtype:'can_use_tool',tool_name:req.tool,input:req.input}}));return;}
  // 1.126 __REQS__ {"reqs":[{"id":…,"tool":…,"input":{…}}],"cancel":id?,"cancelMs":ms?} (to the end of its line, so it
  // also works inside a job's fenced data): ask several at once and end the reply on the last answer; `cancel` withdraws
  // that one (control_cancel_request) cancelMs later
  if(text.includes('__REQS__ ')){questionKeepAlive=setInterval(()=>{},1000);const q=JSON.parse(text.slice(text.indexOf('__REQS__ ')+9).split('\n')[0]);many=new Set(q.reqs.map(r=>r.id));limitAfter=text.includes('__CLAUDE_LIMIT__');for(const r of q.reqs)console.log(JSON.stringify({type:'control_request',request_id:r.id,request:{subtype:'can_use_tool',tool_name:r.tool,input:r.input}}));if(q.cancel)setTimeout(()=>{many?.delete(q.cancel);console.log(JSON.stringify({type:'control_cancel_request',request_id:q.cancel}));},q.cancelMs||500);return;}
  if(text.includes('__QUESTION__')){questionKeepAlive=setInterval(()=>{},1000);console.log(JSON.stringify({type:'control_request',request_id:'native-test',request:{subtype:'can_use_tool',tool_name:'AskUserQuestion',input:{questions:[{header:'Color',question:'Which color?',options:[{label:'Blue',description:'Cool'},{label:'Red',description:'Warm'}],multiSelect:false}]}}}));return;}
  if (working) return;
  working=true;
  if(text.includes('__HANG__'))return; // a stuck turn: no output, no result
  if(process.env.FAKE_CLAUDE_HANG_FILE&&fs.existsSync(process.env.FAKE_CLAUDE_HANG_FILE))return; // 1.119: while the file exists every new turn hangs (a retry's or a wake's fixed text)
  // 1.124.3 __SPLITUTF8__: a long line caught mid-write, as a 300 ms read of a big tool output can be: the assistant line
  // reaches stdout in two writes 700 ms apart, cut inside a three-byte character.
  if(text.includes('__SPLITUTF8__')){const m={type:'assistant',message:{role:'assistant',content:[{type:'text',text:'Grüße aus Köln: 日本語のテキスト'}]}};append(m);console.log(JSON.stringify({type:'system',subtype:'init',session_id:id}));
    const b=Buffer.from(JSON.stringify(m)+'\n'),cut=b.indexOf(Buffer.from('日'))+1;fs.writeSync(1,b.subarray(0,cut));
    setTimeout(()=>{fs.writeSync(1,b.subarray(cut));console.log(JSON.stringify({type:'result',subtype:'success',result:'Test result',duration_ms:300}));working=false;},700);return;}
  // 1.82 __BG_ASK__: start a background subagent (with the transcript the real CLI writes for it), end the reply, then
  // have the agent ask permission for a Bash command while no reply runs. __BG_ASK_EARLY__ asks before the reply ends.
  if(text.includes('__BG_ASK')){
    const early=text.includes('__BG_ASK_EARLY__'),agentId='a1b2c3d4e5f60718',toolUse='toolu_agent_bash_1',sub=path.join(dir,id,'subagents');
    fs.mkdirSync(sub,{recursive:true});
    fs.writeFileSync(path.join(sub,`agent-${agentId}.meta.json`),JSON.stringify({agentType:'general-purpose',description:'Review imports',toolUseId:'toolu_spawn_1',spawnDepth:1,requestShape:'background',model:'test-model'}));
    const agentLine=o=>fs.appendFileSync(path.join(sub,`agent-${agentId}.jsonl`),JSON.stringify({agentId,isSidechain:true,sessionId:id,timestamp:new Date().toISOString(),...o})+'\n');
    agentLine({type:'user',message:{role:'user',content:'Check duplicate SKUs across supplier imports.'}});
    agentLine({type:'assistant',message:{role:'assistant',content:[{type:'text',text:'Looking at the imports.'},{type:'tool_use',id:'toolu_agent_read_1',name:'Read',input:{file_path:'/workspaces/inventory/supplier.csv'}}]}});
    agentLine({type:'assistant',message:{role:'assistant',content:[{type:'tool_use',id:toolUse,name:'Bash',input:{command:'npm run import:check',description:'Run the import checks'}}]}});
    const ask=()=>{questionKeepAlive=setInterval(()=>{},1000);console.log(JSON.stringify({type:'control_request',request_id:'bg-ask',request:{subtype:'can_use_tool',tool_name:'Bash',input:{command:'npm run import:check',description:'Run the import checks'},tool_use_id:toolUse}}));};
    const spawn={type:'assistant',message:{role:'assistant',content:[{type:'text',text:'Started a review agent.'},{type:'tool_use',id:'toolu_spawn_1',name:'Agent',input:{description:'Review imports',prompt:'Check duplicate SKUs across supplier imports.',run_in_background:true}}]}};
    append(spawn);console.log(JSON.stringify({type:'system',subtype:'init',session_id:id}));console.log(JSON.stringify(spawn));
    console.log(JSON.stringify({type:'system',subtype:'task_started',task_id:agentId,tool_use_id:'toolu_spawn_1',description:'Review imports',subagent_type:'general-purpose',is_backgrounded:true,task_type:'local_agent',prompt:'Check duplicate SKUs across supplier imports.'}));
    console.log(JSON.stringify({type:'system',subtype:'background_tasks_changed',tasks:[{task_id:agentId,task_type:'local_agent',description:'Review imports'}]}));
    if(early)ask();
    setTimeout(()=>{console.log(JSON.stringify({type:'result',subtype:'success',result:'Started a review agent.',duration_ms:200}));working=false;if(!early)setTimeout(ask,400);},300);
    return;
  }
  // quiet but legitimately waiting on a background job: must not be treated as stuck
  if(text.includes('__BGHANG__')){console.log(JSON.stringify({type:'system',subtype:'background_tasks_changed',tasks:[{task_id:'bg2',task_type:'local_bash',description:'long build'}]}));return;}
  const reply=(t,more)=>{append({type:'assistant',message:{role:'assistant',content:[{type:'text',text:t}]}});console.log(JSON.stringify({type:'system',subtype:'init',session_id:id}));console.log(JSON.stringify({type:'assistant',message:{role:'assistant',content:[{type:'text',text:t}]}}));more?.();console.log(JSON.stringify({type:'result',subtype:text.includes('__FAIL__')?'error':'success',result:'Test result',duration_ms:300}));};
  // __DRIP__: a line of output every half second (never silent for long), and the reply after 6 s.
  if(text.includes('__DRIP__')){console.log(JSON.stringify({type:'system',subtype:'init',session_id:id}));
    const drip=setInterval(()=>console.log(JSON.stringify({type:'stream_event',event:{type:'content_block_delta',delta:{type:'text_delta',text:'. '}}})),500);
    setTimeout(()=>{clearInterval(drip);reply('Test response.');working=false;},6000);return;}
  setTimeout(()=>{
    // __BG__: start a background job, end the turn, then (like the real CLI) start a
    // turn by itself when the job finishes. __BG_LONG__ keeps the job running.
    if(text.includes('__BG')){
      // 1.129.1: with __CHOICES__ the reply that leaves the job running also ends with a decision
      reply(text.includes('__CHOICES__')?'A helper is still building. Should I publish when it is done?\n\n```choices\nPublish it\nHold it\n```':'Started a background job.',()=>console.log(JSON.stringify({type:'system',subtype:'background_tasks_changed',tasks:[{task_id:'bg1',task_type:'local_bash',description:'sleep'}]})));
      working=false;
      // 1.119 __BG_KEEP__: the turn the CLI starts by itself stays running (its message, no result)
      if(text.includes('__BG_KEEP__'))setTimeout(()=>{console.log(JSON.stringify({type:'system',subtype:'background_tasks_changed',tasks:[]}));const m={type:'assistant',message:{role:'assistant',content:[{type:'text',text:'The background job finished; looking.'}]}};append(m);console.log(JSON.stringify({type:'system',subtype:'init',session_id:id}));console.log(JSON.stringify(m));},Number(process.env.POCKET_TEST_BG_MS||600));
      else if(!text.includes('__BG_LONG__'))setTimeout(()=>{console.log(JSON.stringify({type:'system',subtype:'background_tasks_changed',tasks:[]}));reply('The background job finished.');},Number(process.env.POCKET_TEST_BG_MS||600));
      return;
    }
    // 1.87 parity markers: __PLAN__ (a TodoWrite list), __EDIT__ (an Edit with before/after, in the transcript),
    // __LIMIT__ (a usage limit that resets 2 s from now). 1.124.1: in the shape the real CLI ends such a reply with, recorded
    // from real runs: subtype "success" with is_error true, the API's status and the message in `result`. The words are
    // FAKE_CLAUDE_LIMIT_TEXT when set (the current CLI's "You've hit your … limit · resets …"), else the older
    // "Claude AI usage limit reached|<epoch>". __LIMITERR__ ends on an error subtype instead, which carries `errors`
    // and no `result`; __APIERR__ on an API error that is not a limit (a 500), in the same shape as a limit.
    // For an agent's backup, whose task text reaches both engines' fakes: __CLAUDE_LIMIT__ is __LIMIT__ on this one only
    // (the Codex fake ignores it), and __CLAUDE_TOOLFAIL__ is a finished tool call, then __APIERR__'s error (with __CLAUDE_LIMIT__: the limit).
    if(text.includes('__CLAUDE_TOOLFAIL__')){const tid='toolu_fail_'+Date.now();
      for(const m of [{type:'assistant',message:{role:'assistant',content:[{type:'tool_use',id:tid,name:'Bash',input:{command:'true'}}]}},{type:'user',message:{role:'user',content:[{type:'tool_result',tool_use_id:tid,content:'done'}]}}]){append(m);console.log(JSON.stringify(m));}}
    if(text.includes('__LIMIT__')||text.includes('__CLAUDE_LIMIT__')||text.includes('__LIMITERR__')||text.includes('__APIERR__')||text.includes('__CLAUDE_TOOLFAIL__')){const at=Math.ceil((Date.now()+2000)/1000),words=process.env.FAKE_CLAUDE_LIMIT_TEXT||'Claude AI usage limit reached|'+at;console.log(JSON.stringify({type:'system',subtype:'init',session_id:id}));
      console.log(JSON.stringify(text.includes('__LIMITERR__')?{type:'result',subtype:'error_during_execution',is_error:true,errors:[words],duration_ms:100}
        :text.includes('__APIERR__')||(text.includes('__CLAUDE_TOOLFAIL__')&&!text.includes('__CLAUDE_LIMIT__'))?{type:'result',subtype:'success',is_error:true,api_error_status:500,result:'API Error: 500 {"type":"error","error":{"type":"api_error","message":"Internal server error"}}',duration_ms:100}
        :{type:'result',subtype:'success',is_error:true,api_error_status:429,result:words,duration_ms:100}));working=false;return;}
    if(text.includes('__PLAN__')){const m={type:'assistant',message:{role:'assistant',content:[{type:'tool_use',id:'toolu_plan_'+Date.now(),name:'TodoWrite',input:{todos:[{content:'Read the code',status:'completed',activeForm:'Reading the code'},{content:'Fix the bug',status:'in_progress',activeForm:'Fixing the bug'}]}}]}};append(m);console.log(JSON.stringify(m));}
    if(text.includes('__EDIT__')){const tid='toolu_edit_'+Date.now(),m={type:'assistant',message:{role:'assistant',content:[{type:'tool_use',id:tid,name:'Edit',input:{file_path:path.join(process.cwd(),'parity.txt'),old_string:'old line',new_string:'new line'}}]}};append(m);console.log(JSON.stringify(m));const r={type:'user',message:{role:'user',content:[{type:'tool_result',tool_use_id:tid,content:'The file was edited.'}]}};append(r);console.log(JSON.stringify(r));}
    // __USAGE__: emit the rate-limit and context figures the real CLI reports
    const usage=text.includes('__USAGE__');
    const model='claude-opus-5-5[1m]';
    console.log(JSON.stringify({type:'system',subtype:'init',session_id:id,model:process.env.FAKE_CLAUDE_INIT_MODEL||'claude-opus-5-5',slash_commands:['context','compact','init','anthropic-skills:pdf','__remote-workflow']}));
    if(usage)console.log(JSON.stringify({type:'rate_limit_event',rate_limit_info:{status:'allowed',resetsAt:1791141000,rateLimitType:'five_hour',overageStatus:'rejected',overageDisabledReason:'out_of_credits',isUsingOverage:false,unifiedWindows:{five_hour:{utilization:0.07,resetsAt:1791141000},seven_day:{utilization:0.02,resetsAt:1791295200}}},session_id:id}));
    // __EMPTY__: a finished reply with no text at all; __SAYSFAILED__: a finished reply that says it could not do the work.
    if(text.includes('__EMPTY__')){console.log(JSON.stringify({type:'result',subtype:'success',result:'',duration_ms:300}));working=false;return;}
    const assistantMsg={type:'assistant',message:{role:'assistant',content:[{type:'text',text:text.includes('__SAYSFAILED__')?'I failed: this could not be done.':text.includes('__DONE__')?'The release is out and the tests pass.\n\n```done\nReleased 2.4.1; tests pass\n```':text.includes('__CHOICES__')?'Tests pass. Should I merge and deploy?\n\n```choices\nMerge and deploy\nDon\'t merge yet\n```':text.includes('__FILE__ ')?'Here it is: [The deck]('+text.slice(text.indexOf('__FILE__ ')+9).split(/\s/)[0]+')':'Test response.'}],...(usage?{model,usage:{input_tokens:900,cache_read_input_tokens:800,cache_creation_input_tokens:300,cache_creation:{ephemeral_1h_input_tokens:300,ephemeral_5m_input_tokens:0}}}:{})}};
    append(assistantMsg);
    console.log(JSON.stringify(assistantMsg));
    const result={type:'result',subtype:text.includes('__FAIL__')?'error':'success',result:'Test result',duration_ms:300};
    // 1.78.1; 1.122.2: and the result's own cost, as model_usage_since_last_result (left out with __OLDCLI__, as an older CLI does)
    if(text.includes('__COST__')){spent=Math.round((spent+0.4)*100)/100;result.total_cost_usd=spent;if(!text.includes('__OLDCLI__'))result.model_usage_since_last_result={'claude-test':{costUSD:0.4}};}
    if(usage)result.modelUsage={[model]:{inputTokens:1200,cacheReadInputTokens:800,cacheCreationInputTokens:0,contextWindow:1000000},'claude-haiku-4-5-20251001':{inputTokens:50,cacheReadInputTokens:0,cacheCreationInputTokens:0,contextWindow:200000}};
    console.log(JSON.stringify(result));
    working=false;
  },text.includes('__SLOW__')?1800:300);
});
}
