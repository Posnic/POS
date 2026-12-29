'use strict';

const assert = require('node:assert/strict');

// Run on a populated synthetic New Sale after focusing the item search.
// Pass a Playwright Page or the Electron window's webContents.
module.exports = async function checkBasketFit(page) {
  function measure() {
    const basket = document.querySelector('#sales_table');
    const box = basket.querySelector(':scope > .table-responsive');
    const label = box.querySelector('.sales_new_class > th:last-child lang');
    const actions = box.querySelector('#sales_new_items_tbody > tr.touch-sales-hover-effect').cells[7];
    const children = [...label.childNodes];
    const original = ['style', 'dir'].map(name => [name, basket.getAttribute(name)]);
    const results = [];
    try {
      for (const [width, dir, title] of [
        [575, 'ltr', 'Action'],
        [565, 'ltr', 'Action'],
        [575, 'ltr', 'Verkaufsaktionen'],
        [575, 'rtl', 'الإجراءات'],
        [750, 'ltr', 'Action'],
      ]) {
        basket.style.width = width + 'px';
        basket.dir = dir;
        label.textContent = title;
        const range = document.createRange();
        range.selectNodeContents(label);
        const bounds = box.getBoundingClientRect();
        const inside = node => {
          const rect = node.getBoundingClientRect();
          return rect.width > 0 && rect.left >= bounds.left - 1 && rect.right <= bounds.right + 1;
        };
        const controls = [...actions.querySelectorAll('button,a,[role=button]')]
          .filter(node => node.getBoundingClientRect().width);
        results.push({
          width, dir, title, available: box.clientWidth, content: box.scrollWidth,
          heading: inside(range), actions: inside(actions),
          controls: controls.length, visible: controls.every(inside),
          focus: document.activeElement.id,
        });
      }
      return results;
    } finally {
      label.replaceChildren(...children);
      for (const [name, value] of original) {
        if (value === null) basket.removeAttribute(name);
        else basket.setAttribute(name, value);
      }
    }
  }
  const results = page.evaluate
    ? await page.evaluate(measure)
    : await page.executeJavaScript('(' + measure.toString() + ')()');
  for (const row of results) {
    const details = JSON.stringify(row);
    assert.equal(row.available, row.width, details);
    assert.equal(row.content, row.available, details);
    assert.ok(row.heading && row.actions && row.controls >= 2 && row.visible, details);
    assert.equal(row.focus, 'sales_new_item_name', details);
  }
  return results;
};
