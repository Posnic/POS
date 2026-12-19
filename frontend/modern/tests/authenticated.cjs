const assert = require('node:assert/strict');
const path = require('node:path');
const puppeteer = require('../../../api/node_modules/puppeteer');
const desktop = process.argv.includes('--electron');
const loseReply = process.argv.includes('--retry');
const restricted = process.argv.includes('--restricted');
const interactive = process.argv.includes('--preview');
const keyboard = process.argv.includes('--keyboard');
const touch = process.argv.includes('--touch');
const mode = [loseReply,restricted,interactive,keyboard,touch].filter(Boolean);
assert.ok(mode.length <= 1 && !(interactive && desktop), 'Choose one test mode. Interactive review uses Chrome.');
const client = (desktop ? 'electron' : 'chrome') + (loseReply ? '-retry' : restricted ? '-restricted' :
    keyboard ? '-keyboard' : touch ? '-touch' : '');

async function run() {
    const fixture = await require('./application.cjs').start({loseReply, restricted});
    const { origin, db } = fixture;
    let browser;
    try {
        browser = await puppeteer.launch(desktop ? {
            executablePath:require('electron'), headless:false, ignoreDefaultArgs:true, protocolTimeout:30000,
            args:[path.join(__dirname,'window.cjs'),'--remote-debugging-port=0'], waitForInitialPage:false
        } : {headless:!interactive});
        const page = await (await browser.waitForTarget(t => t.type() === 'page')).page();
        console.log(client, await browser.version());
        page.setDefaultTimeout(20000);
        await page.setViewport({width:1024,height:768,hasTouch:true});
        await page.setRequestInterception(true);
        page.on('request', request => {
            const url = new URL(request.url());
            if (url.origin === origin || ['blob:','data:'].includes(url.protocol)) request.continue();
            else request.abort();
        });
        const errors = [];
        page.on('pageerror', e => { console.error(e.message); errors.push(e.message); });
        let writes = 0;
        page.on('response', response => {
            const url = new URL(response.url());
            if (response.status() >= 400 || /review\/|^\/sales$|AjaxList/.test(url.pathname))
                console.log(response.status(),url.pathname);
            if (url.pathname === '/sales' && response.request().method() === 'POST') writes++;
        });
        const key = k => page.keyboard.press(k);
        async function tabTo(selector) {
            for (let n = 0; n < 40; n++) {
                if (await page.evaluate(s => document.activeElement.matches(s), selector)) return;
                await key('Tab');
            }
            assert.fail('Tab could not reach ' + selector);
        }
        const total = n => page.waitForFunction(n => document.querySelector('output')?.textContent.endsWith(n), {}, n);
        const capture = async name => {
            console.log('Checkpoint',name);
            if (process.env.PROOF) await page.screenshot({path:path.join(process.env.PROOF,client+'-app-'+name+'.png')});
        };
        await page.goto(origin+'/public/login.html');
        await page.waitForSelector('#username',{visible:true});
        await page.type('#username','bakery');
        await page.type('#password',fixture.password);
        await page.click('#login_button');
        await page.waitForFunction(() => location.pathname.endsWith('dashboard.html') && localStorage.getItem('branch_id_set'));
        await page.goto(origin+'/public/review.html');
        if (restricted) {
            await page.waitForFunction(() => document.querySelector('main').textContent === 'Unable to open this register.');
            assert.equal(await page.$('#review'),null);
            assert.equal(await db.collection('sales').countDocuments(),0);
            assert.equal(writes,0);
            console.log('PASS signed-in read-only cashier denied the review register');
            return;
        }
        await page.waitForSelector('main .primary');
        if (interactive) {
            console.log('Disposable shop ready. Close the preview window when finished.');
            await new Promise(resolve => page.once('close',resolve));
            return;
        }
        await page.click('summary');
        await capture('about');
        await page.click('main .primary');
        await page.waitForSelector('.search input');
        await page.reload();
        await page.waitForSelector('.search input');
        async function add() {
            if (touch) return page.tap('[aria-label^="Croissant "]');
            await key('F2');
            await page.keyboard.type('croiss');
            await key('Enter');
        }
        await add();
        await total('40.00');
        if (keyboard) await add();
        else await page.tap('[aria-label="Increase Croissant"]');
        await total('80.00');
        assert.equal(await page.$$eval('.lines > div', rows => rows.length),1);
        if (touch) await page.tap('#choose-customer');
        else {
            await page.keyboard.down('Alt');
            await key('c');
            await page.keyboard.up('Alt');
        }
        await page.keyboard.type('Test');
        await page.waitForSelector('[aria-label="Test customer"]',{visible:true});
        if (touch) await page.tap('[aria-label="Test customer"]');
        else {
            await key('Tab');
            await key('Enter');
        }
        await page.waitForFunction(() => document.querySelector('#choose-customer').textContent === 'Test customer');
        if (touch) await page.tap('.discount input');
        else await tabTo('.discount input');
        await page.keyboard.type('10');
        await total('70.00');
        if (touch) await page.tap('[aria-label="Percentage discount"]');
        else await page.keyboard.type('%');
        await total('72.00');
        assert.equal(await page.$eval('#classic', b => b.disabled), true);
        await capture('cart');
        const review = () => touch ? page.tap('#review') : key('F9');
        await review();
        if (touch) await page.tap('#cancel');
        else await key('Escape');
        await page.waitForSelector('#cash:not([open])');
        assert.equal(await db.collection('sales').countDocuments(),0);
        await review();
        await page.waitForSelector('#confirm',{visible:true});
        const breakdown = await page.$$eval('#cash dd', cells => cells.map(cell => cell.textContent));
        assert.deepEqual(breakdown,['₹80.00','-₹8.00','₹72.00']);
        await capture('cash');
        if (keyboard) {
            await tabTo('#confirm');
            await key('Enter');
        } else if (touch) await page.tap('#confirm');
        else await page.click('#confirm',{count:2});
        if (loseReply) {
            await page.waitForFunction(() => document.querySelector('#confirm').textContent === 'Retry same sale');
            assert.equal(await db.collection('sales').countDocuments(),1);
            await key('Escape');
            assert.equal(await page.$eval('#cash', dialog => dialog.open),true);
            await capture('interrupted');
            await key('Enter');
        }
        await page.waitForFunction(() => document.querySelector('[role=status]').textContent.includes('recorded'));
        await capture('ready');
        assert.equal(writes,loseReply ? 2 : 1);
        await page.click('#classic');
        await page.waitForSelector('#sales_new_item_name',{visible:true});
        await capture('classic');
        const sales = await db.collection('sales').find().toArray();
        assert.equal(sales.length,1);
        const [sale] = sales;
        assert.equal(String(sale.customer_id),String(fixture.customer));
        assert.equal(String(sale.branch_id),String(fixture.branch));
        assert.equal(sale.payment_status,'Paid');
        assert.equal(Number(sale.sales_total),72);
        assert.deepEqual(sale.multi_payment,{Cash:72});
        const logs = await db.collection('stocklogs').find().toArray();
        assert.equal(logs.length,1);
        assert.equal(logs[0].item_name,'Croissant');
        assert.equal(Number(logs[0].closing_balance),98);
        assert.equal((await db.collection('items').findOne({name:'Croissant'})).available_quantity,98);
        assert.deepEqual(errors,[]);
        console.log('PASS signed-in cash checkout, POST attempts',writes,'one sale, customer, paid 72, one stock movement to 98 and Classic return');
    } catch (error) {
        const page = (await browser?.pages())?.at(-1);
        if (page) console.error(await page.evaluate(() => [location.pathname, document.body.innerText.slice(0,250)]).catch(() => 'Page closed'));
        throw error;
    } finally {
        await browser?.close();
        await fixture.close();
    }
}
run().then(() => process.exit(0), error => { console.error(error); process.exit(1); });
