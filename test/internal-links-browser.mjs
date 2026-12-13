// Exercise the real conversation, SSE, Markdown, sanitization and click handling. No model or owner data.
import assert from 'node:assert/strict';

export async function runLinkRegressions({browser,base,rows,conversations,settings,modes,docStore,inboxStore,vaultStore,out}) {
  Object.assign(settings,{documents:true,projects:true,tasks:true,inbox:true,vault:true});
  const doc=docStore.documents.find(d=>d.file==='weekly-summary.md');
  const alert=inboxStore.entries.find(e=>e.title==='Birchwood alarm timer tests');
  const request=vaultStore.snapshot({owner:true}).requests[0].id;
  const agents=[
    [rows[3].id,'claude','claude-opus-5-5'],
    [rows[1].id,'codex','gpt-6.3-astra'],
    ['agy:'+rows[2].id,'antigravity','gemini-4-neon'],
    ['acp:ses_pocket-123','acp','openrouter/deepseek/deepseek-v3'],
  ].map(([id,provider,model])=>{
    let row=rows.find(r=>r.id===id);
    if(!row)rows.push(row={...rows[2],id,provider});
    if(!conversations.has(id))conversations.set(id,[{role:'user',text:'Linked conversation'}]);
    return Object.assign(row,{model,state:{kind:'finished',label:'Response ready',at:Date.now()}});
  });
  const file='#/documents/'+doc.id, query='?from=chat%3Aone&title=A%20%26%20B';
  const weekly=async page=>page.waitForFunction(()=>document.querySelector('.doc-md')?.innerText.includes('Aisle 4 recounted'));
  const reply=text=>({role:'assistant',blocks:[{t:'text',text}]});
  const invalid=['javascript:alert%281%29','data:text/html,unsafe','file:///home/work/a.pdf','//bad.example',
    'https://user:pass@example.org/','https:///bad.example','https://[bad','./relative.md','/home/work/a.wav',
    '/home/work/a.mp4','/home/work/../private.pdf','/api/documents/'+doc.id,'#/link/https%3A%2F%2Fevil.example',
    '#/documents/../vault','#/documents/'+doc.id+'/share','#/chat/cx%3A%2Fbad','#/chat/%zz',
    '#/vault/item/bad%2Fname','/#/vault/request/id/allow','#/unknown',base+'/#/documents/invalid'];
  for(const [i,row] of agents.entries())for(const width of [390,1440]){
    const target=agents[(i+1)%agents.length], chat='#/chat/'+row.id;
    const links={
      Fragment:file,Root:'/'+file+query,Absolute:base+'/'+file,
      Chat:'/#/chat/'+encodeURIComponent(target.id)+(width===390?'?approval=example-1':query),
      Request:'#/vault/request/'+request+'?missed=offline&tap=allow',
      Project:'#/projects/warehouse-stock-report',Tasks:'/#/tasks',Inbox:'#/inbox/'+alert.id+query,
      Vault:'/#/vault/item/vendor-portal',Agent:'/#/agents?assign=1&agent=sam-seo&task=A%20%26%20B',
      Web:'https://example.org/report',Share:base+'/share/'+'s'.repeat(43),PDF:'/home/work/example.pdf',
    };
    const text=Object.entries(links).map(([name,url])=>'['+name+']('+url+')').join(' · ')+
      '\n\n'+invalid.map((url,i)=>'[Bad'+i+']('+url+')').join(' ')+
      '\n\n**Summary** `[Sample](#/tasks)` ![Not an image](#/vault) ![Icon]('+base+'/icon-192.png)\n\n[Continue](#/start/beefcafe0123)';
    const context=await browser.createBrowserContext();
    const page=await context.newPage(), errors=[], writes=[];
    await page.emulateMediaFeatures([{name:'prefers-reduced-motion',value:'reduce'}]);
    page.setDefaultTimeout(8000);
    page.on('pageerror',e=>errors.push(e.message));
    page.on('request',r=>{
      const path=new URL(r.url()).pathname;
      if((r.method()!=='GET'&&/^\/api\/(?:vault|documents|specialists|new|.*\/answer)/.test(path))||path==='/api/vault/field')writes.push(path);
    });
    try {
      await page.setViewport({width,height:width<700?844:900,isMobile:width<700,hasTouch:width<700});
      const history=[{role:'user',text:'Find the weekly summary'},reply(text)];
      conversations.set(row.id,history);
      const msg=reply('New reply [Fresh]('+file+')');
      modes.linkReply={id:row.id,msg};
      const anchor=label=>'#msgs .m-asst a::-p-text('+label+')';
      const click=label=>page.locator(anchor(label)).click();
      const reopen=async()=>{await page.goto(base+'/'+chat);await page.waitForSelector(anchor('Fragment'));};
      await reopen();
      await page.waitForSelector(anchor('Fresh'));
      const check=async()=>{
        const seen=await page.$$eval('#msgs .m-asst p a',as=>Object.fromEntries(as.filter(a=>a.textContent).map(a=>[a.textContent,a.href])));
        assert.deepEqual(Object.keys(seen),[...Object.keys(links),'Continue','Fresh']);
        for(const [name,url] of Object.entries(links)){
          if(name==='PDF')assert.equal(seen.PDF,base+'/api/session/'+encodeURIComponent(row.id)+'/artifact?path=%2Fhome%2Fwork%2Fexample.pdf');
          else assert.equal(seen[name],new URL(url,base).href,name);
        }
        assert.equal(await page.$('#msgs .live'),null);
        assert.deepEqual(await page.$$eval('#msgs .m-asst p img',els=>els.map(e=>e.src)),[base+'/icon-192.png']);
        assert.equal(await page.$eval('#msgs code',c=>c.textContent),'[Sample](#/tasks)');
        await page.waitForSelector('.handoff-card [data-handoff-open]');
      };
      await check();
      history.push(msg);
      await click('Fresh');await weekly(page);
      await reopen();await page.reload();await page.waitForSelector(anchor('Fresh'));await check();
      if(process.env.POCKET_LINKS_ONLY&&i===0)await page.screenshot({path:out+'/links-'+width+'.png'});
      await click('Fragment');await weekly(page);
      await reopen();await click('Absolute');await weekly(page);
      await reopen();await click('Chat');
      await page.waitForFunction((id,suffix)=>chatId===id&&location.hash==='#/chat/'+id+suffix&&!!document.querySelector('#box'),{},target.id,width===390?'':query);
      await reopen();
      if(i===0){
        for(const [name,selector,words] of [
          ['Project','#projects-main','Warehouse stock report'],['Tasks','#tasks-main','Send the aisle 4 recount'],
          ['Inbox','.inbox-sheet',alert.title],['Vault','.vault-sheet','vendor-portal'],
        ]){
          await click(name);
          await page.waitForFunction((s,t)=>document.querySelector(s)?.textContent.includes(t),{},selector,words);
          await reopen();
        }
        // A missed notification carries the button label, never consent.
        await click('Request');
        await page.waitForSelector('#vault-requests .vault-request[data-request="'+request+'"].vault-flash');
        assert.ok(vaultStore.snapshot({owner:true}).requests.some(r=>r.id===request));
        await reopen();
        await page.click('.handoff-card [data-handoff-open]');
        await page.waitForFunction(()=>document.querySelector('#first')?.value.includes('Previous exchange'));
        await reopen();
      }
      await page.evaluate(()=>writeLocal('pc-documents-open','beside'));
      await click('Root');
      if(width<700){
        await weekly(page);assert.equal(new URL(page.url()).hash,file+query);
      }else{
        await page.waitForFunction(()=>document.querySelector('.split-pane iframe')?.contentDocument?.querySelector('.doc-md')?.innerText.includes('Aisle 4 recounted'));
        assert.equal(new URL(page.url()).hash,chat);
        assert.equal(await page.$eval('.split-pane iframe',f=>f.contentWindow.location.hash),file+query);
        if(i===0){
          await page.evaluate(()=>writeLocal('pc-documents-open','window'));
          const popup=browser.waitForTarget(t=>t.opener()===page.target(),{timeout:8000});
          await click('Root');const tab=await (await popup).page();await weekly(tab);
          assert.equal(tab.url(),base+'/?solo=1'+file+query);
        }
      }
      assert.deepEqual(errors,[]);assert.deepEqual(writes,[]);
      assert.equal(doc.visibility,'private');
      console.log('Internal links passed',row.provider,width);
    } finally {await context.close();}
  }
}
