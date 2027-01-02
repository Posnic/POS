/* global Element, devicePixelRatio, document, getComputedStyle, requestAnimationFrame */
'use strict';

const { PNG } = require('pngjs');

function luminance(rgb) {
  return rgb.reduce((sum, value, i) => {
    const c = value / 255;
    return sum + [0.2126, 0.7152, 0.0722][i] *
      (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  }, 0);
}

function contrast(fg, bg) {
  const a = luminance(fg), b = luminance(bg);
  return (Math.max(a,b) + 0.05) / (Math.min(a,b) + 0.05);
}

// Probe the same layout three times. White vs black isolates glyph pixels,
// transparent reveals the background under them (including SVG layers).
// Only measure opaque sRGB text. Keep unsupported effects in manual review.
async function probe(page, capture, targets) {
  if (!targets.length) return [];
  const boxes = await page.evaluate(paths => paths.map((path, i) => {
    if (path.length !== 1) return null;
    const nodes = document.querySelectorAll(path[0]);
    if (nodes.length !== 1) return null;
    const el = nodes[0], rect = el.getBoundingClientRect();
    const placeholder = el.matches('input:placeholder-shown,textarea:placeholder-shown');
    const css = getComputedStyle(el, placeholder ? '::placeholder' : null);
    const color = css.webkitTextFillColor || css.color;
    const match = /^rgb\((\d+), (\d+), (\d+)\)$/.exec(color);
    const icon = css.fontFamily.toLowerCase() === 'feather';
    const kind = icon ? 'icon' : placeholder ? 'placeholder' : 'text';
    const disabled = !!el.closest('[aria-disabled="true"],:disabled');
    let unsupported = !match || css.opacity !== '1' || css.textShadow !== 'none';
    for (let node = el; node; node = node.parentElement) {
      const style = getComputedStyle(node);
      if (style.opacity !== '1' || style.filter !== 'none' || style.mixBlendMode !== 'normal')
        unsupported = true;
    }
    el.setAttribute('data-contrast-probe', String(i));
    return { kind, disabled, unsupported, color, rgb: match?.slice(1).map(Number),
      bounds: [rect.left, rect.top, rect.right, rect.bottom] };
  }), targets);
  const images = [];
  try {
    for (const fill of ['transparent','black','white']) {
      const style = '[data-contrast-probe], [data-contrast-probe]::placeholder {' +
        '-webkit-text-fill-color:' + fill + ' !important;caret-color:transparent !important}';
      images.push(PNG.sync.read(await capture({ style, scale: 'css', caret: 'hide' })));
    }
  } finally {
    await page.evaluate(() => document.querySelectorAll('[data-contrast-probe]')
      .forEach(el => el.removeAttribute('data-contrast-probe')));
  }
  const [base, black, white] = images;
  return boxes.map((box, index) => {
    const result = { index, kind: box?.kind, color: box?.color, state: 'review' };
    if (!box) return result;
    if (box.disabled) return { ...result, state: 'disabled' };
    if (box.unsupported) return result;
    const [left, top, right, bottom] = box.bounds;
    let minimum = Infinity, pixels = 0;
    for (let y = Math.max(0, Math.floor(top)); y < Math.min(base.height, bottom); y++) {
      for (let x = Math.max(0, Math.floor(left)); x < Math.min(base.width, right); x++) {
        const offset = (y * base.width + x) * 4;
        if (white.data[offset] - black.data[offset] < 32) continue;
        const background = Array.from(base.data.subarray(offset, offset+3));
        const ratio = contrast(box.rgb, background);
        pixels++;
        if (ratio < minimum) {
          minimum = ratio;
          result.background = background;
        }
      }
    }
    if (!pixels) return { ...result, state: 'no-visible-ink' };
    const required = box.kind === 'icon' ? 3 : 4.5;
    return { ...result, pixels, minimum, required, state: minimum >= required ? 'pass' : 'fail' };
  });
}

// axe can also return glyphs clipped by the scroll container. Check them
// in the same screen state, then put the operator back where they were.
async function measure(page, capture, targets) {
  const results = await probe(page, capture, targets);
  const pending = results.filter(r => r.state === 'no-visible-ink').map(r => r.index);
  if (!pending.length) return results;
  const positions = await page.evaluateHandle(() =>
    [...document.querySelectorAll('*')]
      .filter(el => el.scrollHeight > el.clientHeight || el.scrollWidth > el.clientWidth)
      .map(el => [el, el.scrollLeft, el.scrollTop]));
  try {
    while (pending.length) {
      const index = pending.shift();
      const selector = targets[index][0];
      await page.evaluate(sel => document.querySelector(sel)?.scrollIntoView({
        block: 'center', inline: 'nearest', behavior: 'instant',
      }), selector);
      const group = [index, ...pending];
      const samples = await probe(page, capture, group.map(i => targets[i]));
      for (const sample of samples) {
        const original = group[sample.index];
        if (sample.state === 'no-visible-ink') continue;
        results[original] = { ...sample, index: original, scrolled: true };
        const at = pending.indexOf(original);
        if (at >= 0) pending.splice(at, 1);
      }
    }
  } finally {
    await positions.evaluate(rows => {
      for (const [element, left, top] of rows)
        Element.prototype.scrollTo.call(element, { left, top, behavior: 'instant' });
      if (rows.some(([el, x, y]) => el.isConnected &&
        (Math.abs(el.scrollLeft - x) > 1 || Math.abs(el.scrollTop - y) > 1)))
        throw new Error('Contrast audit could not restore the scroll position');
    });
    await positions.dispose();
  }
  return results;
}

// Puppeteer ignores Playwright's screenshot style option. Apply the same
// glyph mask explicitly, and measure only after the whole text is in view.
async function measureInView(page, selectors) {
  if (!selectors.length) return [];
  const positions = await page.evaluateHandle(() =>
    [...document.querySelectorAll('*')]
      .filter(el => el.scrollHeight > el.clientHeight || el.scrollWidth > el.clientWidth)
      .map(el => [el, el.scrollLeft, el.scrollTop]));
  const capture = async ({style}) => {
    const sheet = await page.addStyleTag({content: style});
    try {
      return await page.screenshot({type: 'png'});
    } finally {
      await sheet.evaluate(el => el.remove());
      await sheet.dispose();
    }
  };
  const results = [];
  try {
    for (const selector of selectors) {
      const details = await page.evaluate(async sel => {
        const matches = document.querySelectorAll(sel);
        if (matches.length !== 1 || devicePixelRatio !== 1) return null;
        const el = matches[0];
        el.scrollIntoView({block:'center',inline:'nearest',behavior:'instant'});
        await new Promise(resolve => requestAnimationFrame(resolve));
        const range = document.createRange();
        range.selectNodeContents(el);
        const rects = [...range.getClientRects()].filter(r => r.width && r.height);
        const box = el.getBoundingClientRect();
        const visible = rects.length > 0 && rects.every(r =>
          r.left >= box.left-1 && r.right <= box.right+1 &&
          r.top >= box.top-1 && r.bottom <= box.bottom+1 &&
          [r.left+1, r.right-1, (r.left+r.right)/2].every(x =>
            [r.top+1, r.bottom-1, (r.top+r.bottom)/2].every(y =>
              el.contains(document.elementFromPoint(x,y)))));
        return {text:el.innerText, lines:rects.length, visible};
      }, selector);
      if (!details?.visible) {
        results.push({selector, ...details, state:'review'});
        continue;
      }
      const [sample] = await probe(page, capture, [[selector]]);
      results.push({...sample, ...details, selector, index:results.length});
    }
  } finally {
    await positions.evaluate(rows => {
      for (const [el, left, top] of rows)
        el.scrollTo({left, top, behavior:'instant'});
      if (rows.some(([el,x,y]) => Math.abs(el.scrollLeft-x)>1 || Math.abs(el.scrollTop-y)>1))
        throw new Error('Viewport moved during contrast measurement');
    });
    await positions.dispose();
  }
  return results;
}

module.exports = { contrast, measure, measureInView };
