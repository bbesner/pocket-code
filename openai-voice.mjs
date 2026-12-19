// One ephemeral Codex voice thread per owner installation. No worker thread IDs,
// tools, session keys or arbitrary RPC methods cross this boundary.
import fs from 'node:fs';
import {validConversationId} from './engines.mjs';
import {voiceInstructions,safeText} from './voice-context.mjs';
import os from 'node:os';
import path from 'node:path';
import {randomUUID} from 'node:crypto';

const problem = (status, message) => Object.assign(new Error(message), {status});
const unavailable = () => problem(503, 'OpenAI voice disconnected. Check the Codex sign-in and try again.');
const noCall = () => problem(410, 'The voice session ended. Tap Start to reconnect.');
const timeout = (fn, ms) => setTimeout(fn, ms).unref();

export class OpenAIVoice {
  constructor(AppServer, {context, idleMs = 35000, maxMs = 60 * 60 * 1000} = {}) {
    this.AppServer = AppServer;
    this.context = context;
    this.idleMs = idleMs;
    this.maxMs = maxMs;
  }
  close(call = this.call, immediate = false) {
    if (!call || call !== this.call) return;
    this.call = null;
    clearTimeout(call.deadline);
    clearTimeout(call.finishSpeech);
    clearTimeout(call.idle);
    call.wake?.();
    call.reject?.(unavailable());
    call.ask?.reject(noCall());
    const finish = () => {
      call.app?.close();
      if (call.cwd) try { fs.rmSync(call.cwd, {recursive:true, force:true}); } catch {}
    };
    if (!call.threadId || immediate) return finish();
    call.app.request('thread/realtime/stop', {threadId:call.threadId}, 1000).then(finish,finish);
  }
  touch(call) {
    clearTimeout(call.idle);
    call.idle = timeout(() => this.close(call), this.idleMs);
  }
  async start(sdp) {
    if (typeof sdp !== 'string' || sdp.length > 64000 || !/^v=0\r?\n/.test(sdp)
        || !/^m=audio /m.test(sdp) || !/^m=application /m.test(sdp) || /^m=video /m.test(sdp))
      throw problem(400, 'Expected a voice connection with audio and data only.');
    if (this.call) throw problem(409, 'OpenAI voice is already open. End it on the other screen or try again in 35 seconds.');
    const call = this.call = {id:randomUUID(), events:[], seq:0};
    this.touch(call);
    call.deadline = timeout(() => this.close(call), this.maxMs);
    const rpc = async (method, params) => {
      if (call !== this.call) throw noCall();
      return call.app.request(method, params, 12000);
    };
    try {
      call.cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'pocket-speech-'));
      const env = Object.fromEntries(['HOME','USER','CODEX_HOME','PATH','LANG','TZ','TMPDIR','XDG_RUNTIME_DIR']
        .filter(k => process.env[k]).map(k => [k,process.env[k]]));
      let resolve;
      const ready = new Promise((yes, no) => { resolve = yes; call.reject = no; });
      ready.catch(() => {}); // a disconnect can precede the start response
      const stop = () => this.close(call);
      call.app = new this.AppServer({name:'openai-voice', cwd:call.cwd, env, quiet:true,
        onNotify:(method, p) => {
          if (this.call !== call || !call.threadId) return;
          if (call.ask?.thread && p.threadId === call.ask.thread) {
            if (method === 'item/completed' && p.item?.type === 'agentMessage') call.ask.answer = p.item.text;
            if (method === 'turn/completed') {
              if (p.turn?.status === 'completed' && call.ask.answer) call.ask.resolve(call.ask.answer);
              else call.ask.reject(unavailable());
            }
            return;
          }
          if (p.threadId !== call.threadId) return;
          if (method === 'turn/started') {
            // Managed handoffs still spawn Codex turns on 0.166. Suppress them
            // on this throwaway thread only, never on the user's working agent.
            rpc('turn/interrupt', {threadId:call.threadId, turnId:p.turn.id}).catch(stop);
          }
          if (method === 'thread/realtime/sdp') resolve(p.sdp);
          if (method === 'thread/realtime/closed' || method === 'thread/realtime/error') stop();
          if (p.role !== 'user') return;
          // V3 sometimes holds the final transcript while it waits for a
          // delegation reply. A neutral acknowledgement releases it. Never
          // use an interim word (or a model delegation) as a command.
          if (method === 'thread/realtime/transcript/delta') {
            clearTimeout(call.finishSpeech);
            call.finishSpeech = timeout(() => {
              rpc('thread/realtime/appendSpeech', {threadId:call.threadId,text:'Waiting for Pocket.'}).catch(stop);
            }, 1400);
            return;
          }
          if (method !== 'thread/realtime/transcript/done') return;
          clearTimeout(call.finishSpeech);
          if (p.itemId && call.lastItem === p.itemId) return;
          call.lastItem = p.itemId;
          const text = (p.transcript || p.text || '').trim();
          if (!text) return;
          if (text.length > 8000 || call.events.length >= 20) return stop();
          call.events.push({seq:++call.seq, text});
          call.wake?.();
        }});
      call.app.proc?.once('exit', stop);
      await call.app.init();
      const {account} = await rpc('account/read', {refreshToken:false});
      if (account?.type !== 'chatgpt') throw problem(403, 'Sign in to Codex with ChatGPT to use OpenAI voice.');
      const {config} = await rpc('config/read', {includeLayers:false});
      const overrides = {'features.memories':false, 'features.apps':false, 'features.shell_tool':false,
        'features.unified_exec':false, 'web_search':'disabled'};
      if (!config) throw unavailable();
      overrides.mcp_servers = Object.fromEntries(Object.keys(config.mcp_servers || {}).map(key => [key,{enabled:false}]));
      call.isolation = {cwd:call.cwd, ephemeral:true, environments:[],
        approvalPolicy:'untrusted', sandbox:'read-only', config:overrides, modelProvider:'openai'};
      const {thread} = await rpc('thread/start', {...call.isolation,
        baseInstructions:'You are a passive speech relay. Never execute commands, use tools, or work on the task. Reply only with Waiting.'});
      call.threadId = thread.id;
      await rpc('thread/realtime/start', {threadId:thread.id, clientManagedHandoffs:true, delegationAckFiller:false,
        version:'v3', model:'gpt-live-1.2', outputModality:'audio', includeStartupContext:false,
        transport:{type:'webrtc',sdp},
        prompt:'You are the voice of Pocket Code. Pocket handles every action, confirmation and reply. Stay silent until Pocket supplies text to speak. Read it exactly, preserving numbers and names. Never claim to have completed an action yourself.'});
      const answer = await ready;
      if (this.call !== call || !answer) throw noCall();
      this.touch(call);
      return {id:call.id, sdp:answer};
    } catch (e) {
      this.close(call);
      if (e.status === 403) throw e;
      throw unavailable();
    }
  }
  // One throwaway read-only turn per question. Keep only a bounded dialogue
  // for each destination in this call. Never reuse a worker thread or tools.
  async ask(call, text, session, draft) {
    if (call.ask) throw problem(409,'Still answering your last question.');
    if (session !== null && (typeof session !== 'string' || !validConversationId(session)))
      throw problem(400,'Invalid conversation.');
    if (!safeText(text)) throw problem(400,'Keep sensitive text in the Vault.');
    const ask=call.ask={};
    const result=new Promise((resolve,reject)=>Object.assign(ask,{resolve,reject}));
    result.catch(()=>{});
    const timer=timeout(()=>ask.reject(unavailable()),30000);
    const history=call.history ??= new Map();
    const scope=session || (typeof draft==='string' && /^[a-f0-9-]{36}$/.test(draft) ? 'draft:'+draft : null);
    const previous=history.get(scope)||[];
    try {
      const background=this.context ? await Promise.race([this.context(session,text),result]) : {};
      if(call!==this.call) throw noCall();
      const {thread}=await call.app.request('thread/start',{...call.isolation,baseInstructions:voiceInstructions},10000);
      ask.thread=thread.id;
      if(call!==this.call) throw noCall();
      const input=JSON.stringify({background,previousVoiceTurns:previous,question:text});
      await call.app.request('turn/start',{threadId:ask.thread,effort:'low',
        input:[{type:'text',text:input,text_elements:[]}]},10000);
      const answer=safeText(await result,1100);
      if(!answer || call!==this.call) throw unavailable();
      history.delete(scope);
      history.set(scope,[...previous,{question:text,answer}].slice(-8));
      if(history.size>16) history.delete(history.keys().next().value);
      return {answer,...(background.memory ? {memory:background.memory.state} : {})};
    } catch {
      throw problem(503,'Could not answer from Pocket. Please try again.');
    } finally {
      clearTimeout(timer);
      call.ask=null;
      if (ask.thread) call.app.request('thread/unsubscribe',{threadId:ask.thread},3000).catch(()=>{});
    }
  }
  async handle({op, id, sdp, after, text, session=null, draft} = {}) {
    if (op === 'start') return this.start(sdp);
    const call = this.call;
    if (!call || call.id !== id) throw noCall();
    if (op === 'end') { this.close(call); return {ok:true}; }
    if (op === 'ask' && typeof text === 'string' && text.trim() && text.length <= 2000) return this.ask(call,text,session,draft);
    if (op === 'say' && typeof text === 'string' && text.trim() && text.length <= 1200) {
      try {
        await call.app.request('thread/realtime/appendSpeech', {threadId:call.threadId,
          text:'Read this new reply aloud now, including all numbers, even if repeated. '+text}, 8000);
        return {ok:true};
      } catch { this.close(call); throw unavailable(); }
    }
    if (op !== 'listen' || !Number.isSafeInteger(after) || after < 0 || after > call.seq)
      throw problem(400, 'Invalid voice request.');
    if (call.wake) throw problem(409, 'Already listening.');
    this.touch(call);
    call.events = call.events.filter(e => e.seq > after);
    if (!call.events.length) await new Promise(resolve => {
      const timer = timeout(() => call.wake?.(), 10000);
      call.wake = () => { clearTimeout(timer); call.wake = null; resolve(); };
    });
    if (call !== this.call) throw noCall();
    return {events:call.events.slice()};
  }
}
