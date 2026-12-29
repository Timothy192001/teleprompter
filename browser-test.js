const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const os = require('node:os');
const { spawn } = require('node:child_process');

const chromePath = process.env.CHROME_PATH || '/usr/bin/google-chrome';
const screenshotDir = process.env.SCREENSHOT_DIR || '';
const delay = ms => new Promise(r => setTimeout(r, ms));

async function main() {
  const server = http.createServer((req, res) => {
    res.writeHead(200, {'Content-Type':'text/html; charset=utf-8'});
    res.end(fs.readFileSync(path.join(__dirname, 'index.html')));
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const url = 'http://127.0.0.1:' + server.address().port + '/';
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'teleprompter-chrome-'));
  const chrome = spawn(chromePath, [
    '--headless=new','--no-sandbox','--disable-gpu','--disable-dev-shm-usage',
    '--no-first-run','--no-default-browser-check','--remote-debugging-port=0',
    '--user-data-dir='+profile,'--use-fake-ui-for-media-stream',
    '--use-fake-device-for-media-stream','--autoplay-policy=no-user-gesture-required','about:blank'
  ], {stdio:'ignore'});
  let ws;
  try {
    let port;
    for(let i=0;i<100;i++){
      try { port=fs.readFileSync(path.join(profile,'DevToolsActivePort'),'utf8').split('\n')[0]; if(port)break; }catch(_){}
      await delay(100);
    }
    assert.ok(port,'Chrome started');
    const targets=await(await fetch('http://127.0.0.1:'+port+'/json')).json();
    ws=new WebSocket(targets.find(t=>t.type==='page').webSocketDebuggerUrl);
    await new Promise((resolve,reject)=>{ws.onopen=resolve;ws.onerror=reject;});
    let id=0;
    const pending=new Map(),errors=[],external=[];
    ws.onmessage=e=>{
      const msg=JSON.parse(e.data);
      if(msg.id&&pending.has(msg.id)){
        const p=pending.get(msg.id);pending.delete(msg.id);
        if(msg.error)p.reject(new Error(JSON.stringify(msg.error)));else p.resolve(msg.result);
      }
      if(msg.method==='Runtime.exceptionThrown')errors.push(msg.params.exceptionDetails.exception?.description||msg.params.exceptionDetails.text);
      if(msg.method==='Runtime.consoleAPICalled'&&msg.params.type==='error')errors.push(JSON.stringify(msg.params.args));
      if(msg.method==='Network.requestWillBeSent'){
        const u=msg.params.request.url;
        if(!u.startsWith(url)&&!u.startsWith('data:')&&!u.startsWith('blob:')&&u!=='about:blank')external.push(u);
      }
    };
    const send=(method,params={})=>new Promise((resolve,reject)=>{
      const n=++id;pending.set(n,{resolve,reject});ws.send(JSON.stringify({id:n,method,params}));
    });
    const ev=async expression=>{
      const r=await send('Runtime.evaluate',{expression,awaitPromise:true,returnByValue:true,userGesture:true});
      if(r.exceptionDetails)throw new Error(r.exceptionDetails.exception?.description||r.exceptionDetails.text);
      return r.result.value;
    };
    const wait=async(expression,label=expression)=>{
      for(let i=0;i<60;i++){if(await ev(expression))return;await delay(100);}
      throw new Error('Timed out: '+label+' ; '+JSON.stringify({errors,external,state:await ev("[location.href,document.readyState,document.querySelector('#script').innerHTML]"),html:await ev("document.documentElement.outerHTML.length")}));
    };
    const click=selector=>ev('document.querySelector('+JSON.stringify(selector)+').click()');
    const current=()=>ev("Number(document.querySelector('.current').dataset.index)");
    const word=()=>ev("document.querySelector('.current').textContent");
    const say=text=>ev('__say('+JSON.stringify(text)+')');
    const key=async(key,code=key)=>{
      const codes={ArrowRight:39,ArrowLeft:37,ArrowUp:38,ArrowDown:40,' ':32,Home:36};
      await send('Input.dispatchKeyEvent',{type:'keyDown',key,code,windowsVirtualKeyCode:codes[key]});
      await send('Input.dispatchKeyEvent',{type:'keyUp',key,code,windowsVirtualKeyCode:codes[key]});
    };
    let initId;
    async function load(script,vp){
      if(initId)await send('Page.removeScriptToEvaluateOnNewDocument',{identifier:initId});
      initId=script?(await send('Page.addScriptToEvaluateOnNewDocument',{source:script})).identifier:null;
      await send('Emulation.setDeviceMetricsOverride',{width:vp[0],height:vp[1],deviceScaleFactor:1,mobile:vp[0]<900});
      await send('Page.navigate',{url:'about:blank'});
      await send('Page.navigate',{url});
      await wait("location.href.startsWith('http://') && document.readyState==='complete' && !!document.querySelector('#script .w')");
    }
    async function screenshot(name){
      if(!screenshotDir)return;
      fs.mkdirSync(screenshotDir,{recursive:true});
      const r=await send('Page.captureScreenshot',{format:'png'});
      fs.writeFileSync(path.join(screenshotDir,name+'.png'),Buffer.from(r.data,'base64'));
    }
    async function loadFile(name,content){
      await click('#editBtn');
      await ev('(()=>{const dt=new DataTransfer();dt.items.add(new File(['+JSON.stringify(content)+'],'+JSON.stringify(name)+'));const f=document.querySelector("#fileInput");f.files=dt.files;f.dispatchEvent(new Event("change",{bubbles:true}));})()');
    }

    await send('Page.enable');await send('Runtime.enable');await send('Network.enable');
    await send('Browser.grantPermissions',{origin:url.slice(0,-1),permissions:['videoCapture','audioCapture']});

    const mock=[
      'class FakeRecognition {',
      'constructor(){this.processLocally=false;window.__recs=window.__recs||[];window.__recs.push(this);}',
      'static async available(){return "available";}',
      'start(){setTimeout(()=>{if(this.aborted)return;',
      'if(this.processLocally&&localStorage.getItem("__failLocal")){this.onerror&&this.onerror({error:"language-not-supported"});this.onend&&this.onend();return;}',
      'this.onstart&&this.onstart();},0);}',
      'abort(){this.aborted=true;} stop(){this.abort();}',
      '}',
      'window.SpeechRecognition=FakeRecognition;window.webkitSpeechRecognition=FakeRecognition;',
      'window.__rec=()=>window.__recs[window.__recs.length-1];',
      'window.__say=(text,final=false)=>{const r=__rec();const result=[{transcript:text}];result.isFinal=final;r.onresult({resultIndex:0,results:[result]});};'
    ].join('\n');

    await load('',[390,844]);
    await ev('localStorage.clear()');
    await wait("document.querySelector('#video').videoWidth>0",'real camera');
    console.log('Native browser speech API:',await ev("typeof(window.SpeechRecognition||window.webkitSpeechRecognition)"));

    for(const vp of [[390,844],[844,390],[1920,1200]]){
      await load(mock,vp);await ev('localStorage.clear()');await load(mock,vp);
      await wait("document.querySelector('#video').videoWidth>0 && document.querySelector('#cameraMessage').hidden",'camera');
      await delay(150);
      const inspectCamera=()=>ev(`(()=>{
        const v=document.querySelector('#video'),c=document.querySelector('#camera').getBoundingClientRect();
        const r=document.querySelector('#reader').getBoundingClientRect(),w=document.querySelector('.w.current');
        const wr=w.getBoundingClientRect(),cs=getComputedStyle(v);
        const area=document.querySelector('#cameraArea').getBoundingClientRect();
        const toolbar=document.querySelector('#toolbar').getBoundingClientRect();
        const btn=document.querySelector('#cameraSizeBtn').getBoundingClientRect();
        const ratio=v.videoWidth && v.videoHeight ? v.videoWidth/v.videoHeight : 3/4;
        const contentWidth=cs.objectFit==='cover' ? Math.max(c.width,c.height*ratio) : Math.min(c.width,c.height*ratio);
        const contentHeight=contentWidth/ratio;
        return {cameraTop:c.top,cameraBottom:c.bottom,cameraLeft:c.left,cameraRight:c.right,
          cameraWidth:c.width,cameraHeight:c.height,widthRatio:c.width/innerWidth,
          centerOffset:Math.abs(c.left+c.width/2-innerWidth/2),
          videoWidth:v.videoWidth,videoHeight:v.videoHeight,contentWidth,contentHeight,
          radius:parseFloat(getComputedStyle(document.querySelector('#camera')).borderRadius),
          cameraRatio:c.height/innerHeight,readerTop:r.top,readerHeight:r.height,readerRatio:r.height/innerHeight,
          areaBottom:area.bottom,remaining:innerHeight-area.height-toolbar.height,
          buttonLeft:btn.left,buttonRight:btn.right,
          lineRatio:(wr.top+wr.height/2-r.top)/r.height,font:parseFloat(getComputedStyle(document.querySelector('#script')).fontSize),
          objectFit:cs.objectFit,muted:v.muted,playsinline:v.playsInline,live:v.srcObject.getVideoTracks()[0].readyState,
          overflow:document.documentElement.scrollWidth>innerWidth,toolbarBottom:toolbar.bottom,
          height:innerHeight};
      })()`);
      const checkCamera=i=>{
        assert.ok(i.cameraRatio<=.281 && i.cameraRatio>0,JSON.stringify(i));
        assert.ok(i.widthRatio<=.451,JSON.stringify(i));
        assert.ok(i.centerOffset<=1,JSON.stringify(i));
        assert.ok(i.cameraTop>=0 && i.cameraBottom<=i.readerTop+1,JSON.stringify(i));
        assert.ok(i.radius>0);
        assert.equal(i.objectFit,'contain');
        assert.ok(Math.abs(i.cameraWidth/i.cameraHeight-i.videoWidth/i.videoHeight)<.01,JSON.stringify(i));
        assert.ok(i.contentWidth<=i.cameraWidth+1 && i.contentHeight<=i.cameraHeight+1,JSON.stringify(i));
        assert.ok(i.cameraRight<=i.buttonLeft,JSON.stringify(i));
        assert.ok(Math.abs(i.readerHeight-i.remaining)<=1,'script uses remaining space '+JSON.stringify(i));
      };
      const info=await inspectCamera();
      checkCamera(info);
      assert.ok(info.readerRatio>.5);
      assert.ok(Math.abs(info.lineRatio-1/3)<.06,JSON.stringify(info));
      assert.equal(info.muted,true);assert.equal(info.playsinline,true);
      assert.equal(info.live,'live');assert.equal(info.overflow,false);
      assert.ok(info.toolbarBottom<=info.height+1);

      // Cycle M -> L -> S -> M and check that each size preserves the whole frame.
      const seen={M:info};
      for(const size of ['L','S','M']){
        await click('#cameraSizeBtn');
        assert.equal(await ev("document.querySelector('#cameraSizeLabel').textContent"),size);
        assert.equal(await ev("JSON.parse(localStorage.getItem('timothy-teleprompter-v1')).cameraSize"),size);
        seen[size]=await inspectCamera();
        checkCamera(seen[size]);
      }
      assert.ok(seen.S.cameraHeight<seen.M.cameraHeight && seen.M.cameraHeight<seen.L.cameraHeight);
      await click('#cameraSizeBtn');await click('#cameraSizeBtn');
      await load(mock,vp);
      await wait("document.querySelector('#video').videoWidth>0 && document.querySelector('#cameraMessage').hidden",'camera reload');
      assert.equal(await ev("document.querySelector('#cameraSizeLabel').textContent"),'S','camera size persists');
      await click('#cameraSizeBtn');
      await screenshot(vp.join('x'));

      await click('#playBtn');
      await wait("document.querySelector('#status').textContent==='Listening'");
      assert.deepEqual(await ev("(()=>{const r=__rec();return [r.continuous,r.interimResults,r.lang,r.processLocally]})()"),[true,true,'en-US',true]);
      await say("Prices didn't crash");
      assert.equal(await word(),'in');
      await say("Prices didn't crash in Prince George's County. Here's what did change.");
      assert.equal(await word(),"I'm");
      await delay(650);
      assert.equal(await word(),"I'm",'pause in speech');
      const alignment=await ev("(()=>{const r=document.querySelector('#reader').getBoundingClientRect(),w=document.querySelector('.current').getBoundingClientRect();return (w.top+w.height/2-r.top)/r.height;})()");
      assert.ok(Math.abs(alignment-1/3)<.08,'current line alignment '+alignment);
      assert.ok(await ev("document.querySelector('.w').classList.contains('read')"));

      await ev("__rec().onend()");
      await wait("window.__recs.length===2 && document.querySelector('#status').textContent==='Listening'");
      await say('The median sold price');
      assert.equal(await word(),'just');
      await delay(400);
      await screenshot(vp.join('x')+'-reading');

      const before=await current();
      await say('banana');
      assert.equal(await current(),before);

      await ev("document.activeElement && document.activeElement.blur()");
      await key(' ','Space');
      assert.equal(await ev("document.querySelector('#status').textContent"),'Paused');
      assert.equal(await ev("__rec().aborted"),true);
      await key('ArrowRight');assert.equal(await current(),before+1);
      await key('ArrowLeft');assert.equal(await current(),before);
      await key('ArrowDown');assert.ok(await current()>before);
      await key('ArrowUp');
      await key(' ','Space');
      await wait("document.querySelector('#status').textContent==='Listening'");

      await click('#toggleBtn');
      assert.equal(await ev("document.querySelector('#panel').hidden"),false);
      const sizes=await ev("Array.from(document.querySelectorAll('#panel button,#toolbar button')).filter(b=>b.offsetParent).map(b=>{const r=b.getBoundingClientRect();return [b.id||b.textContent,r.width,r.height]})");
      for(const [name,w,h] of sizes)assert.ok(w>=44&&h>=44,'touch target '+name+' '+w+'x'+h);
      await screenshot(vp.join('x')+'-controls');

      const font0=await ev("parseFloat(getComputedStyle(document.querySelector('#script')).fontSize)");
      await click('#largerBtn');
      assert.ok(await ev("parseFloat(getComputedStyle(document.querySelector('#script')).fontSize)")>font0);
      await click('#smallerBtn');
      await click('#mirrorTextBtn');
      await click('#mirrorCameraBtn');
      assert.equal(await ev("getComputedStyle(document.querySelector('#content')).transform"),'matrix(-1, 0, 0, 1, 0, 0)');
      assert.equal(await ev("getComputedStyle(document.querySelector('#video')).transform"),'none');
      await click('#restartBtn');assert.equal(await current(),0);
      await wait("document.querySelector('#status').textContent==='Listening'");

      await click('#editBtn');
      assert.equal(await ev("document.querySelector('#status').textContent"),'Paused');
      await ev("document.querySelector('#editorText').value='Welcome to Brandywine.'");
      await click('#saveBtn');
      assert.equal(await word(),'Welcome');

      await loadFile('sample.md','# Notes\n\n## Teleprompter text\nLoaded **markdown** words.\n\n## Other\nHidden notes');
      await wait("document.querySelector('#editorText').value==='Loaded markdown words.'");
      await click('#saveBtn');
      assert.equal(await word(),'Loaded');

      await loadFile('sample.txt','Plain text file. '+'More words for scrolling. '.repeat(80));
      await wait("document.querySelector('#editorText').value.startsWith('Plain text file.')");
      await click('#saveBtn');

      await click('[data-mode="manual"]');
      await ev("document.querySelectorAll('.w')[5].click()");
      assert.equal(await current(),5);
      await ev("(()=>{const r=document.querySelector('#reader');r.dispatchEvent(new WheelEvent('wheel',{deltaY:300}));r.scrollTop+=300;})()");
      await delay(900);
      assert.ok(await current()>5,'manual scroll advances');

      await click('[data-mode="auto"]');
      await click('#restartBtn');
      await ev("(()=>{const s=document.querySelector('#speed');s.value='300';s.dispatchEvent(new Event('input',{bubbles:true}));})()");
      await click('#playBtn');
      await delay(900);
      assert.ok(await current()>=2,'autoscroll advances');
      await click('#playBtn');
      const stopped=await current();
      await delay(400);
      assert.equal(await current(),stopped,'autoscroll pauses');

      await load(mock,vp);
      assert.equal(await word(),'Plain');
      assert.equal(await ev("document.querySelector('#content').classList.contains('mirrored')"),true);
      assert.equal(await ev("document.querySelector('#video').classList.contains('mirrored')"),false);
      assert.equal(await ev("document.querySelector('#speed').value"),'300');
      console.log('PASS viewport',vp.join('x'),JSON.stringify({camera:(info.cameraRatio*100).toFixed(1)+'%',reader:(info.readerRatio*100).toFixed(1)+'%',font:info.font}));
    }

    await load(mock,[390,844]);
    await ev("localStorage.clear();localStorage.setItem('__failLocal','1')");
    await load(mock,[390,844]);
    await click('#playBtn');
    await wait("window.__recs && window.__recs.length===2 && document.querySelector('#status').textContent==='Listening'");
    assert.deepEqual(await ev("window.__recs.map(r=>r.processLocally)"),[true,false]);
    console.log('PASS on-device speech fallback');

    await ev("__rec().onerror({error:'not-allowed'})");
    await delay(400);
    assert.equal(await ev("document.querySelector('#status').dataset.state"),'error');
    console.log('PASS microphone permission error');

    const denied=mock+"\nif(navigator.mediaDevices)navigator.mediaDevices.getUserMedia=()=>Promise.reject(new DOMException('Denied','NotAllowedError'));\nwindow.SpeechRecognition=undefined;window.webkitSpeechRecognition=undefined;";
    await load(mock,[390,844]);await ev('localStorage.clear()');
    await load(denied,[390,844]);
    await wait("document.querySelector('#cameraText').textContent==='Camera permission denied'");
    assert.equal(await ev("document.querySelector('#status').textContent"),'No speech support');
    await ev("document.querySelectorAll('.w')[4].click()");
    assert.equal(await current(),4);
    await screenshot('fallback');
    console.log('PASS denied camera and unsupported speech');


    // Replace the camera with a generated portrait stream to verify a second aspect ratio.
    const portraitMock = mock + `
      if(navigator.mediaDevices)navigator.mediaDevices.getUserMedia=async constraints=>{
        window.__cameraConstraints=constraints;
        const canvas=document.createElement('canvas');canvas.width=360;canvas.height=480;
        const ctx=canvas.getContext('2d');
        const draw=()=>{ctx.fillStyle='#174ea6';ctx.fillRect(0,0,360,480);
          ctx.fillStyle='#ff0000';ctx.fillRect(0,0,360,40);
          ctx.fillStyle='#00ff00';ctx.fillRect(0,440,360,40);};
        draw();setInterval(draw,100);
        return canvas.captureStream(10);
      };`;
    await load(mock,[390,844]);await ev('localStorage.clear()');

    // Fallback before the camera supplies dimensions.
    const pendingMock=mock+"\nif(navigator.mediaDevices)navigator.mediaDevices.getUserMedia=()=>new Promise(()=>{});";
    await load(pendingMock,[390,844]);
    const fallback=await ev("(()=>{const r=document.querySelector('#camera').getBoundingClientRect();return r.width/r.height;})()");
    assert.ok(Math.abs(fallback-.75)<.01,'fallback aspect ratio');

    for(const vp of [[390,844],[844,390],[1920,1200]]){
      await load(portraitMock,vp);
      await wait("document.querySelector('#video').videoWidth===360 && document.querySelector('#cameraMessage').hidden",'portrait camera');
      await delay(150);
      const p=await ev("(()=>{const v=document.querySelector('#video'),r=v.getBoundingClientRect(),c=document.querySelector('#camera').getBoundingClientRect();return {vw:v.videoWidth,vh:v.videoHeight,w:r.width,h:r.height,cw:c.width,ch:c.height,fit:getComputedStyle(v).objectFit,constraints:window.__cameraConstraints.video};})()");
      assert.equal(p.fit,'contain');
      assert.ok(Math.abs(p.w/p.h-p.vw/p.vh)<.01,JSON.stringify(p));
      assert.ok(Math.abs(p.cw-p.w)<1 && Math.abs(p.ch-p.h)<1);
      assert.ok(p.w<=vp[0]*.45+1 && p.h<=vp[1]*.281);
      assert.equal(p.constraints.facingMode,'user');
      assert.equal(p.constraints.aspectRatio.ideal,vp[1]>=vp[0]?3/4:4/3);
      await screenshot(vp.join('x')+'-portrait-stream');
      console.log('PASS portrait stream',vp.join('x'),JSON.stringify({width:+p.w.toFixed(1),height:+p.h.toFixed(1)}));
    }

    assert.deepEqual(errors,[]);
    assert.deepEqual(external,[]);
    console.log('PASS no browser errors or external requests');
  } finally {
    if(ws)ws.close();
    chrome.kill('SIGTERM');
    await new Promise(r=>server.close(r));
    await delay(200);
    fs.rmSync(profile,{recursive:true,force:true});
  }
}
main().catch(err=>{console.error(err);process.exitCode=1;});
