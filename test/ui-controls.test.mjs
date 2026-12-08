// The browser suites' click helper (test/ui-controls.mjs): a control the app repainted between Puppeteer finding it and
// clicking it is clicked again; nothing else is retried. A stand-in page, no browser.
import test from 'node:test';
import assert from 'node:assert/strict';
import {clickControl,clickAttached} from './ui-controls.mjs';

const DETACHED=()=>new Error('Node is detached from document');
function fakePage(outcomes){
 const log=[];
 return {log,
  $eval:async()=>({disclosure:null,category:undefined,setup:false}),
  $:async()=>null,
  waitForSelector:async s=>{log.push('wait '+s);},
  click:async(s,o)=>{log.push('click '+s+(o?' '+JSON.stringify(o):''));const next=outcomes.shift();if(next)throw next;},
 };
}

test('a control repainted between the find and the click is clicked once it is back',async()=>{
 const page=fakePage([DETACHED()]);
 await clickControl(page,'[data-filter="attention"]');
 assert.deepEqual(page.log,['click [data-filter="attention"]','wait [data-filter="attention"]','click [data-filter="attention"]']);
});

test('the click options are kept on the second try',async()=>{
 const page=fakePage([DETACHED()]);
 await clickAttached(page,'#send',{count:2});
 assert.deepEqual(page.log,['click #send {"count":2}','wait #send','click #send {"count":2}']);
});

test('a control that works the first time is clicked once',async()=>{
 const page=fakePage([]);
 await clickControl(page,'#send');
 assert.deepEqual(page.log,['click #send']);
});

test('any other failure is reported at once, not retried',async()=>{
 for(const message of ['No element found for selector: #gone','Node is either not clickable or not an Element','Waiting failed: 8000ms exceeded']){
  const page=fakePage([new Error(message)]);
  await assert.rejects(clickControl(page,'#gone'),{message});
  assert.equal(page.log.filter(l=>l.startsWith('click')).length,1,message);
 }
});

test('a control that keeps being replaced fails after three tries, with the original error',async()=>{
 const page=fakePage([DETACHED(),DETACHED(),DETACHED(),DETACHED()]);
 await assert.rejects(clickControl(page,'#flicker'),/detached from document/);
 assert.equal(page.log.filter(l=>l.startsWith('click')).length,3);
});

test('a control that never comes back fails on the wait',async()=>{
 const page=fakePage([DETACHED()]);
 page.waitForSelector=async()=>{throw new Error('Waiting for selector `#gone` failed');};
 await assert.rejects(clickControl(page,'#gone'),/Waiting for selector/);
});
