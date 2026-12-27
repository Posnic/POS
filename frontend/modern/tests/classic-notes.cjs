const assert = require('node:assert/strict');

module.exports = async (page, snap) => {
    const input = '.note-inline-input';
    const sale = '#click_sales_description';
    const payment = '#click_payment_description';
    const draft = 'A17 <Tea> • கவனம்';
    const language = code => page.evaluate(code => PosnicPro.i18n.change(code), code);
    const open = async selector => {
        await page.click(selector);
        await page.waitForSelector(input + ':focus', {timeout:5000});
        assert.equal(await page.$eval(input, el=>el.getAttribute('aria-label')),
            await page.$eval(selector + ' lang', el=>el.textContent.trim()));
    };
    const seller = '#classic-salesperson .seller-trigger';
    await page.waitForSelector('#classic-salesperson select:enabled',{timeout:10000});
    const initial = await page.$eval(seller, el=>({assigned:el.classList.contains('assigned'), title:el.title,
        suffix:el.textContent.endsWith(' *') ? ' *' : ''}));
    const checkSeller = async (role, prompt) => {
        const result = await page.$eval(seller, el=>({text:el.textContent.trim(), title:el.title}));
        if (initial.assigned) {
            assert.equal(result.title, initial.title);
            assert.match(result.text,/Meena.*S014/);
        } else {
            assert.equal(result.text,role+initial.suffix,JSON.stringify(await page.$eval(seller, el=>[
                el.querySelector('span').innerHTML,el.title,document.documentElement.lang,PosnicPro.i18n.t('lang_seller','Seller')
            ])));
            assert.equal(result.title,prompt);
        }
    };
    await language('ta');
    await checkSeller('விற்பனையாளர்','பெயர், குறியீடு அல்லது அட்டை');
    await page.waitForFunction(()=>document.querySelector('#click_sales_description lang')?.innerText.includes('விற்பனை'),{timeout:5000});
    await open(sale);
    await page.$eval(input, el=>el.select());
    await page.keyboard.sendCharacter(draft);
    await page.keyboard.press('Tab');
    await page.waitForSelector('.note-inline-ok:focus', {timeout:3000});
    assert.equal(await page.$eval('.note-inline-ok', el=>el.title),'குறிப்பைச் சேமி');
    await page.keyboard.press('Space');
    await page.waitForSelector(sale + ':focus',{timeout:3000});
    await open(payment);
    await page.keyboard.sendCharacter('Cash 42');
    await page.keyboard.press('Enter');
    await snap('review');
    await open(sale);
    await page.keyboard.sendCharacter(' edit');
    await language('ar');
    await checkSeller('البائع','الاسم أو الرمز أو البطاقة');
    await page.waitForFunction(()=>document.querySelector('.note-inline-input')?.placeholder === 'ملاحظة البيع',{timeout:5000});
    assert.equal(await page.$eval(input, el=>el.value),draft+' edit');
    await snap('collect');
    await page.keyboard.press('Escape');
    await page.waitForSelector(sale + ':focus',{timeout:3000});
    assert.equal(await page.$eval('#sales_description',el=>el.value),draft);
    assert.equal(await page.$eval('#payment_description',el=>el.value),'Cash 42');
    assert.equal(await page.$eval(payment+' lang',el=>el.textContent.trim()),'ملاحظة الدفع');
    assert.equal(await page.$eval(sale+' .note-set-flag',el=>el.textContent),draft);
    await snap('problem');
    await open(sale);
    await language('en');
    await checkSeller('Seller','Name, code or badge');
    assert.equal(await page.$eval(input, el=>el.getAttribute('aria-label')),'Sale note');
    assert.equal(await page.$eval('.note-inline-ok', el=>el.title),'Save note');
    await page.click('.note-inline-ok');
    await page.waitForSelector(sale + ':focus',{timeout:3000});
    assert.equal(await page.$eval('#sales_description',el=>el.value),draft);
    console.log('Classic draft and saved note labels survived Tamil and Arabic, Tab, Space, Enter and Escape');
};
