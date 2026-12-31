import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';
import { JSDOM } from 'jsdom';
import * as React from 'react';

import * as jsx from 'react/jsx-runtime';
import * as icons from 'lucide-react';

test('desktop sends, mobile copies, administrator can copy and delete', async () => {
  const { window } = new JSDOM('<div id="root"></div>', { pretendToBeVisual:true });
  const { document } = window;
  Object.assign(globalThis,{window,document,IS_REACT_ACT_ENVIRONMENT:true});
  const dependencies = { react:React,'react/jsx-runtime':jsx,'lucide-react':icons,'./clipboard.css':{} };
  const code = readFileSync(new URL('../clipboard/Clipboard.tsx',import.meta.url),'utf8');
  const exports = {};
  vm.runInNewContext(ts.transpileModule(code,{compilerOptions:{
    module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX
  }}).outputText,{exports,require:key=>dependencies[key],window,document});
  const {createRoot}=await import('react-dom/client');const root=createRoot(document.getElementById('root'));
  let items=[], copied='', reads=0, unchanged=0;
  const timers=[];
  window.setTimeout=window.setInterval=(fn,ms)=>{timers.push(ms);return timers.length;};
  async function checkIdle(){
    const before=reads;
    await React.act(async()=>{document.dispatchEvent(new window.Event('visibilitychange'));});
    assert.equal(reads,before);
    assert.deepEqual(timers,[]);
  }
  const render=(device,refreshKey=0)=>React.act(async()=>{
    root.render(jsx.jsx(exports.Clipboard,{
      device,refreshKey,windowActions:device==='desktop'?jsx.jsx('button',{'aria-label':'Pin'}):null,connect:async()=>({url:'https://example.test',key:'sample'}),
      ownerLabel:device==='admin'?'Alice':undefined,copy:async text=>{copied=text;},
      transport:async(_url,init)=>{
        assert.equal(init.headers.Authorization,device==='admin'?undefined:'Bearer sample');
        if(device==='admin' && init.method==='DELETE')assert.equal(init.headers['X-Share-CSRF'],'1');
        if(init.method==='GET')reads++;
        if(init.method==='DELETE')items=items.filter(item=>!_url.endsWith('/'+item.id));
        if(init.method==='POST')items=[{...JSON.parse(init.body),id:'a',created:Date.now()}];
        const version='v-'+items.map(item=>item.id).join('-');
        if(init.method==='GET' && new URL(_url).searchParams.get('version')===version){
          unchanged++;
          return Response.json({version});
        }
        return Response.json({items,version});
      }
    },device));
  });
  try {
    await render('desktop');
    const input=document.querySelector('textarea');
    await React.act(async()=>{
      Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype,'value').set.call(input,'<b>private</b>');
      input.dispatchEvent(new window.Event('input',{bubbles:true}));
    });
    const beforeReopen=reads;
    await render('desktop',1);
    assert.equal(reads,beforeReopen+1);
    assert.equal(document.querySelector('textarea').value,'<b>private</b>');
    assert.ok(document.querySelector('[data-tauri-drag-region] [aria-label="Pin"]'));
    await React.act(async()=>document.querySelector('.clip-send').click());
    await render('mobile');
    assert.equal(document.querySelector('[data-tauri-drag-region]'),null);
    await React.act(async()=>document.querySelector('.clip-row button').click());
    assert.equal(copied,'<b>private</b>');
    await render('admin');
    await checkIdle();
    assert.equal(document.querySelector('.clip-content').textContent,copied);
    assert.equal(document.querySelector('textarea, .clip-content b'),null);

    const click=selector=>React.act(async()=>document.querySelector(selector).click());
    copied='';
    await click('.clip-row button');
    assert.equal(copied,'<b>private</b>');
    await click('[aria-label="删除记录"]');
    assert.match(document.querySelector('.clip-row').textContent,/Alice/);
    assert.equal(items.length,1);
    await click('[aria-label="删除记录"]');
    assert.equal(items.length,0);
    for(const device of ['desktop','mobile','admin']){
      items=[{id:'a',device,content:'text',name:'',created:1}];
      await render(device);
      await checkIdle();
      const before=unchanged;
      await click('[data-clip-title] button');
      assert.equal(unchanged,before+1);
      assert.equal(document.querySelector('.clip-content').textContent,'text');
      items.push({id:'b',device,content:'',name:'other.pdf',bytes:42,created:2});
      await click('[data-clip-title] button');
      assert.equal(document.querySelectorAll('.clip-row').length,2);
      await click('[data-clip-title] button');
      assert.equal(unchanged,before+2);
      assert.equal(document.querySelectorAll('.clip-row').length,2);
      await click('.clip-actions button[aria-pressed]:nth-child(2)');
      assert.equal(document.querySelectorAll('.clip-row').length,1);
      await click('[data-clip-title] .clip-danger');
      await click('.clip-confirm button');
      assert.equal(items.length,2);
      await click('[data-clip-title] .clip-danger');
      items.push({id:'c',device,content:'later',name:'',created:3});
      await click('.clip-confirm .clip-danger');
      assert.deepEqual(items.map(x=>x.id),['c']);
      assert.equal(document.querySelector('.clip-content').textContent,'later');
    }
  } finally {
    await React.act(async()=>root.unmount());
    window.close();
  }
});
