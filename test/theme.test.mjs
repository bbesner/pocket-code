import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import fs from 'node:fs';

const source=fs.readFileSync(new URL('../public/theme.js',import.meta.url),'utf8');
function boot({saved={},dark=false,blocked=false}={}){
 const storage={...saved};
 Object.defineProperties(storage,{
  getItem:{value:key=>storage[key]??null},
  setItem:{value:(key,value)=>{if(blocked)throw Error('Storage denied');storage[key]=value;}}
 });
 const set={},style={setProperty:(k,v)=>{set[k]=v;},removeProperty:k=>{delete set[k];}};
 const window=new EventTarget(),media=new EventTarget(),root={dataset:{},style},meta={};media.matches=dark;
 const context={window,Event,matchMedia:()=>media,document:{documentElement:root,querySelector:()=>({setAttribute:(key,value)=>meta[key]=value})}};
 Object.defineProperty(context,'localStorage',{get:()=>{if(blocked)throw Error('Storage denied');return storage;}});
 vm.runInNewContext(source,context);
 return {api:window.PocketTheme,root,meta,storage,media,window,set};
}
test('appearance migration preserves an existing browser and defaults new browsers to system',()=>{
 const old=boot({saved:{'pc-accent':'"blue"'},dark:false});
 assert.equal(old.api.preference,'dark');assert.equal(old.api.resolved,'dark');assert.equal(old.api.accent,'blue');
 assert.equal(old.storage['pc-theme'],'"dark"');
 const fresh=boot();assert.equal(fresh.api.preference,'system');assert.equal(fresh.api.resolved,'light');
 assert.equal(boot({dark:true}).api.resolved,'dark');
});
test('explicit choices override the OS; system changes update only system mode',()=>{
 const b=boot();b.api.setPreference('dark');b.media.dispatchEvent(new Event('change'));
 assert.equal(b.api.resolved,'dark');assert.equal(b.storage['pc-theme'],'"dark"');
 b.api.setPreference('system');assert.equal(b.api.resolved,'light');
 b.media.matches=true;b.media.dispatchEvent(new Event('change'));assert.equal(b.api.resolved,'dark');
 b.api.setPreference('light');b.media.dispatchEvent(new Event('change'));assert.equal(b.api.resolved,'light');
 b.api.setPreference('invalid');assert.equal(b.api.preference,'light');
});
test('unavailable or corrupt storage never prevents theme startup or in-memory changes',()=>{
 for(const options of [{blocked:true},{saved:{'pc-theme':'broken','pc-accent':'"bogus"'}}]){
  const b=boot(options);assert.equal(b.api.preference,'system');assert.equal(b.api.accent,'clay');
  b.api.setPreference('dark');b.api.setAccent('purple');assert.equal(b.api.resolved,'dark');assert.equal(b.root.dataset.accent,'purple');
 }
});
test('restoring a page resolves system mode against the current OS preference',()=>{
 const b=boot();b.media.matches=true;b.window.dispatchEvent(new Event('pageshow'));assert.equal(b.api.resolved,'dark');
 assert.equal(b.meta.content,'#131110');
});

// 1.182: a custom highlight colour and the Brightness slider.
const css=fs.readFileSync(new URL('../public/app.css',import.meta.url),'utf8');
const lin=c=>{c/=255;return c<=0.04045?c/12.92:((c+0.055)/1.055)**2.4;};
const lum=h=>{const [r,g,b]=[1,3,5].map(i=>lin(parseInt(h.slice(i,i+2),16)));return 0.2126*r+0.7152*g+0.0722*b;};
const cr=(a,b)=>{const x=lum(a),y=lum(b);return (Math.max(x,y)+0.05)/(Math.min(x,y)+0.05);};
const PAPER={dark:{bg:'#131110',surface:'#1D1A18',raised:'#272322',text:'#EDE7E0'},light:{bg:'#FAF8F5',surface:'#F2EEE8',raised:'#E8E2DA',text:'#28221E'}};
const SHADE_VARS=['--clay','--clay-deep','--bubble-text','--on-accent'];
test('the presets in theme.js are the ones in app.css, and a preset in the middle leaves app.css alone',()=>{
 const block=sel=>{const i=css.indexOf(sel+' {');assert.ok(i>=0,sel);return css.slice(i,css.indexOf('}',i));};
 const token=(sel,name)=>block(sel).match(new RegExp(name+':\\s*(#[0-9A-Fa-f]{6})'))?.[1].toUpperCase();
 const dark=':root',light=':root[data-theme="light"]',api=boot().api;
 const want={
  dark:{clay:[token(dark,'--clay'),token(dark,'--clay-deep'),token(dark,'--bubble-text')],blue:[token(dark,'--accent-blue'),token(':root[data-accent="blue"]','--clay-deep'),token(dark,'--bubble-text')],purple:[token(dark,'--accent-purple'),token(':root[data-accent="purple"]','--clay-deep'),token(dark,'--bubble-text')]},
  light:{clay:[token(light,'--clay'),token(light,'--clay-deep'),token(light,'--bubble-text')],blue:[token(light,'--accent-blue'),token(':root[data-theme="light"][data-accent="blue"]','--clay-deep'),token(':root[data-theme="light"][data-accent="blue"]','--bubble-text')],purple:[token(light,'--accent-purple'),token(':root[data-theme="light"][data-accent="purple"]','--clay-deep'),token(':root[data-theme="light"][data-accent="purple"]','--bubble-text')]},
 };
 for(const mode of ['dark','light']){
  for(const name of ['bg','surface','raised','text'])assert.equal(token(mode==='dark'?dark:light,'--'+name),PAPER[mode][name],`${mode} --${name}`);
  for(const key of ['clay','blue','purple']){
   const s=api.shades(mode,key,null,0);
   assert.deepEqual([s.clay,s.deep,s.bubble,s.on],[...want[mode][key],token(mode==='dark'?dark:light,'--on-accent')],`${mode} ${key}`);
  }
 }
 const b=boot({saved:{'pc-theme':'"dark"','pc-accent':'"purple"'}});
 assert.deepEqual(SHADE_VARS.filter(v=>v in b.set),[],'a preset at Standard sets nothing on the page');
 assert.equal(b.api.level,0);assert.equal(b.root.dataset.accent,'purple');
});
test('every colour at every Brightness step keeps the contrast the presets keep, in light and dark',()=>{
 const api=boot().api,colours=[];
 for(let h=0;h<360;h+=15)for(const [s,l] of [[100,50],[100,25],[100,85],[45,55],[20,40],[90,12]]){
  const a=s/100*Math.min(l/100,1-l/100),f=n=>{const k=(n+h/30)%12;return Math.round(255*(l/100-a*Math.max(-1,Math.min(k-3,9-k,1)))).toString(16).padStart(2,'0');};
  colours.push('#'+f(0)+f(8)+f(4));
 }
 colours.push('#000000','#ffffff','#808080','#ffff00','#0000ff','#ff0000','#00ff00');
 let checked=0;
 for(const mode of ['dark','light'])for(const [key,hex] of [['clay'],['blue'],['purple'],...colours.map(c=>['custom',c])])for(let n=-api.levelMax;n<=api.levelMax;n++){
  const s=api.shades(mode,key,hex,n),p=PAPER[mode],at=`${mode} ${hex||key} at ${n}: ${JSON.stringify(s)}`;
  for(const v of [s.clay,s.deep,s.bubble,s.on])assert.match(v,/^#[0-9A-F]{6}$/,at);
  for(const other of [p.bg,p.surface,p.raised,s.on,s.deep])assert.ok(cr(s.clay,other)>=4.5,`accent on ${other}, ${at}`);
  assert.ok(cr(s.bubble,s.deep)>=7,`bubble text, ${at}`);assert.ok(cr(p.text,s.deep)>=7,`page text on the tint, ${at}`);
  checked++;
 }
 assert.ok(checked>3000);
});
// Perceived lightness and colourfulness (OKLab), which is what the slider is felt as. Contrast luminance wobbles a
// little as colour is added at the same lightness, so it is the wrong ruler for "one way".
const lab=h=>{const [r,g,b]=[1,3,5].map(i=>lin(parseInt(h.slice(i,i+2),16)));
 const l=Math.cbrt(0.4122214708*r+0.5363325363*g+0.0514459929*b),m=Math.cbrt(0.2119034982*r+0.6806995451*g+0.1073969566*b),q=Math.cbrt(0.0883024619*r+0.2817188376*g+0.6299787005*b);
 return {L:0.2104542553*l+0.793617785*m-0.0040720468*q,C:Math.hypot(1.9779984951*l-2.428592205*m+0.4505937099*q,0.0259040371*l+0.7827717662*m-0.808675766*q)};};
test('Brightness moves the accent and the tint behind your own messages together, one way',()=>{
 const api=boot().api,near=0.004;
 for(const [key,hex] of [['clay'],['blue'],['purple'],['custom','#35A99B'],['custom','#C2187A'],['custom','#FFE600'],['custom','#3344AA']])for(const mode of ['dark','light']){
  const row=[...Array(11)].map((_,i)=>api.shades(mode,key,hex,i-5)),who=`${mode} ${hex||key}`;
  for(let i=1;i<11;i++){
   const [a0,a1,d0,d1]=[row[i-1].clay,row[i].clay,row[i-1].deep,row[i].deep].map(lab),at=`${who} from ${i-6} to ${i-5}`;
   // The accent never gets darker going up, and it changes at every step: lighter where there is room, more colour where not.
   assert.ok(a1.L>=a0.L-near,`the accent never gets darker going up, ${at}`);
   // The tint follows it: brighter on dark paper, stronger (further from the paper) on light paper.
   if(mode==='dark')assert.ok(d1.L>d0.L-near&&(d1.L>d0.L+near||d1.C>d0.C),`the tint gets brighter, ${at}`);
   else assert.ok(d1.L<d0.L+near&&(d1.L<d0.L-near||d1.C>d0.C),`the tint gets stronger, ${at}`);
  }
  const [lowA,highA,lowD,highD]=[row[0].clay,row[10].clay,row[0].deep,row[10].deep].map(lab);
  assert.ok(highA.L-lowA.L>0.1||highA.C-lowA.C>0.02,`${who}: the two ends of the slider are plainly different accents`);
  assert.ok(Math.abs(highD.L-lowD.L)>0.05,`${who}: and plainly different tints`);
 }
 // The colour picked is the colour shown where it can already be read.
 assert.equal(api.shades('dark','custom','#D97757',0).clay,'#D97757');
 assert.equal(api.shades('light','custom','#1D4E89',0).clay,'#1D4E89');
});
test('a custom colour and Brightness are saved, applied to the page, shared with other windows and survive bad values',()=>{
 const b=boot({saved:{'pc-theme':'"dark"'}});
 b.api.setLevel(3);
 assert.equal(b.storage['pc-accent-level'],'3');assert.deepEqual(SHADE_VARS.filter(v=>v in b.set),SHADE_VARS,'a preset off Standard sets all four shades');
 const up=b.api.shades('dark','clay',null,3);assert.deepEqual([b.set['--clay'],b.set['--clay-deep'],b.set['--bubble-text'],b.set['--on-accent']],[up.clay,up.deep,up.bubble,up.on]);
 b.api.setLevel(0);assert.deepEqual(SHADE_VARS.filter(v=>v in b.set),[],'back at Standard nothing is left on the page');
 b.api.setCustom('#00c2ff');
 assert.deepEqual([b.api.accent,b.api.custom,b.root.dataset.accent,b.storage['pc-accent'],b.storage['pc-accent-custom']],['custom','#00C2FF','custom','"custom"','"#00C2FF"']);
 assert.equal(b.set['--clay'],b.api.shades('dark','custom','#00C2FF',0).clay);assert.equal(b.set['--accent-custom'],b.set['--clay']);
 b.api.setPreference('light');assert.equal(b.set['--clay'],b.api.shades('light','custom','#00C2FF',0).clay,'the other colour mode gets its own shades');
 for(const bad of ['red','#12','#GGGGGG',null,'javascript:1','#00c2ff;x'])b.api.setCustom(bad);
 assert.equal(b.api.custom,'#00C2FF','a value that is not a colour is ignored');
 b.api.setLevel(99);assert.equal(b.api.level,5);b.api.setLevel(-99);assert.equal(b.api.level,-5);b.api.setLevel('x');assert.equal(b.api.level,0);
 b.api.setAccent('blue');assert.deepEqual(SHADE_VARS.filter(v=>v in b.set),[],'a preset replaces the custom shades');assert.equal(b.api.custom,'#00C2FF','and the custom colour is kept for next time');
 // Another window changed it.
 b.storage['pc-accent']='"custom"';b.storage['pc-accent-custom']='"#FF0080"';b.storage['pc-accent-level']='-2';
 const event=new Event('storage');event.storageArea=b.storage;event.key='pc-accent-level';
 b.window.dispatchEvent(event);
 assert.deepEqual([b.api.accent,b.api.custom,b.api.level],['custom','#FF0080',-2]);assert.equal(b.set['--clay'],b.api.shades('light','custom','#FF0080',-2).clay);
 // Saved values that are not what they should be start from the defaults.
 const c=boot({saved:{'pc-theme':'"dark"','pc-accent':'"custom"','pc-accent-custom':'"url(x)"','pc-accent-level':'"lots"'}});
 assert.deepEqual([c.api.accent,c.api.custom,c.api.level],['custom','#35A99B',0]);assert.match(c.set['--clay'],/^#[0-9A-F]{6}$/);
 const blocked=boot({blocked:true});blocked.api.setCustom('#123456');blocked.api.setLevel(2);assert.deepEqual([blocked.api.accent,blocked.api.level],['custom',2],'without storage it still works for this window');
});
