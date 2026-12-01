import {spawn} from 'node:child_process';
export function claudeIdentity(raw){
 return {provider:'claude',signedIn:raw.loggedIn===true,method:typeof raw.authMethod==='string'?raw.authMethod:'Unknown',email:typeof raw.email==='string'?raw.email:null,plan:typeof raw.subscriptionType==='string'?raw.subscriptionType:null};
}
// 1.135.3: how long a short Claude CLI call (sign-in status, a title) may run before Pocket stops it.
// Past the caller's own wait the answer is given up on, but the CLI is left running up to this limit:
// any Claude CLI call can be the one that renews the claude.ai sign-in, the sign-in server can take
// 10 to 30 seconds to answer, and a CLI killed mid-renewal loses the new refresh token, so the next
// conversation fails with "OAuth session expired and could not be refreshed" and asks to sign in again.
export const CLI_LIMIT_MS=120_000;
const UNKNOWN=()=>({provider:'claude',signedIn:null,method:'Status unavailable',email:null,plan:null});
const statusRuns=new Map(); // bin -> the running `auth status`, shared so checks never start a second renewal
function authStatus(bin,env,limitMs){
 const running=statusRuns.get(bin);if(running)return running;
 const run=new Promise(resolve=>{
  let out='',child,ceiling;
  const done=v=>{clearTimeout(ceiling);resolve(v);};
  try{child=spawn(bin,['auth','status','--json'],{env,stdio:['ignore','pipe','ignore']});}catch{return done(UNKNOWN());}
  ceiling=setTimeout(()=>{try{child.kill('SIGKILL');}catch{}},limitMs);
  child.on('error',()=>done(UNKNOWN()));
  child.on('exit',(_code,signal)=>{if(signal)done(UNKNOWN());}); // stopped: settle even if a leftover child holds stdout open
  child.stdout.on('data',c=>{out+=c;if(out.length>65536)try{child.kill();}catch{}});
  // 1.53.1: the CLI exits 1 when signed out but still prints its status, so read stdout either way.
  child.on('close',()=>{try{const raw=JSON.parse(out);if(raw&&typeof raw==='object'&&typeof raw.loggedIn==='boolean')return done(claudeIdentity(raw));}catch{}done(UNKNOWN());});
 }).finally(()=>statusRuns.delete(bin));
 statusRuns.set(bin,run);return run;
}
// Waits answerMs for the answer (Status unavailable after that); the CLI itself runs on, see CLI_LIMIT_MS.
export async function readClaudeIdentity(bin,env,{answerMs=10_000,limitMs=CLI_LIMIT_MS}={}){
 let timer;const late=new Promise(r=>{timer=setTimeout(()=>r(UNKNOWN()),answerMs);});
 try{return await Promise.race([authStatus(bin,env,Math.max(answerMs,limitMs)),late]);}finally{clearTimeout(timer);}
}
// Pocket's own secrets stay in the daemon: agent turns, their tools and subprocesses
// never need the login password, cookie-signing key or push private key.
export const DAEMON_SECRETS=['POCKET_PASSWORD','POCKET_SECRET','VAPID_PRIVATE','POCKET_VAULT_KEY','POCKET_VAULT_KEY_PREVIOUS','POCKET_SMTP_URL','POCKET_SMTP_FROM','POCKET_ROUTER_KEY']; // 1.39: the vault key is also removed from process.env at boot; 1.73.3: so are the SMTP address (its URL carries the mail password) and the router key
export function agentEnv(env=process.env){
 const out={...env};
 for(const k of DAEMON_SECRETS)delete out[k];
 return out;
}
