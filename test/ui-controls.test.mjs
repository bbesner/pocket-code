// The browser suites' click helper (test/ui-controls.mjs): a control the app repainted between Puppeteer finding it and
// clicking it is clicked again; nothing else is retried. A stand-in page, no browser.
import test from 'node:test';
import assert from 'node:assert/strict';
import {clickControl,clickAttached} from './ui-controls.mjs';

// Each outcome is one try: nothing (the click lands), or {error, connected} for a click that fails, where connected
// says whether the node that was tried is still on the page afterwards.
const DETACHED=()=>({error:new Error('Node is detached from document'),connected:false});
const UNMEASURED=()=>({error:new Error('Node is either not clickable or not an Element'),connected:false});
function fakePage(outcomes){
 const log=[];let handles=0,disposed=0;
 return {log,get open(){return handles-disposed;},
  $eval:async()=>({disclosure:null,category:undefined,setup:false}),
  $:async s=>{
   const next=outcomes.shift();
   if(next?.missing)return null;
   handles++;
   return {
    click:async o=>{log.push('click '+s+(o?' '+JSON.stringify(o):''));if(next)throw next.error;},
    evaluate:async()=>{if(next?.gone)throw new Error('Execution context was destroyed');return next?next.connected:true;},
    dispose:async()=>{disposed++;},
   };
  },
  waitForSelector:async s=>{log.push('wait '+s);},
 };
}
const clicks=page=>page.log.filter(l=>l.startsWith('click')).length;

test('a control repainted between the find and the click is clicked once it is back',async()=>{
 const page=fakePage([DETACHED()]);
 await clickControl(page,'[data-filter="attention"]');
 assert.deepEqual(page.log,['click [data-filter="attention"]','wait [data-filter="attention"]','click [data-filter="attention"]']);
 assert.equal(page.open,0,'no element handle is left behind');
});

test('a control repainted after the scroll, which then has no box to measure, is clicked once it is back',async()=>{
 const page=fakePage([UNMEASURED()]);
 await clickControl(page,'[data-filter="attention"]');
 assert.deepEqual(page.log,['click [data-filter="attention"]','wait [data-filter="attention"]','click [data-filter="attention"]']);
 const mixed=fakePage([DETACHED(),UNMEASURED()]);
 await clickControl(mixed,'[data-filter="all"]');
 assert.equal(clicks(mixed),3,'one repaint at each point, then the click');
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
 assert.equal(page.open,0);
});

test('a hidden control that is still on the page is reported at once, not retried',async()=>{
 const page=fakePage([{error:new Error('Node is either not clickable or not an Element'),connected:true}]);
 await assert.rejects(clickControl(page,'#hidden'),/not clickable/);
 assert.equal(clicks(page),1);
 assert.equal(page.open,0);
});

test('any other failure is reported at once, not retried, even when the control is gone afterwards',async()=>{
 for(const message of ['Waiting failed: 8000ms exceeded','Protocol error (Input.dispatchMouseEvent): Target closed','Node is not of type HTMLElement']){
  for(const connected of [true,false]){
   const page=fakePage([{error:new Error(message),connected}]);
   await assert.rejects(clickControl(page,'#gone'),{message});
   assert.equal(clicks(page),1,message);
  }
 }
});

test('a control that is not on the page fails as page.click does',async()=>{
 const page=fakePage([{missing:true}]);
 await assert.rejects(clickControl(page,'#gone'),{message:'No element found for selector: #gone'});
 assert.equal(clicks(page),0);
});

test('a page that went away during the click counts as replaced, and the wait reports it',async()=>{
 const page=fakePage([{error:new Error('Node is detached from document'),gone:true}]);
 page.waitForSelector=async()=>{throw new Error('Waiting for selector `#send` failed');};
 await assert.rejects(clickControl(page,'#send'),/Waiting for selector/);
});

test('a control that keeps being replaced fails after three tries, with the original error',async()=>{
 const page=fakePage([DETACHED(),DETACHED(),DETACHED(),DETACHED()]);
 await assert.rejects(clickControl(page,'#flicker'),/detached from document/);
 assert.equal(clicks(page),3);
 assert.equal(page.open,0);
});

test('a control that never comes back fails on the wait',async()=>{
 const page=fakePage([DETACHED()]);
 page.waitForSelector=async()=>{throw new Error('Waiting for selector `#gone` failed');};
 await assert.rejects(clickControl(page,'#gone'),/Waiting for selector/);
 assert.equal(page.open,0);
});
