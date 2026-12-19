import test from 'node:test';
import assert from 'node:assert/strict';
import { cameraAvailable } from '../camera.mjs';

test('camera discovery needs a secure web host with both APIs and never requests media', () => {
    let requests = 0;
    const host = {
        isSecureContext:true,
        navigator:{userAgent:'Browser', mediaDevices:{getUserMedia(){ requests++; }}},
        BarcodeDetector:class {}
    };
    assert.equal(cameraAvailable(host), true);
    for (const overrides of [
        {isSecureContext:false}, {electronAPI:{}}, {BarcodeDetector:undefined},
        {navigator:{...host.navigator,userAgent:'Browser Electron/42.0'}},
        {navigator:{userAgent:'Browser'}}
    ]) assert.equal(cameraAvailable({...host,...overrides}), false);
    assert.equal(requests, 0);
});
