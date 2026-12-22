// Shared by the Classic and Modern browser print frames.
window.posnicWaitForPrintAssets = function (doc) {
    // Print frames live off screen. Lazy images will never enter the
    // viewport, and a fixed delay can print before a remote logo arrives.
    return new Promise(function (resolve, reject) {
        var cleanups = [];
        var timer = setTimeout(function () { finish(new Error('Print assets timed out')); }, 15000);
        var finished = false;
        function finish(error) {
            if (finished) { return; }
            finished = true;
            clearTimeout(timer);
            cleanups.forEach(function (cleanup) { cleanup(); });
            if (error) { reject(error); } else { resolve(); }
        }
        function loaded(element, ready) {
            return new Promise(function (done, fail) {
                function onLoad() { done(); }
                function onError() { fail(new Error('Could not load a print asset')); }
                element.addEventListener('load', onLoad);
                element.addEventListener('error', onError);
                cleanups.push(function () {
                    element.removeEventListener('load', onLoad);
                    element.removeEventListener('error', onError);
                });
                if (ready()) { done(); }
            });
        }
        var pending = Array.from(doc.images).filter(function (img) {
            return !!img.getAttribute('src');
        }).map(function (img) {
            img.removeAttribute('loading');
            img.removeAttribute('decoding');
            img.loading = 'eager';
            if (img.complete && !img.naturalWidth) {
                return Promise.reject(new Error('Could not load a receipt image'));
            }
            return loaded(img, function () { return img.complete && img.naturalWidth > 0; }).then(function () {
                return img.decode ? img.decode() : undefined;
            });
        });
        Array.from(doc.querySelectorAll('link[rel="stylesheet"]')).forEach(function (link) {
            pending.push(loaded(link, function () { return !!link.sheet; }));
        });
        Promise.all(pending).then(function () {
            // A newly loaded stylesheet can introduce fonts after the old
            // fonts.ready promise has resolved. Force layout, then wait.
            doc.body.getBoundingClientRect();
            return doc.fonts ? doc.fonts.ready : undefined;
        }).then(function () { finish(); }, finish);
    });
};
