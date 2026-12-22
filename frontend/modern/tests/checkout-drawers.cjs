'use strict';
const assert = require('node:assert/strict');

// The customer editor has just opened from Classic checkout. Use the real
// close and reopen paths and leave the form ready for the category test.
module.exports = async function checkDrawers(page, capture) {
    const { presets, original, dir } = await page.evaluate(() => ({
        presets: Object.keys(PosnicPro.themeManager.presets),
        original: PosnicPro.themeManager.getFromLocal() || { preset: 'default' },
        dir: document.documentElement.dir
    }));
    assert.ok(presets.length);
    await page.emulateMediaFeatures([{ name: 'prefers-reduced-motion', value: 'reduce' }]);
    try {
        for (const preset of [...presets, 'custom']) {
            const result = await page.evaluate(async name => {
                const panel = document.querySelector('#infobar-settings-sidebar-customer');
                const phone = document.querySelector('#customer_phone');
                const root = document.documentElement;
                root.dir = name === 'custom' ? 'rtl' : 'ltr';
                PosnicPro.themeManager.applyTheme({ preset: name, overrides: name === 'custom'
                    ? { primaryColor: '#006455', bodyBg: '#edf5f1', fontSize: 17 } : {} });
                await document.fonts.ready;
                PosnicPro.HideSideBarModal();
                const closed = getComputedStyle(panel).contentVisibility;
                const duration = getComputedStyle(panel).transitionDuration;
                document.querySelector('#sales_new_item_name').focus();
                phone.focus();
                const escaped = panel.contains(document.activeElement);
                PosnicPro.showAddModal('customer');
                phone.focus();
                const box = phone.getBoundingClientRect();
                return { closed, duration, escaped, open: getComputedStyle(panel).contentVisibility,
                    focused: document.activeElement === phone,
                    fits: box.width > 0 && box.left >= -1 && box.right <= innerWidth + 1 };
            }, preset);
            assert.deepEqual(result, { closed: 'hidden', duration: '0s', escaped: false,
                open: 'visible', focused: true, fits: true }, preset + ' ' + JSON.stringify(result));
            const phone = '#customer_phone';
            if (preset === 'custom') {
                await page.keyboard.type('0001234');
                const direction = await page.$eval(phone, el => {
                    const dial = el.closest('.iti').querySelector('.iti__selected-dial-code');
                    return [getComputedStyle(el.closest('form')).direction, getComputedStyle(dial).direction,
                        dial.textContent.trim(), getComputedStyle(el).direction, el.value];
                });
                assert.deepEqual(direction, ['rtl', 'ltr', '+91', 'ltr', '0001234']);
            }
            assert.ok(await page.$eval(phone, el => parseFloat(getComputedStyle(el).outlineWidth) >= 2),
                preset + ' phone focus outline');
            if (['default', 'dark', 'custom'].includes(preset)) await capture('drawer-' + preset);
            if (preset === 'custom') {
                await page.$eval(phone, el => el.select());
                await page.keyboard.press('Backspace');
                assert.equal(await page.$eval(phone, el => el.value), '');
            }
        }
        console.log('PASS reduced motion drawer focus and phone bounds', presets.length, 'presets plus custom RTL');
    } finally {
        await page.evaluate((state, direction) => {
            document.documentElement.dir = direction;
            PosnicPro.themeManager.applyTheme(state);
        }, original, dir);
        await page.emulateMediaFeatures([]);
    }
};
