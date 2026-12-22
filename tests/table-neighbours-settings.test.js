const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { JSDOM } = require('jsdom');
function boot() {
  const dom = new JSDOM(fs.readFileSync('frontend/modals/tableorder.html', 'utf8'));
  const $ = require('jquery')(dom.window);
  $.fn.tooltip = function () { return this; };
  const sent = [];
  const PosnicPro = {
    showAddModal() {}, i18n: {t: (_, fallback) => fallback},
    getFormData: form => Object.fromEntries(form.serializeArray().map(x => [x.name, x.value])),
    post: params => sent.push(JSON.parse(params.data)),
    put: params => sent.push(JSON.parse(params.data)),
  };
  const source = fs.readFileSync('frontend/static/script/js/modules/js/settings.js', 'utf8');
  new Function('PosnicPro', '$', source.slice(source.indexOf('PosnicPro.tableOrders ='), source.indexOf('PosnicPro.tableorder =')))(PosnicPro, $);
  const module = PosnicPro.tableOrders;
  module.allData = [
    {tableorder_id:'a',tableorder_value:'T1',adjacent_table_ids:['b']},
    {tableorder_id:'b',tableorder_value:'T2',area:'Garden'},
    {tableorder_id:'c',tableorder_value:'<img src=x onerror=alert(1)>'},
  ];
  $('<button id="setting_tableorder_edit_a">').data('tableordervalue','T1').appendTo(dom.window.document.body);
  return {dom, $, module, sent, PosnicPro};
}
test('restaurant pagination leaves checkout widgets alone and respects access for each action', t => {
  const {dom, $, module, PosnicPro} = boot();
  t.after(()=>dom.window.close());
  const sales = PosnicPro.sales = {};
  let access = ['write'];
  PosnicPro.aclLoaded = () => true;
  PosnicPro.checkAccess = (resource, verb) => resource==='branch' && access.includes(verb);
  PosnicPro.i18n.t = (key, fallback) => key==='lang_edit_table_order' ? 'Modifier' : fallback;
  $('#setting_tableorder_edit_a').remove();
  $('<table id="view_tableorder"><tbody></tbody></table>').appendTo(dom.window.document.body);
  $('<span class="number" data-toggle="tooltip">40.00</span>').appendTo(dom.window.document.body);
  $.fn.tooltip = command => assert.equal(command, 'hide', 'Only dismiss hints after editing');
  $.fn.number = () => assert.fail('Table rows must not reformat dashboard amounts');
  module.allData[0].tableorder_value = 'A"<&>';
  module.totalItems = module.allData.length;
  module.perPage = 2;
  module.renderPage();
  assert.equal($('#view_tableorder tr').length,2);
  assert.equal($('#view_tableorder tr:first td:eq(1)').text(),'A"<&>');
  assert.equal($('#setting_tableorder_edit_a').attr('aria-label'),'Modifier A"<&>');
  assert.equal($('#setting_tableorder_edit_a').attr('href'),'#/settings/tableorder/a/edit');
  assert.equal($('#setting_tableorder_delete_a').length,0);
  module.triggerTaxEdit('a');
  assert.equal($('#tableorder_value').val(),'A"<&>');
  access = ['delete'];
  module.goToPage(2);
  assert.equal($('#view_tableorder tr').length,1);
  assert.equal($('#view_tableorder img, #view_tableorder [data-access="write"]').length,0);
  assert.equal($('#setting_tableorder_delete_c').attr('href'),'#/settings/tableorder/c/delete');
  assert.equal(sales.tablesList.length,3);
  PosnicPro.aclLoaded = () => false;
  module.renderPage();
  assert.equal($('#view_tableorder a').length,0);
});

test('desktop table edit excludes itself, restores neighbours, and submits all selected identities', () => {
  const {$, module, sent, dom} = boot();
  module.triggerTaxEdit('a');
  assert.equal($('#table_neighbours input').length,2);
  assert.equal($('#table_neighbours input[value=b]').prop('checked'),true);
  assert.equal($('#table_neighbours img').length,0);
  $('#table_neighbours input[value=c]').prop('checked',true);
  module.editTableOrderField();
  assert.deepEqual(sent[0].adjacent_table_ids,['b','c']);
  $('#table_neighbours input').prop('checked',false);
  module.editTableOrderField();
  assert.deepEqual(sent[1].adjacent_table_ids,[]);
  dom.window.close();
});
test('desktop add and clear do not inherit the previously edited neighbours', () => {
  const {$, module, sent, dom} = boot();
  module.triggerTaxEdit('a');
  module.triggerModules();
  assert.equal($('#table_neighbours input').length,3);
  assert.equal($('#table_neighbours input:checked').length,0);
  $('#tableorder_value').val('T4');
  $('#table_neighbours input[value=b]').prop('checked',true);
  module.addTableOrderField();
  assert.deepEqual(sent[0].adjacent_table_ids,['b']);
  module.tableOrdersClearForm();
  assert.equal($('#table_neighbours input:checked').length,0);
  dom.window.close();
});
