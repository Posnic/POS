(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.PosnicReceiptPage = factory();
}(typeof window !== 'undefined' ? window : this, function () {
  // Self-contained: Electron executes the same function in its print window.
  // Call after fonts and images load, before opening the print dialog/spooler.
  function fitDocument(doc, options) {
    var receipt = doc.querySelector('.rd-document[data-receipt-design]');
    var format = receipt ? receipt.getAttribute('data-receipt-design') : options && options.roll;
    // Legacy 100 mm queues can carry an 80 or 112 template. The physical
    // page must match the selected queue before measuring the wrapped text.
    var fourInch = options && options.roll === '100';
    if (fourInch) format = '100';
    if (!['58', '80', '100', '112'].includes(format)) return null;
    // Thermal drivers address the print head, not the edge-to-edge roll.
    // Sending an 80 mm raster to a 72 mm (576-dot) head crops its right edge;
    // centring 72 mm content on that page adds another unwanted 4 mm offset.
    // The printer itself supplies the unprintable sides of the physical roll.
    var width = { '58': 48, '80': 72, '100': 100, '112': 104 }[format];
    if (format === '80' && options && options.rollDots === 512) width = 64;
    // Reflow the design before measuring height. A preview can switch back
    // to standard paper, so remove the previous constraint on every refit.
    var headLimit = doc.getElementById('rd-print-head-limit');
    if (headLimit) headLimit.remove();
    // Chromium rounds the paper box and glyph advances independently.
    // Legacy receipts need a rounding guard. New 80 mm designs already
    // reserve 3 mm on the right, so keep their full head width like raster.
    if (receipt && (format === '80' || fourInch)) {
      headLimit = doc.createElement('style');
      headLimit.id = 'rd-print-head-limit';
      headLimit.textContent = fourInch
        ? '.rd-document[data-receipt-design]{box-sizing:border-box!important;width:99.5mm!important;max-width:99.5mm!important;margin:0!important}'
        : '.rd-document[data-receipt-design="80"]{max-width:' + (receipt.getAttribute('data-roll-insets') != null ? width : width - 0.5) + 'mm!important;}';
      // File output has no physical right-edge restriction. Redistribute the
      // same four millimetres so line wrapping and paper length stay unchanged.
      if (!fourInch && options && options.savePdf === true && receipt.hasAttribute('data-roll-insets')) {
        headLimit.textContent += '.rd-document[data-receipt-design="80"][data-roll-insets]{padding-inline:2mm!important;}';
      }
      (doc.body || doc.head).appendChild(headLimit);
    }
    // Plain HTML slips have no designer marker. Constrain their containing
    // block before measuring so auto margins cannot centre on the full roll.
    if (!receipt) {
      receipt = doc.body;
      var layout = doc.getElementById('posnic-roll-layout') || doc.createElement('style');
      layout.id = 'posnic-roll-layout';
      layout.textContent = 'html,body{box-sizing:border-box!important;width:' + width +
        'mm!important;margin:0!important;padding:0!important;min-height:0!important;height:auto!important}' +
        'body{display:flow-root!important;zoom:1!important;overflow-wrap:anywhere}';
      doc.body.appendChild(layout);
      var available = receipt.getBoundingClientRect().width;
      var required = receipt.scrollWidth;
      if (available > 0 && required > Math.ceil(available)) {
        // Keep fixed-width templates intact even on a smaller roll.
        layout.textContent += 'body{width:' + required + 'px!important;zoom:' +
          (available / required) + '!important}';
      }
    }
    // Never measure body.scrollHeight: it includes the preview/window height.
    var height = receipt.getBoundingClientRect().height;
    // A roll batch has one fixed driver form. Measure the longest page,
    // excluding the other slips, instead of feeding the whole batch per slip.
    if (receipt === doc.body) {
      var start = receipt.getBoundingClientRect().top;
      var end = start + height, longest = 0;
      for (var child of receipt.children) {
        if (child.style.breakBefore !== 'page') continue;
        var top = child.getBoundingClientRect().top;
        if (top > start && top < end) {
          longest = Math.max(longest, top - start);
          start = top;
        }
      }
      if (longest) height = Math.max(longest, end - start);
    }
    if (!Number.isFinite(height) || height <= 0) throw new Error('The receipt could not be measured.');
    // One CSS pixel of rounding tolerance; the receipt includes its own small
    // top/bottom padding. Keep long receipts paginated instead of clipping them.
    var heightMm = Math.min(3000, Math.max(20, Math.ceil((height + 1) * 25.4 / 96 * 10) / 10));
    var style = doc.getElementById('rd-fitted-paper');
    if (!style) {
      style = doc.createElement('style');
      style.id = 'rd-fitted-paper';
    }
    // A browser cannot set the driver's selected media. Chromium centres a
    // custom short CSS page on that larger sheet (e.g. an 80 x 297 mm form),
    // adding blank paper above the receipt and room for browser headers.
    // Use the selected paper in browser dialogs; only Electron also sends
    // the measured dimensions to the driver and can fit the physical page.
    // These designed rolls use the entire head, without internal gutters.
    // Restore the paper edges in files only, without rewrapping the items.
    var fileEdges = receipt !== doc.body && options && options.savePdf === true &&
      !options.usePrinterPaper && (format === '58' || format === '112');
    var pageWidth = fileEdges ? Number(format) : width;
    var pageSize = options && options.usePrinterPaper ? 'auto' : pageWidth + 'mm ' + heightMm + 'mm';
    style.textContent = '@page{size:' + pageSize + ';margin:0;}' +
      (receipt === doc.body ? '' :
        '@media print{html,body{width:' + width + 'mm!important;height:auto!important;min-height:0!important;margin:0!important;padding:0!important;}.rd-document{margin:0!important;}}');
    if (fileEdges) {
      style.textContent += '@media print{html{width:' + pageWidth +
        'mm!important}body{margin-inline:auto!important}}';
    }
    // Rendered receipts carry their base style in the body. Keep the fitted
    // dimensions last so that the base @page size:auto cannot override them.
    (doc.body || doc.head).appendChild(style);
    return { width: pageWidth * 1000, height: Math.round(heightMm * 1000) };
  }
  // Serialized into the hidden Electron window. A completed HTTP load can
  // still be an empty 404 response, so readiness must include actual content.
  async function prepareDocument(doc, expectedReceipt, options) {
    var cleanups = [], timer;
    var timeout = options && options.timeoutMs || 15000;
    function loaded(element, ready) {
      return new Promise(function (resolve, reject) {
        function done() { resolve(); }
        function failed() { reject(new Error('Could not load a receipt asset. Nothing was printed.')); }
        element.addEventListener('load', done);
        element.addEventListener('error', failed);
        cleanups.push(function () {
          element.removeEventListener('load', done);
          element.removeEventListener('error', failed);
        });
        if (ready()) resolve();
      });
    }
    try {
      await Promise.race([
        (async function () {
          // CSS can introduce fonts; reading fonts.ready before CSS arrives
          // can resolve against the old, empty FontFaceSet on the first print.
          await Promise.all(Array.from(doc.querySelectorAll('link[rel="stylesheet"]')).filter(function (link) {
            return !link.disabled;
          }).map(function (link) { return loaded(link, function () { return !!link.sheet; }); }));
          var content = expectedReceipt ? doc.querySelector('.rd-document[data-receipt-design]') : doc.body;
          if (!content) throw new Error('The receipt document did not load.');
          content.getBoundingClientRect();
          await Promise.all([
            doc.fonts ? doc.fonts.ready : Promise.resolve(),
            Promise.all(Array.from(doc.images).filter(function (img) { return !!img.getAttribute('src'); }).map(async function (img) {
              img.loading = 'eager';
              if (img.complete && !img.naturalWidth) throw new Error('Could not load a receipt image. Nothing was printed.');
              await loaded(img, function () { return img.complete && img.naturalWidth > 0; });
              if (img.decode) await img.decode();
            }))
          ]);
          if (doc.fonts && Array.from(doc.fonts).some(function (font) { return font.status === 'error'; })) {
            throw new Error('Could not load a receipt font. Nothing was printed.');
          }
          var text = (content.innerText || content.textContent || '').trim();
          var image = Array.from(content.querySelectorAll('img')).some(function (img) {
            var rect = img.getBoundingClientRect();
            return img.naturalWidth > 0 && rect.width > 0 && rect.height > 0;
          });
          if (!text && !image) throw new Error('The print document is blank.');
          if (expectedReceipt && content.getBoundingClientRect().height <= 0) throw new Error('The receipt is not visible.');
          // Flush layout only after all assets resolve. The raster path also
          // waits for Chromium's painted frame before capturing each strip.
          content.getBoundingClientRect();
        })(),
        new Promise(function (_, reject) {
          timer = setTimeout(function () { reject(new Error('Receipt preparation timed out. Nothing was printed. Please try again.')); }, timeout);
        })
      ]);
    } finally {
      clearTimeout(timer);
      cleanups.forEach(function (cleanup) { cleanup(); });
    }
  }
  // Provider labels can use a fixed pixel width wider than the selected media.
  // Chromium's website print preview shrinks these; Electron's 100% driver
  // path otherwise clips the final digits. Shrink only, preserving all content.
  function fitLabelDocument(doc, widthMicrons) {
    var width = widthMicrons / 25400 * 96;
    if (!Number.isFinite(width) || width <= 0 || !doc.body) throw new Error('Invalid label width.');
    // Providers sometimes append a final empty page separator. The host
    // adds stylesheet nodes after it, so :last-child cannot identify it.
    var tail = doc.body.lastChild;
    while (tail) {
      if (tail.nodeType === 3 && tail.textContent.trim()) break;
      if (tail.nodeType === 1 && tail.tagName !== 'STYLE') {
        if (tail.lastChild) { tail = tail.lastChild; continue; }
        if (tail.tagName !== 'DIV') break;
        var rule = doc.defaultView.getComputedStyle(tail);
        if (rule.breakAfter !== 'page' && rule.breakBefore !== 'page') break;
        tail.style.setProperty('break-after', 'auto', 'important');
        tail.style.setProperty('break-before', 'auto', 'important');
      }
      tail = tail.previousSibling;
    }
    var previous = doc.getElementById('posnic-label-fit');
    if (previous) previous.remove();
    doc.body.style.zoom = '1';
    var contentWidth = Math.max(width, doc.body.scrollWidth, doc.documentElement.scrollWidth);
    // scrollWidth is integral; do not shrink for sub-pixel page rounding.
    var scale = contentWidth <= Math.ceil(width) ? 1 : width / contentWidth;
    var style = doc.createElement('style');
    style.id = 'posnic-label-fit';
    style.textContent = 'html,body{margin:0!important;padding:0!important}body{zoom:' + scale + '!important}';
    doc.body.appendChild(style);
    return { scale: scale, contentWidth: contentWidth, paperWidth: width };
  }
  return { fitDocument: fitDocument, prepareDocument: prepareDocument, fitLabelDocument: fitLabelDocument };
}));
