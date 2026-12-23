const test = require('node:test');
const assert = require('node:assert/strict');
const { JSDOM } = require('jsdom');
const read = file => require('node:fs').readFileSync('frontend/' + file, 'utf8');
const js = read('static/script/js/modules/js/sales.js');
function part(start, end) {
    const i = js.indexOf(start), j = js.indexOf(end, i + 1);
    assert.ok(i >= 0 && j > i, start);
    return js.slice(i, j);
}
function setup(t) {
    const dom = new JSDOM(read('modules/sales_write.html'), { runScripts:'outside-only', url:'https://test.invalid/' });
    t.after(() => dom.window.close());
    const w = dom.window, $ = w.jQuery = w.$ = require('jquery')(w);
    $.expr.pseudos.visible = () => true;
    $.expr.pseudos.hidden = () => false;
    $.fn.modal = function () {return this;};
    const requests = [], posts = [], errors = [];
    w.PosnicPro = {
        get: (...args) => requests.push(args), post: (...args) => posts.push(args),
        alert: (...args) => errors.push(args), i18n: {t: (_, fallback) => fallback},
        getFormData: f => Object.fromEntries(new w.FormData(f[0]))
    };
    w.eval(read('static/script/js/jquery.validate.min.js'));
    w.eval(read('static/script/js/intlTelInput.min.js'));
    w.eval(read('static/script/js/utils.js'));
    w.eval('PosnicPro.sales = {saleDoneTimer:{hold(){}},addTemplateSelectionToModal(){},' +
        part('    openReceiptChannel:', '    showWhatsapp:') +
        part('    showSMS:', '    /**') + 'addSale:{' +
        part('    sendSms: function', '    sendSalesReceipt:') + '}};' +
        part("$(document).on('click', '.sale-done-send", '$(".sms-modal-close")' ) +
        part('let sendSms = {', '$(document).ready') +
        "sendSms.cust_phone = intlTelInput(document.querySelector('#customer_sms_phone'), {separateDialCode:true});" +
        part('$("#sms_form").submit', "$('#wallet_balance').click"));
    $('.printSalesReceipt').data('sale-id','one');
    const click = channel => $('[data-receipt-channel="' + channel + '"]').trigger('click');
    const respond = to => requests.at(-1)[1]({type:'success',data:{number:'S1',country:'us',to}});
    return {w,$,requests,posts,errors,click,respond};
}
for (const channel of ['sms','whatsapp']) {
    test(channel + ' prefills, reads edited number and prevents a second submission', t => {
        const {click, respond, $, posts, requests} = setup(t);
        click(channel); click(channel);
        assert.equal(requests.length,1);
        respond('+14155552671');
        assert.match($('#customer_sms_phone').val().replace(/\D/g,''),/4155552671$/);
        assert.equal(posts.length,0);
        $('#customer_sms_phone').val('4155552672').trigger('input');
        $('#sms_form').trigger('submit').trigger('submit');
        assert.equal(posts.length,1);
        const request = posts[0][0];
        assert.equal(request.url,'messaging/receipts/one/'+channel);
        if (channel === 'sms') assert.equal(JSON.parse(request.data).customer_sms_fullphone,'+14155552672');
        else assert.equal(JSON.parse(request.data).phone_number,'14155552672');
        posts[0][1]({type:'success'});
        click(channel); respond('');
        assert.equal($('#customer_sms_phone').val(),'');
        $('#sms_form').trigger('submit');
        assert.equal(posts.length,1);
    });
}
test('disabled channels and late responses cannot open or send a receipt', t => {
    const {click, respond, $, requests, errors, posts} = setup(t);
    click('sms');
    requests[0][2]({responseJSON:{message:'Disabled'}});
    assert.equal(errors[0][1],'Disabled');
    click('whatsapp');
    $('.printSalesReceipt').data('sale-id','two');
    respond('+14155552671');
    assert.equal($('#customer_sms_id').val(),'');
    assert.equal(posts.length,0);
});
test('email uses editable input and waits for confirmation', async t => {
    const {w, click, respond, posts} = setup(t);
    let prompt;
    w.swal = options => {prompt = options; return Promise.resolve({dismiss:'cancel'});};
    click('email'); respond('saved@example.org');
    await Promise.resolve();
    assert.equal(prompt.inputValue,'saved@example.org');
    assert.equal(posts.length,0);
    w.swal = options => {prompt = options; return Promise.resolve('typed@example.org');};
    click('email'); respond('');
    await Promise.resolve();
    assert.equal(prompt.inputValue,'');
    assert.equal(posts[0][0].url,'messaging/receipts/one/email');
    assert.equal(JSON.parse(posts[0][0].data).email,'typed@example.org');
});
test('demo previews never submit, including on Enter', async t => {
    const {w, click, $, requests, posts} = setup(t);
    w.swal = options => {
        assert.equal(options.showConfirmButton, false);
        return Promise.resolve('sample@example.org');
    };
    for (const channel of ['whatsapp', 'sms', 'email']) {
        click(channel);
        requests.at(-1)[1]({type:'success',data:{number:'S1',country:'us',to:'+14155552671',preview:true}});
        if (channel !== 'email') {
            assert.equal($('#sms_form :submit').prop('disabled'), true);
            $('#sms_form').trigger('submit');
        }
    }
    await Promise.resolve();
    assert.equal(posts.length,0);
});
test('direct save offers the saved bill until another item replaces the empty cart', t => {
    const {w, $, requests, respond, posts} = setup(t);
    const cell = $('#sales_new_items_tbody .sales_new_tablerow_content_area td');
    const saved = {sales_id: 'one', sale_number: 'S-101'};
    w.PosnicPro.local = {get: () => 'true'};
    w.PosnicPro.sales.showSavedReceipt(saved);
    assert.equal(cell.find('button').length, 0);
    w.PosnicPro.local.get = () => 'false';
    $('.sale-done-send').prop('hidden', true);
    w.PosnicPro.sales.showSavedReceipt(saved);
    assert.equal(cell.find('button').length, 0);
    $('.sale-done-send').prop('hidden', false);
    w.PosnicPro.sales.showSavedReceipt(saved);
    assert.equal(cell.find('strong').text(), 'Receipt S-101');
    assert.deepEqual(Array.from(cell.find('button'), b => b.dataset.receiptChannel), ['whatsapp','sms','email']);
    assert.equal(cell.find('.printSalesReceipt').data('sale-id'), 'one');
    cell.find('[data-receipt-channel=whatsapp]').trigger('click');
    assert.equal(requests[0][0].url,'messaging/receipts/one/whatsapp');
    cell.closest('tr').remove();
    respond('+12025550123');
    assert.equal($('#customer_sms_id').val(), '');
    assert.equal(posts.length,0);
});

test('fresh login opens payment like the branch default and preserves explicit direct Save', t => {
    const {w, $} = setup(t);
    const init = part("        if (PosnicPro.local.get('balance_view')", '        // Bind dine type');
    for (const value of [null, 'false', 'true', undefined]) {
        w.PosnicPro.local = {get: () => value};
        w.eval(init);
        assert.equal($('.salesBalanceAmount').css('display') !== 'none', value !== 'false');
        assert.equal($('#sales_save_button').css('display') !== 'none', value === 'false');
        w.PosnicPro.sales.showSavedReceipt({sales_id:'one'});
        const cell = $('#sales_new_items_tbody .sales_new_tablerow_content_area td');
        assert.equal(cell.find('[data-receipt-channel]').length, value === 'false' ? 3 : 0);
        cell.empty();
    }
});
