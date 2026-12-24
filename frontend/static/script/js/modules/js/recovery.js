// Local presentation only. Do not initialize a session or repeat the failed request.
window.PosnicPro = window.PosnicPro || {};
(function () {
    let code;
    try {
        code = localStorage.getItem('language_code') ||
            (localStorage.getItem('language_herf') || '').split('_')[0];
    } catch (_) { return; }
    if (!code || code === 'en' || !/^[a-z]{2}(-[A-Za-z]{2,4})?$/.test(code)) return;
    fetch('languages/' + code + '.json').then(response => response.ok ? response.json() : null)
        .then(dict => {
            if (!dict || !dict[document.querySelector('h1').dataset.t]) return;
            document.documentElement.lang = code;
            document.documentElement.dir = /^(ar|fa|he|ur)(-|$)/.test(code) ? 'rtl' : 'ltr';
            document.querySelectorAll('[data-t]').forEach(node => {
                const text = dict[node.dataset.t];
                if (typeof text === 'string' && text.trim()) node.textContent = text;
            });
            document.title = document.querySelector('h1').textContent + ' | Posnic';
        }).catch(() => {}); // The HTML remains usable offline.
})();
