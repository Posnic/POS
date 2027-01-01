const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');

const read = (name) => fs.readFileSync(path.join(__dirname, '../frontend', name), 'utf8');
for (const name of ['two', 'twob']) {
  test(name + ' shows only the requested local purchases and exports the same period', () => {
    const dom = new JSDOM(read('modules/report_gstrtwo.html') + read('modules/report_gstrtwob.html'), {
      runScripts: 'outside-only',
    });
    const { window } = dom;
    try {
      const requests = [];
      const label = '<i>synthetic</i>';
      window.PosnicPro = {
        timeZone: () => 'Asia/Kolkata',
        i18n: { t: (key, fallback) => fallback },
        local: { get: () => 'previous branch' },
        get: (params, ok, fail) => requests.push({ params, ok, fail }),
      };
      for (const file of ['jquery.min', 'moment', 'modules/js/report_gstrtwo', 'modules/js/report_gstrtwob']) {
        window.eval(read('static/script/js/' + file + '.js'));
      }
      const page = window.$('#gstr_' + name);
      const report = window.PosnicPro[name === 'two' ? 'gstrTwo' : 'gstrTwob'];
      for (const file of ['datepicker.min', 'i18n/datepicker.en']) {
        window.eval(read('static/style/plugins/datepicker/' + file + '.js'));
      }
      report.showDataTablePage();
      const initial = requests.pop();
      const inputs = page.find('input[id^="gst_form_"]');
      const button = page.find('button[onclick*="gstrJson"]');
      const load = (month) => {
        inputs.val(month);
        report.gsttworeportTable();
        return requests.pop();
      };
      const result = (id) => ({
        type: 'success',
        data: { branch_gstin_number: label, sales_data: [{ item_receiving_id: id, supplier_invoice_number: label,
          supplier_gst_type: 'composite', item_total: 118, item_cgst_tax: 0 }] },
      });
      const old = load('January-2024');
      const current = load('February-2024');
      assert.equal(current.params.data.ending_date, '02/29/2024');
      current.ok(result('P2'));
      old.ok(result('P1'));
      initial.ok(result('P0'));
      const cells = page.find('tbody td');
      assert.equal(cells.eq(0).text(), 'P2');
      assert.equal(cells.eq(1).text(), label);
      assert.equal(cells.eq(8).text(), '0.00');
      assert.equal(cells.last().text(), '118.00');
      assert.equal(page.find('tbody i, .company_gstin i').length, 0);
      assert.equal(window.$('tbody tr').length, 1);
      assert.equal(button.prop('disabled'), false);
      let json;
      window.Blob = class { constructor(parts) { json = JSON.parse(parts[0]); } };
      window.URL.createObjectURL = () => 'blob:test';
      window.HTMLAnchorElement.prototype.click = function () {
        assert.equal(this.download, 'purchase-register-02-29-2024.json');
      };
      report.gstrJson();
      assert.equal(json.purchases[0].item_receiving_id, 'P2');
      assert.equal(json.gstin, label);
      assert.equal(page.find('.company_gstin').text(), label);
      assert.equal(json.period.ending_date, '02/29/2024');
      inputs.first().data('datepicker').selectDate(new window.Date(2024, 0, 1));
      assert.equal(inputs.first().val(), 'January-2024');
      assert.equal(page.find('.period').text(), '');
      assert.equal(button.prop('disabled'), true);
      load('March-2024').ok(result('P3'));
      inputs.last().data('datepicker').selectDate(new window.Date(2024, 3, 1));
      assert.equal(inputs.last().val(), 'April-2024');
      assert.equal(button.prop('disabled'), true);
      const typing = load('April-2024');
      inputs.val('March-2024').trigger('input');
      typing.ok(result('P4'));
      assert.equal(button.prop('disabled'), true);
      assert.equal(page.find('tbody tr').length, 0);
      json = null;
      report.gstrJson();
      assert.equal(json, null);
      load('March-2024').fail();
      assert.equal(page.find('.loadingSpinner').length, 0);
      assert.match(page.find('[data-register-status]').text(), /Could not load/);
      load('April-2024').ok({ type: 'success', data: { sales_data: [] } });
      assert.match(page.find('[data-register-status]').text(), /No purchases/);
      assert.equal(page.find('.company_gstin').text(), '—');
      assert.equal(load('invalid'), undefined);
      assert.equal(button.prop('disabled'), true);
    } finally {
      window.close();
    }
  });
}
