const assert = require('node:assert/strict');

// No physical device access. The browser renders a local canvas stream.
// The detector returns controlled results so timing and cancellation are repeatable.
exports.install = function install() {
    if (location.pathname !== '/' && !location.pathname.endsWith('/modern.html')) return;
    const state = window.testCamera = {calls:[],tracks:[],mode:'deny',codes:[],active:0,peak:0};
    function stream() {
        const canvas = document.createElement('canvas');
        canvas.width = 640;
        canvas.height = 360;
        const context = canvas.getContext('2d');
        const media = canvas.captureStream(12);
        const track = media.getVideoTracks()[0];
        state.tracks.push(track);
        const timer = setInterval(()=>{
            if (track.readyState==='ended') return clearInterval(timer);
            context.fillStyle = '#2a3b4b';
            context.fillRect(0,0,640,360);
            context.fillStyle = 'white';
            context.fillRect(94,72,452,216);
            context.fillStyle = '#172130';
            for (let x=128;x<514;x+=12) context.fillRect(x,98,(x%7)+2,114);
            context.font = '22px sans-serif';
            context.textAlign = 'center';
            context.fillText('Simulated camera',320,256);
        },80);
        return media;
    }
    Object.defineProperty(navigator,'mediaDevices',{value:{
        async getUserMedia(constraints) {
            state.calls.push(constraints);
            if (state.mode==='deny') throw new DOMException('Fixture','NotAllowedError');
            if (state.mode==='hold') await new Promise(resolve=>{state.release=resolve;});
            return stream();
        }
    }});
    window.BarcodeDetector = class {
        async detect(video) {
            if (video.readyState<2) throw Error('No frame');
            state.peak = Math.max(++state.active,state.peak);
            try {
                if (state.mode==='pending') await new Promise(resolve=>{state.finish=resolve;});
                if (state.mode==='fail') throw Error('Detector unavailable');
                return state.codes.map(rawValue=>({rawValue}));
            } finally { state.active--; }
        }
    };
};

exports.exercise = async ({page,desktop,key,capture,alt})=>{
    const mode = (value,codes=[])=>page.evaluate((value,codes)=>{
        window.testCamera.mode=value;
        window.testCamera.codes=codes;
    },value,codes);
    const stopped = n=>page.waitForFunction(n=>testCamera.tracks.length===n &&
        testCamera.tracks.every(t=>t.readyState==='ended'),{},n);
    const query = '#scan-camera';
    assert.equal(await page.evaluate(()=>testCamera.calls.length),0);
    assert.equal(await page.$eval(query,e=>e.hidden),desktop);
    await alt('/');
    assert.equal(await page.$eval('.guide-list',e=>e.innerText.includes('Scan with camera')),!desktop);
    await capture('camera-guide');
    await key('Escape');
    await alt('b');
    if (desktop) {
        assert.equal(await page.$('#camera'),null);
        assert.equal(await page.evaluate(()=>testCamera.calls.length),0);
        console.log('PASS desktop camera absent with simulated browser APIs');
        return;
    }
    await page.waitForFunction(()=>document.querySelector('#camera p').textContent.includes('denied'));
    await capture('denied');
    await mode('hold');
    await page.click('#camera-retry');
    await page.waitForFunction(()=>!!testCamera.release);
    await key('Escape');
    await page.evaluate(()=>testCamera.release());
    await stopped(1);
    assert.equal(await page.$('#camera[open]'),null);
    await mode('pending',['5011397027414']);
    await page.click(query);
    await page.waitForFunction(()=>!!testCamera.finish);
    await key('F1');
    assert.equal(await page.$eval('.sale-keytip',e=>e.innerText),'Esc');
    await key('Escape');
    assert.ok(await page.$('#camera[open]'));
    await page.click('#camera-close');
    await page.evaluate(()=>testCamera.finish());
    await stopped(2);
    assert.equal(await page.$('.lines > div'),null);
    await mode('fail');
    await page.click(query);
    await page.waitForSelector('#camera-retry',{visible:true});
    await stopped(3);
    await mode('scan');
    await page.click('#camera-retry');
    await page.waitForSelector('#camera video',{visible:true});
    await page.evaluate(()=>testCamera.tracks.at(-1).dispatchEvent(new Event('ended')));
    await stopped(4);
    await page.waitForFunction(()=>document.querySelector('#camera p').textContent.includes('disconnected'));
    await page.click('#camera-retry');
    await page.waitForSelector('#camera video',{visible:true});
    await page.evaluate(()=>window.dispatchEvent(new Event('pagehide')));
    await stopped(5);
    assert.equal(await page.$('#camera[open]'),null);
    await mode('scan',['0000000000042','5011397027414']);
    await page.setViewport({width:390,height:768,hasTouch:true});
    await page.tap(query);
    await page.waitForFunction(()=>document.querySelector('#camera p').textContent.includes('Several'));
    assert.equal(await page.$('.lines > div'),null);
    await capture('multiple');
    await mode('scan',['0000000000042','0000000000042']);
    await page.waitForSelector('#barcode-picker[open]');
    await stopped(6);
    await capture('shared');
    assert.equal(await page.$$eval('#barcode-options button',els=>els.length),3);
    await page.tap('#barcode-options button:not(:disabled)');
    await page.waitForFunction(()=>!document.querySelector('[data-scanning]'));
    await page.setViewport({width:1024,height:768,hasTouch:true});
    assert.equal(await page.$eval('.lines b',e=>e.textContent),'Croissant');
    assert.equal(await page.evaluate(()=>testCamera.peak),1);
    assert.ok(await page.evaluate(()=>testCamera.calls.every(c=>c.audio===false && c.video.facingMode.ideal==='environment')));
    console.log('PASS camera denial, late permission, cancelled detection, failed detection, retry, multiple codes, shared selection, disconnect, pagehide, six tracks stopped');
};
