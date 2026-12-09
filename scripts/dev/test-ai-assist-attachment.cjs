// Run against a running local Cloud beta with ASSIST_BETA_URL and Playwright.
const assert = require('node:assert/strict');
const os = require('node:os');
const path = require('node:path');
const { chromium } = require('playwright');

async function main() {
    const url = new URL(process.env.ASSIST_BETA_URL);
    assert.equal(url.hostname, '127.0.0.1');
    const browser = await chromium.launch({channel: process.env.BROWSER_CHANNEL || 'msedge'});
    try {
        const page = await browser.newPage();
        await page.setContent('<h1>Lotus Market supplier note</h1><p>Delivery window: Thursday morning</p><p>Product: Lime Soda 300 ml</p><p>Crates: 12</p>');
        const sample = path.join(os.tmpdir(), 'AI-Assist-demo-supplier-note.pdf');
        await page.pdf({path: sample});
        await page.goto(url.href);
        await Promise.all([
            page.waitForResponse(response => response.url().endsWith('/ask-posnic/access')),
            page.getByRole('button', {name:'Open AI Assist'}).click()
        ]);
        await page.waitForFunction(()=>!document.querySelector('#ai-assist-chat [data-do=attach]').disabled);
        const outgoing = [];
        page.on('request', request => {
            if(request.method() !== 'GET' || new URL(request.url()).origin !== url.origin) outgoing.push(request.url());
        });
        const file = page.locator('#ai-assist-chat input[type=file]');
        const input = page.getByRole('textbox', {name:'Message AI Assist'});
        const answers = page.locator('.assist-answer');
        async function ask(question, expected) {
            const count = await answers.count();
            await input.fill(question);
            await input.press('Enter');
            const answer = answers.nth(count);
            await answer.waitFor({timeout:90000});
            assert.match(await answer.innerText(), expected);
        }
        await file.setInputFiles(sample);
        await ask('tell me whats inside above file', /Delivery window: Thursday morning/);
        await ask('Could you tell me what’s inside the file I just uploaded?', /Thursday morning/);
        await page.locator('#ai-assist-chat').screenshot({path:path.join(os.tmpdir(),'AI-Assist-document-answer.png')});
        await ask('What product is listed in the PDF?', /Lime Soda 300 ml/);
        await ask('What warranty is mentioned in this file?', /couldn’t find matching text/);
        await file.setInputFiles({name:'second.txt', mimeType:'text/plain', buffer:Buffer.from('Delivery window: Friday afternoon')});
        await ask('summarize it', /Friday afternoon/);
        await ask('What does it say?', /Friday afternoon/);
        await ask('Read AI-Assist-demo-supplier-note.pdf', /Thursday morning/);
        await ask('Read SECOND.TXT', /Friday afternoon/);
        await ask('How many crates in AI-Assist-demo-supplier-note.pdf?', /Crates: 12/);
        await ask('What delivery window is on the attached supplier invoice?', /Friday afternoon/);
        await ask('Compare second.txt and AI-Assist-demo-supplier-note.pdf', /Choose one attachment/);
        await ask('Read missing.txt', /Attach the named file/);
        await page.getByRole('button', {name:'Remove attachment'}).last().click();
        await ask('summarize it', /Thursday morning/);
        await page.getByRole('button', {name:'Remove attachment'}).click();
        await ask('tell me whats inside above file', /Attach the document/);
        await ask('How much tax is on the uploaded invoice?', /Attach the document/);
        await ask('Read second.txt', /Attach the named file/);
        const scanPage = await browser.newPage({viewport:{width:850,height:160}});
        await scanPage.setContent('<p style="font:42px Arial;margin:20px">Delivery code: LOTUS</p>');
        const photo = await scanPage.screenshot();
        await scanPage.close();
        await file.setInputFiles({name:'scan.png', mimeType:'image/png', buffer:photo});
        await ask('Read this file', /Delivery code: LOTUS/);
        await page.getByRole('button', {name:'Remove attachment'}).click();
        const mixedPage=await browser.newPage();
        await mixedPage.setContent('<section style="break-after:page">Supplier cover</section><img width="650" src="data:image/png;base64,'+photo.toString('base64')+'">');
        const mixed=await mixedPage.pdf();
        await mixedPage.close();
        await file.setInputFiles({name:'mixed.pdf',mimeType:'application/pdf',buffer:mixed});
        await ask('Read page 2 of mixed.pdf', /page 2[\s\S]+Delivery code: LOTUS/i);
        await ask('Read page 1 of mixed.pdf', /Supplier cover/);
        await page.getByRole('button', {name:'Remove attachment'}).click();
        const pdfPage=await browser.newPage();
        await pdfPage.setContent('<section style="break-after:page">Cover</section><p style="font:40px Arial">Reference ALPHA</p>');
        const pages=await pdfPage.pdf();
        await pdfPage.close();
        await file.setInputFiles({name:'two-pages.pdf',mimeType:'application/pdf',buffer:pages});
        await page.getByText('Scan printed text',{exact:true}).click();
        await page.getByLabel('Page to scan').fill('3');
        await page.getByRole('button',{name:'Scan on this device'}).click();
        await page.getByText('Choose a page in this PDF.').waitFor();
        await page.getByLabel('Page to scan').fill('2');
        await page.getByLabel('Printed language').selectOption('fra');
        await page.getByRole('button',{name:'Scan on this device'}).click();
        await page.locator('.assist-answer').filter({hasText:/two-pages.pdf · page 2[\s\S]+ALPHA/}).waitFor({timeout:90000});
        await ask('summarize it', /page 2[\s\S]+ALPHA/);
        await ask('What is on page 1?', /Page 1\s+Cover(?![\s\S]*ALPHA)/);
        await page.getByRole('button',{name:'Read contents'}).click();
        await page.locator('.assist-answer').filter({hasText:/Page 1\s+Cover\s+Page 2\s+Reference ALPHA/}).waitFor();
        await ask('What reference is listed in this PDF?', /Page 2\s+Reference ALPHA/);
        await ask('Read page 3 of this PDF', /Page 3 is unavailable/);
        await ask('Find reference on page 1?', /couldn’t find matching text/);
        assert.deepEqual(outgoing, []);
        await ask('How do I make a sale?', /\S/);
        assert(outgoing.some(address => address.endsWith('/ask-posnic/ask')));
        await page.getByRole('button',{name:'New chat',exact:true}).click();
        await page.getByRole('button',{name:'Chat history',exact:true}).click();
        await page.locator('#assist-drawer').getByRole('button',{name:'How do I make a sale?',exact:true}).first().click();
        await page.locator('.assist-answer').first().waitFor();
        outgoing.length=0;
        await ask('Read two-pages.pdf', /Attach the named file/);
        assert.deepEqual(outgoing,[]);
        await file.setInputFiles({name:'private-note.txt',mimeType:'text/plain',buffer:Buffer.from('Delivery window: Friday noon')});
        const card=page.locator('.assist-local-file').filter({hasText:'private-note.txt'});
        await card.waitFor();
        await file.setInputFiles({name:'private-prices.csv',mimeType:'text/csv',buffer:Buffer.from('itemid,selling_price\nLIME-300,80')});
        await page.getByRole('button',{name:'Review SKU and selling price only'}).click();
        const approve=page.getByRole('button',{name:'Approve price updates'});
        await approve.waitFor();
        async function switchEdition(cloud,expired){
            await page.getByRole('button',{name:'Close chat'}).click();
            const changed=await page.request.post(url.origin+'/beta/edition',{data:{cloud,expired}});
            assert.equal(changed.status(),200);
            const [access]=await Promise.all([
                page.waitForResponse(response=>response.url().endsWith('/ask-posnic/access')),
                page.getByRole('button',{name:'Open AI Assist'}).click(),
            ]);
            assert.equal((await access.json()).data.cloud,cloud);
        }
        await switchEdition(false,true);
        await card.waitFor({state:'hidden'});
        assert.equal(await approve.count(),0);
        outgoing.length=0;
        await ask('Read private-note.txt',/Renew Posnic Cloud/);
        await page.getByRole('link',{name:'Renew Cloud subscription'}).waitFor();
        assert.deepEqual(outgoing,[]);
        await switchEdition(true,false);
        await card.waitFor();
        await approve.waitFor();
        outgoing.length=0;
        await ask('Read private-note.txt',/Friday noon/);
        assert.deepEqual(outgoing,[]);
        console.log('Attachment questions passed in Edge. Sample PDF: '+sample);
    } finally {
        await browser.close();
    }
}
main().catch(error => {console.error(error); process.exitCode=1;});
