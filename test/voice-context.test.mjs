import test from 'node:test';
import assert from 'node:assert/strict';
import {safeText,conversationText,searchVoiceMemory,pocketLists,voiceContext} from '../voice-context.mjs';

test('reject PEM boundaries and oversized text before projecting any excerpt',()=>{
  assert.equal(safeText('notes -----BEGIN '.repeat(3000)),'');
  assert.equal(safeText('visible prefix'+'x'.repeat(65536)),'');
  assert.equal(safeText('ordinary message',8),'ordinary');
});

test('selected history includes older matches and visible text only',()=>{
  const rows=conversationText([
    {role:'user',text:'Alarm panel'},
    ...Array.from({length:20},(_,i)=>({role:'user',text:String(i)})),
    {role:'system',text:'hidden'},
    {role:'assistant',blocks:[{t:'tool',text:'hidden'},{t:'text',text:'visible'}]},
    {role:'user',text:'{{vault:demo}}'}
  ],'What about the alarm panel?');
  assert.equal(rows.length,16);
  assert.equal(rows[0].text,'Alarm panel');
  assert.deepEqual(rows.at(-1),{role:'assistant',text:'visible'});
  assert.doesNotMatch(JSON.stringify(rows),/hidden|vault/);
});

test('memory is bounded and optional, and excludes paths, metadata and detected credentials',async()=>{
  const url='http://unused';
  const find=fetcher=>searchVoiceMemory('test',{url,fetcher});
  assert.equal((await searchVoiceMemory('test',{url,enabled:false})).state,'off');
  assert.equal((await find(()=>Response.json([]))).state,'empty');
  assert.equal((await find(()=>{throw Error()})).state,'unavailable');
  assert.equal((await find(()=>new Response('x'.repeat(1024*1024+1)))).state,'unavailable');
  const data=await find((uri,opts)=>{
    assert.equal(uri,url+'/search');
    assert.equal(JSON.parse(opts.body).query,'test');
    return Response.json({results:[{snippet:'{{vault:demo}}'},...Array(10).fill({title:'Alarm',snippet:'**User:** Cameras',path:'private'})]});
  });
  assert.equal(data.state,'found');
  assert.deepEqual(data.matches,Array(4).fill({title:'Alarm',snippet:'Cameras'}));
});

test('read-only questions can see linked work and open tasks without pulling unrelated lists',async()=>{
  const lists=(q,id)=>pocketLists(q,id,[{name:'Alarm',sessions:['a']},{name:'Other'}],
    [{text:'Call installer'},{text:'finished',done:true}]);
  let searches=0;
  const get=voiceContext({read:async id=>({id}),search:async()=>{searches++;return {state:'empty'}},lists});
  const a=await get('a','What is the status?');
  assert.equal(a.projects.count,1);
  assert.equal(a.projects.items[0].linked,true);
  assert.equal(a.openTasks,undefined);
  assert.equal(searches,0);
  const b=await get(null,'What do you remember about my projects and tasks?');
  assert.equal(b.current,null);
  assert.equal(b.projects.count,2);
  assert.equal(b.openTasks.count,1);
  assert.equal(searches,1);
});
