// The desktop host supplies the bridge and hides custom controls on macOS.
export function mountDesktop(root, bridge = window.electronAPI) {
    const api = bridge?.window;
    if (!api) return () => {};
    const document = root.ownerDocument;
    const {MutationObserver} = document.defaultView;
    const bar = document.createElement('div');
    bar.className = 'posnic-titlebar modern-titlebar';
    bar.innerHTML = `
        <span></span>
        <button type="button" hidden>Switch shop</button>
        <div class="posnic-window-controls">
            <button type="button" aria-label="Minimise"><svg viewBox="0 0 16 16"><path d="M2 8h12"/></svg></button>
            <button type="button" aria-label="Maximise"><svg viewBox="0 0 16 16"><path/></svg></button>
            <button type="button" aria-label="Close"><svg viewBox="0 0 16 16"><path d="m3 3 10 10M3 13 13 3"/></svg></button>
        </div>`;
    const [shop,min,max,close] = bar.querySelectorAll('button');
    const title = bar.querySelector('span');
    title.textContent = document.title;
    const label = (button,text) => {
        button.setAttribute('aria-label',text);
        button.title = text;
    };
    const paint = maximized => {
        label(max,maximized ? 'Restore down' : 'Maximise');
        max.querySelector('path').setAttribute('d',maximized ?
            'M5 5V2h9v9h-3M2 5h9v9H2Z' : 'M2.5 2.5h11v11h-11Z');
    };
    const invoke = async fn => {
        try { await fn(); }
        catch { document.querySelector('#notice').textContent = 'Window action unavailable. Try again.'; }
    };
    min.onclick = () => invoke(() => api.minimize());
    max.onclick = () => invoke(() => api.maximize());
    close.onclick = () => invoke(() => api.close());
    label(min,'Minimise');
    label(close,'Close');
    paint(false);
    root.before(bar);
    let changed = false;
    const off = api.onMaximizeChange(maximized => { changed = true; paint(maximized); });
    api.isMaximized().then(state => {
        if (bar.isConnected && !changed) paint(state);
    }).catch(() => {});
    const sync = () => { shop.disabled = !root.querySelector('#classic:enabled'); };
    const observer = new MutationObserver(sync);
    if (bridge.install?.currentShop) {
        bridge.install.currentShop().then(info => {
            if (!bar.isConnected || !info?.multiple) return;
            shop.title = info.name;
            shop.setAttribute('aria-label','Switch shop, current shop ' + info.name);
            shop.hidden = false;
            sync();
            observer.observe(root,{childList:true,subtree:true,attributes:true,attributeFilter:['disabled']});
            shop.onclick = () => {
                sync();
                if (!shop.disabled) invoke(() => bridge.install.manageShops());
            };
        }).catch(() => {});
    }
    return () => {
        observer.disconnect();
        off?.();
        bar.remove();
    };
}
