const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');
const read = file => fs.readFileSync(path.join(__dirname, '../frontend', file), 'utf8');

test('closing Add Customer repeatedly leaves the active sale intact', async t => {
    const dom = new JSDOM(read('modules/sales_write.html') + read('modals/customer.html') +
        '<div class="infobar-settings-sidebar-overlay"></div>',
        { runScripts: 'outside-only', url: 'https://shop.example/#/sales/new' });
    t.after(() => dom.window.close());
    const w = dom.window, $ = w.$ = w.jQuery = require('jquery')(w);
    const panel = $('#infobar-settings-sidebar-customer');
    const sale = $('#sales_new')[0];
    // jsdom does not lay out elements. Model a mounted sale and a cold entry separately.
    Object.defineProperty(sale, 'offsetWidth', { get: () => sale.style.display === 'none' ? 0 : 600 });
    Object.defineProperty(w.document.getElementById('sales_new_item_name'), 'offsetWidth', { get: () => sale.offsetWidth });
    let starts = 0, opens = 0, updates = 0;
    w.PosnicPro = {
        sales: { updateCustomerChip() { updates++; }, showAdd() { starts++; $(sale).show(); $('#sales_new_items_tbody').empty(); } },
        customers: {
            triggerModules() { opens++; panel.addClass('sidebarshow'); $('#customer_name').trigger('focus'); },
            saleFields() {}
        },
        local: { get: () => '' }
    };
    const scripts = 'static/script/js/';
    for (const file of ['signals.min.js', 'crossroads.min.js', 'hasher.min.js', 'routes.js']) {
        w.eval(read(scripts + file));
    }
    const core = read(scripts + 'core/PosnicPro.js');
    w.eval(core.slice(core.indexOf("$(document).on('keydown.infobarEscape'"), core.indexOf('$(".infobar-denom-close").on')));
    await new Promise(resolve => $(function () { resolve(); }));
    assert.equal(starts, 1);
    $('#sales_new_items_tbody').append('<tr><td>Desk lamp</td></tr>');
    $('#sales_new_item_name').val('lamp');
    $('#sales_new_customer_name').val('Walk-in');
    for (const action of ['close', 'x', 'escape', 'back']) {
        w.hasher.setHash('sales/customers/new');
        assert.ok(panel.hasClass('sidebarshow'), action);
        if (action === 'escape') $(w.document).trigger($.Event('keydown', { key: 'Escape' }));
        else if (action === 'back') {
            const changed = new Promise(resolve => w.hasher.changed.addOnce(resolve));
            w.history.back();
            await changed;
        } else panel.find(action === 'close' ? 'button.infobar-settings-close' : 'a.infobar-settings-close').trigger('click');
        assert.equal(starts, 1, action);
        assert.equal(w.currentHash, 'sales/new', action);
        assert.equal(w.location.hash, '#/sales/new');
        assert.equal(panel.hasClass('sidebarshow'), false);
        assert.equal($('#sales_new_items_tbody').text(), 'Desk lamp');
        assert.equal($('#sales_new_item_name').val(), 'lamp');
        assert.equal($('#sales_new_customer_name').val(), 'Walk-in');
        assert.equal(w.document.activeElement.id, 'sales_new_item_name');
    }
    assert.equal(opens, 4);
    assert.equal(updates, 4, 'refresh customer actions on return to the sale');
    $(sale).hide();
    w.hasher.setHash('sales/customers/new');
    panel.find('button.infobar-settings-close').trigger('click');
    assert.equal(starts, 2, 'no underlying sale, so load it normally');
});
