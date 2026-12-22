// Camera frames stay in this document. Only a single decoded value reaches
// the same catalog lookup as keyboard entry. Desktop denies camera access.
export function cameraAvailable(host) {
    return !!(host.isSecureContext && !host.electronAPI && !/Electron\//i.test(host.navigator.userAgent) &&
        typeof host.BarcodeDetector === 'function' &&
        typeof host.navigator.mediaDevices?.getUserMedia === 'function');
}

export function mountCamera(root, { on, signal, submit, setActive }) {
    if (!cameraAvailable(window)) return;
    const trigger = root.querySelector('#scan-camera');
    const dialog = document.createElement('dialog');
    dialog.id = 'camera';
    dialog.setAttribute('aria-labelledby','camera-title');
    dialog.innerHTML = `
        <h2 id="camera-title">Scan a barcode</h2>
        <video muted playsinline aria-label="Live camera preview"></video>
        <p aria-live="polite"></p>
        <footer><button id="camera-close" autofocus>Cancel</button>
        <button id="camera-retry" hidden>Try again</button></footer>`;
    root.append(dialog);
    const video = dialog.querySelector('video');
    const message = dialog.querySelector('p');
    const retry = dialog.querySelector('#camera-retry');
    const close = dialog.querySelector('#camera-close');
    let current;
    function release() {
        const session = current;
        current = null;
        if (!session) return;
        clearTimeout(session.timer);
        session.stream?.getTracks().forEach(track=>track.stop());
        video.srcObject = null;
    }
    function finish() {
        if (!dialog.open && !current) return;
        release();
        if (dialog.open) dialog.close();
        setActive(false);
        if (!signal.aborted && !document.hidden && !root.contains(document.activeElement)) trigger.focus();
    }
    function fail(session, reason) {
        if (current !== session) return;
        release();
        video.hidden = true;
        message.textContent = reason;
        retry.hidden = false;
        retry.focus();
    }
    async function start() {
        if (current || signal.aborted || document.hidden) return;
        const session = {};
        current = session;
        video.hidden = true;
        retry.hidden = true;
        message.textContent = 'Allow camera access to scan one product.';
        if (!dialog.open) dialog.showModal();
        setActive(true);
        close.focus();
        try {
            const detector = new window.BarcodeDetector();
            const stream = await navigator.mediaDevices.getUserMedia({
                video:{facingMode:{ideal:'environment'}}, audio:false
            });
            if (current !== session) {
                stream.getTracks().forEach(track=>track.stop());
                return;
            }
            session.stream = stream;
            for (const track of stream.getVideoTracks()) {
                track.addEventListener('ended',()=>fail(session,'Camera disconnected. Check the camera or enter a barcode.'),{once:true});
            }
            video.muted = true;
            video.srcObject = stream;
            video.hidden = false;
            message.textContent = 'Point the camera at one barcode.';
            await video.play();
            async function read() {
                if (session !== current || !dialog.open) return;
                try {
                    if (video.readyState >= 2) {
                        const results = await detector.detect(video);
                        if (session !== current || !dialog.open || document.hidden) return;
                        const values = new Set(results.map(r=>r.rawValue?.trim()).filter(Boolean));
                        if (values.size === 1) {
                            finish();
                            submit([...values][0]);
                            return;
                        }
                        const hint = values.size ? 'Several codes in view. Show only one.' : 'Point the camera at one barcode.';
                        if (message.textContent !== hint) message.textContent = hint;
                    }
                    session.timer = setTimeout(read,300);
                } catch {
                    fail(session,'Could not read the camera. Try again or enter a barcode.');
                }
            }
            await read();
        } catch (error) {
            fail(session,error.name==='NotAllowedError' ? 'Camera access was denied. Check browser permissions or enter a barcode.' :
                'Camera unavailable. Check the device or enter a barcode.');
        }
    }
    on(trigger,'click',start);
    on(retry,'click',start);
    on(close,'click',finish);
    on(dialog,'cancel',e=>{ e.preventDefault(); finish(); });
    on(dialog,'close',()=>{ if (!dialog.open && current) finish(); });
    on(document,'visibilitychange',()=>{ if (document.hidden && dialog.open) finish(); });
    on(window,'pagehide',finish);
    signal.addEventListener('abort',finish,{once:true});
    trigger.hidden = false;
}
