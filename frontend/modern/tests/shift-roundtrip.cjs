const assert = require('node:assert/strict');

module.exports = async function verifyShift(page, { origin, db, preparePage }) {
    assert.ok(['localhost', '127.0.0.1'].includes(new URL(origin).hostname));
    assert.equal(new URL(page.url()).origin, origin);
    const registers = db.collection('cashregister');
    const sales = db.collection('sales');
    assert.equal(await registers.countDocuments(), 0);
    assert.equal(await sales.countDocuments(), 0);
    const press = key => page.keyboard.press(key);
    const capture = async name => {
        if (process.env.BOARD) await page.screenshot({ path: process.env.BOARD + '/' + name + '.png' });
    };
    const watch = path => page.waitForResponse(r => new URL(r.url()).pathname === path && r.request().method() !== 'OPTIONS');
    const physical = '000000000000000000000703';
    const picker = '#choose_register_model + .select2 .select2-selection';
    const search = '.register-picker-list .select2-search__field';
    const results = '.register-picker-list .select2-results__option[aria-selected]';
    const browse = async () => {
        await page.focus(picker);
        await press('Enter');
        await page.waitForSelector(search + ':focus',{timeout:7000});
    };
    await page.waitForSelector(picker);
    if(process.argv.includes('--fast-float')){
        await browse();
        // Insert one digit between Select2's immediate and deferred focus.
        await page.evaluate(()=>{
            $('#choose_register_model').one('select2:close.test',()=>queueMicrotask(()=>{
                const field=document.querySelector('#opening_float');
                field.focus();
                field.select();
                window.floatBlurs=0;
                field.addEventListener('blur',()=>window.floatBlurs++,{once:true});
                document.execCommand('insertText',false,'1');
            }));
        });
        await press('Enter');
        await page.waitForSelector('#opening_float:focus',{timeout:4000});
        // Wait past the queued close handlers. A temporary blur can swallow
        // a real keystroke even when focus and the caret eventually return.
        await page.evaluate(()=>new Promise(done=>setTimeout(done,0)));
        assert.equal(await page.evaluate(()=>window.floatBlurs),0,'Closing the picker stole focus from opening cash');
        const state=await page.$eval('#opening_float',el=>[el.value,el.selectionStart,el.selectionEnd]);
        console.log('STATE fast opening digit',state);
        assert.deepEqual(state,['1',1,1]);
        await page.keyboard.type('00');
        await capture('fast-entry');
        assert.equal(await page.$eval('#opening_float',el=>el.value),'100');
        for(let pass=0;pass<25;pass++){
            await browse();await press('Enter');
            await page.waitForSelector(picker+':focus',{timeout:3000});
            await press('Tab');
            await page.waitForSelector('#opening_float:focus',{timeout:3000});
            await page.keyboard.down('Control');await press('a');await page.keyboard.up('Control');
            // Distinct values detect missed input even after a successful pass.
            const amount=String(101+pass);
            await page.keyboard.type(amount);
            const value=await page.$eval('#opening_float',el=>el.value);
            assert.equal(value,amount);
        }
        console.log('STATE 25 register choices with immediate float passed');
        await page.focus(picker);
    }
    if (process.argv.includes('--many-registers')) {
        await browse();
        assert.equal(await page.$$eval(results, options => options.length), 13);
        await page.keyboard.type('uNTeR 70');
        await page.waitForFunction(sel => document.querySelectorAll(sel).length === 9, {}, results);
        await press('ArrowDown');
        await press('Escape');
        await page.waitForSelector(picker + ':focus');
        assert.ok(await page.$eval('#choose_register_model', el => el.value.endsWith('701')));
        await page.tap(picker);
        await page.waitForSelector(search + ':focus');
        await page.keyboard.type('704');
        await page.click(results);
        assert.ok(await page.$eval('#choose_register_model', el => el.value.endsWith('704')));
        await browse();
        await page.keyboard.type('ter 70');
        const highlighted = '.register-picker-list .select2-results__option--highlighted';
        const counter = () => page.$eval(highlighted, el => el.textContent);
        await page.waitForFunction(sel => document.querySelectorAll(sel).length === 9, {}, results);
        const start = await counter();
        assert.ok(['Counter 701', 'Counter 704'].includes(start));
        await page.$$eval(results, rows => rows[1].dispatchEvent(new MouseEvent('mouseover', { bubbles: true })));
        assert.equal(await counter(), start, 'stationary pointer changed the filtered selection');
        if (start === 'Counter 701') {
            await press('ArrowDown');
            assert.equal(await counter(), 'Counter 702');
            await press('ArrowDown');
        } else {
            await press('ArrowUp');
        }
        assert.equal(await counter(), 'Counter 703');
        // Reproduce the desktop repaint with a stationary pointer on the first row.
        await page.$eval(results, el => el.dispatchEvent(new MouseEvent('mouseover', { bubbles: true })));
        await capture('picker-filter');
        assert.equal(await counter(), 'Counter 703');
        await press('Enter');
    } else {
        await browse();
        await press('Enter');
    }
    await page.waitForSelector(picker + ':focus');
    assert.equal(await page.$eval('#choose_register_model', el => el.value), physical);
    await press('Tab');
    await page.waitForSelector('#opening_float:focus');
    await page.keyboard.down('Control');
    await press('a');
    await page.keyboard.up('Control');
    const initialFloat = process.argv.includes('--local-float') ?
        (process.argv.includes('--arabic-float') ? '١٠٠٫٠٠' : '100,00') : '100';
    await page.keyboard.type(initialFloat);
    assert.equal(await page.$eval('#opening_float',el=>el.value),initialFloat);
    if (process.argv.includes('--many-registers')) {
        const selectCounter = async suffix => {
            await browse();
            await page.keyboard.type(suffix);
            await page.waitForFunction(sel => document.querySelectorAll(sel).length === 1, {}, results);
            await press('Enter');
            await page.waitForSelector(picker + ':focus');
            assert.ok(await page.$eval('#choose_register_model',(el,id)=>el.value.endsWith(id),suffix));
            await press('Tab');
            await page.waitForSelector('#opening_float:focus');
        };
        await selectCounter('704');
        await capture('other-drawer');
        assert.equal(await page.$eval('#opening_float',el=>el.value),'0.00','Opening cash followed the cashier to another drawer');
        await page.keyboard.down('Control');await press('a');await page.keyboard.up('Control');
        await page.keyboard.type('275');
        await selectCounter('703');
        assert.equal(await page.$eval('#opening_float',el=>el.value),initialFloat);
        await selectCounter('704');
        assert.equal(await page.$eval('#opening_float',el=>el.value),'275');
        await selectCounter('703');
        assert.equal(await page.$eval('#opening_float',el=>el.value),initialFloat);
        assert.equal(await registers.countDocuments(),0);
        console.log('STATE separate opening cash drafts for 703 and 704, no writes');
    }
    if (process.argv.includes('--refresh-picker')) {
        const refresh = '#registerselect_form .register-refresh';
        const branches = db.collection('branches');
        const extra = {register_id: '000000000000000000000704', register_name: 'Counter 704'};
        await branches.updateOne({branch_name:'Test Bakery'}, {$push:{register:{$each:[extra],$position:0}}});
        await page.click(refresh);
        await page.waitForFunction(() => document.querySelector('#choose_register_model').options.length === 2);
        assert.equal(await page.$eval('#choose_register_model', el => el.value), physical);
        assert.equal(await page.$eval('#opening_float', el => el.value), initialFloat);
        assert.equal(await registers.countDocuments(), 0);
        await branches.updateOne({branch_name:'Test Bakery'}, {$pull:{register:{register_id:extra.register_id}}});
        await page.focus('#opening_float');
        console.log('STATE signed-in refresh kept counter 703 and float 100 after reorder without opening');
    }
    await press('Tab');
    await page.waitForSelector('#open_register_log:focus');
    await capture('float');
    if (process.argv.includes('--lost-open')) {
        // Let the real write finish, then discard just the first reply at the UI boundary.
        await page.evaluate(() => {
            const request = PosnicPro.request;
            window.openAttempts = [];
            // Test repeat keys while the first write is pending, even on fast local databases.
            const repeatSent = new Promise(resolve => { window.releaseOpenReply = resolve; });
            PosnicPro.request = function (params, done, fail) {
                if (params.url !== 'registers/registerAdd') return request.apply(this, arguments);
                window.openAttempts.push(JSON.parse(params.data));
                if (window.openAttempts.length !== 1) return request.apply(this, arguments);
                return request.call(this, params, response => {
                    window.openSaved = response.type === 'success';
                    repeatSent.then(() => fail({status:0}));
                }, fail);
            };
        });
        await press('Enter');
        await press('Enter');
        await page.evaluate(() => window.releaseOpenReply());
        await page.waitForSelector('#registerselect_form .register-refresh:focus');
        assert.ok(await page.evaluate(() => window.openSaved));
        assert.equal(await registers.countDocuments(), 1);
        const savedId = String((await registers.findOne())._id);
        assert.ok(await page.$eval('#open_register_log', el => el.disabled));
        await page.evaluate(() => PosnicPro.users.loginregisterSelectFormSubmit());
        assert.equal(await page.evaluate(() => window.openAttempts.length), 1);
        await capture('lost-open');
        await press('Enter');
        await page.waitForFunction(() => document.querySelector('#choose_register_model option:checked')?.dataset.session);
        assert.equal(await page.$eval('#choose_register_model option:checked', el => el.dataset.session), savedId);
        assert.equal(await page.$eval('#open_register_log', el => el.textContent.trim()), 'Resume');
        assert.ok(await page.$eval('#opening_float', el => !el.getClientRects().length));
        assert.equal(await page.evaluate(() => window.openAttempts.length), 1);
        await page.waitForSelector(picker + ':focus');
        await press('Tab');
        await page.waitForSelector('#open_register_log:focus');
        await capture('resume-recovered');
        console.log('STATE dropped saved reply, repeat Enter blocked, Refresh offered the same session with no new float');
    }
    const opening = watch('/registers/registerAdd');
    await press('Enter');
    const opened = await opening;
    assert.equal(opened.status(), 200);
    if (process.argv.includes('--lost-open')) {
        const sent = JSON.parse(opened.request().postData());
        assert.equal(sent.resume_session_id, String((await registers.findOne())._id));
        assert.equal(sent.opening_float, 0);
        assert.equal(await registers.countDocuments(), 1);
    }
    await page.waitForFunction(() => location.pathname.endsWith('dashboard.html') && localStorage.getItem('branch_id_set'));
    let sessionId = await page.evaluate(() => localStorage.getItem('cash_register_id'));
    const shift = await registers.findOne();
    assert.equal(shift.register_status, 'Opened');
    assert.equal(Number(shift.opening_float), 100);
    assert.equal(String(shift._id), sessionId);
    console.log('STATE opened float 100');
    if (process.argv.includes('--register-overview')) {
        const extra = Array.from({ length: 12 }, (_, index) => ({
            register_id: String(704 + index).padStart(24, '0'),
            register_name: index === 0 ? 'International departures · متجر المطار · KASSE-704' : 'Counter ' + (704 + index)
        }));
        const result = await db.collection('branches').updateOne({ branch_name: 'Test Bakery' },
            { $push: { register: { $each: extra } } });
        assert.equal(result.modifiedCount, 1);
        await page.setViewport({ width: 390, height: 768 });
        await page.goto(origin + '/public/dashboard.html#/registers', { waitUntil: 'domcontentloaded', timeout: 90000 });
        const table = '#register_overview_body';
        await page.waitForFunction(selector => document.querySelector(selector)?.rows.length === 13, {}, table);
        const target = table + ' .register-open-btn[data-idx="1"]';
        const failures = [];
        for (const [width, dir] of [[390, 'ltr'], [320, 'rtl'], [1024, 'ltr']]) {
            await page.setViewport({ width, height: 768 });
            await page.evaluate(d => { document.documentElement.dir = d; }, dir);
            await page.$eval(table, el => el.rows[1].scrollIntoView({ block: 'center', behavior: 'instant' }));
            const bounds = await page.$eval(target, el => {
                const box = el.getBoundingClientRect();
                const wrap = el.closest('.table-responsive');
                const rect = wrap.getBoundingClientRect();
                const label = el.querySelector('lang') || el;
                const range = document.createRange();
                range.selectNodeContents(label);
                const luminance = color => {
                    const rgb = color.match(/[0-9.]+/g).slice(0, 3).map(Number).map(n => n / 255)
                        .map(c => c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
                    return rgb[0] * .2126 + rgb[1] * .7152 + rgb[2] * .0722;
                };
                const bg = luminance(getComputedStyle(el).backgroundColor);
                const fg = luminance(getComputedStyle(label).color);
                return { overflow: wrap.scrollWidth - wrap.clientWidth, height: box.height,
                    label: label.innerText.trim(), lines: range.getClientRects().length, contrast: (Math.max(bg,fg)+.05)/(Math.min(bg,fg)+.05),
                    fits: box.left >= rect.left && box.right <= rect.right && box.left >= 0 && box.right <= innerWidth };
            });
            console.log('STATE shift overview', width, dir, JSON.stringify(bounds));
            await capture('overview-' + width);
            if (!bounds.fits || bounds.height < 44 || bounds.overflow || bounds.contrast < 4.5 ||
                !bounds.label || bounds.lines !== 1) failures.push(width);
        }
        assert.deepEqual(failures, []);
        await page.setViewport({ width: 390, height: 768 });
        await page.focus(target);
        await press('Enter');
        await page.waitForSelector('#register_open_modal.show #register_open_float:focus', { visible: true, timeout: 5000 });
        assert.equal(await page.$eval('#register_open_name', el => el.textContent), extra[0].register_name);
        await page.keyboard.type('125');
        assert.equal(await page.$eval('#register_open_float', el => el.value), '125');
        await capture('open-review');
        await press('Escape');
        await page.waitForSelector(target + ':focus', { timeout: 5000 });
        assert.deepEqual(await registers.findOne(), shift);
        assert.equal(await registers.countDocuments(), 1);
        assert.equal(await sales.countDocuments(), 0);
        console.log('STATE shift overview cancel restored focus and preserved the original shift');
        if (!process.argv.includes('--overview-sale')) return;
        let opens = 0;
        page.on('request', req => {
            if (req.method() === 'POST' && new URL(req.url()).pathname === '/registers/registerAdd') opens++;
        });
        await press('Enter');
        await page.waitForSelector('#register_open_float:focus', { visible: true, timeout: 5000 });
        await page.keyboard.type('1,250');
        await press('Enter');
        await page.waitForSelector('#register_open_float:focus[aria-invalid="true"]', { timeout: 4000 });
        await page.keyboard.down('Control');
        await press('a');
        await page.keyboard.up('Control');
        await page.keyboard.type('125,50');
        await page.keyboard.down('Enter');
        await page.keyboard.down('Enter');
        await page.keyboard.up('Enter');
        const confirm = '#register_open_modal .modal-footer .btn-primary';
        await page.waitForSelector(confirm + ':focus', { visible: true, timeout: 4000 });
        assert.equal(opens, 0);
        await capture('confirm-float');
        const written = watch('/registers/registerAdd');
        await press('Enter');
        await press('Enter');
        const response = await (await written).json();
        assert.equal(response.type, 'success');
        sessionId = String(response.data);
        await page.waitForFunction(id => localStorage.getItem('cash_register_id') === id &&
            window.PosnicPro.registers.reportSession === id && window.PosnicPro.registers.reportReady, {}, sessionId);
        assert.equal(await page.$eval('#register_name', el => el.textContent), extra[0].register_name);
        assert.equal(opens, 1);
        const other = await registers.findOne({ register_id: new (require('mongodb').ObjectId)(extra[0].register_id) });
        assert.equal(String(other._id), sessionId);
        assert.equal(Number(other.opening_float), 125.5);
        assert.equal(await registers.countDocuments(), 2);
        assert.deepEqual(await registers.findOne({ _id: shift._id }), shift);
        await page.waitForSelector(table + ' tr[aria-current=true] #register-overview-name-1', { timeout: 5000 });
        assert.equal(await page.$$eval(table + ' tr[aria-current=true]', rows => rows.length), 1);
        assert.equal(await page.$eval(table + ' tr:first-child button', el => el.textContent.trim()), 'Resume');
        await capture('selected-register');
        if (!process.argv.includes('--compact-sale')) await page.setViewport({ width: 1366, height: 768 });
        console.log('STATE shift overview confirmed once with original register unchanged');
    }
    if (process.argv.includes('--register-header')) {
        await page.setViewport({ width: 390, height: 768 });
        await page.goto(origin + '/public/dashboard.html#/registers');
        await page.waitForSelector('#counted_cash_amount', { visible: true, timeout: 60000 });
        const issues = [];
        async function inspect(label) {
            const result = await page.evaluate(() => {
                const rect = el => {
                    const r = el.getBoundingClientRect();
                    return [r.left, r.top, r.width, r.height].map(Math.round);
                };
                const bar = document.querySelector('.topbar-mobile');
                const controls = [...bar.querySelectorAll('button, a.menu-hamburger, a.topbar-toggle-hamburger')];
                return { width: innerWidth, bar: rect(bar), controls: controls.map(rect),
                    margin: getComputedStyle(document.querySelector('.rightbar')).marginLeft };
            });
            console.log('HEADER', label, JSON.stringify(result));
            if (result.bar[0] !== 0 || result.bar[2] !== result.width || result.controls.length !== 3 ||
                result.controls.some(([x,y,w,h]) => x < 0 || x + w > result.width || y < 0 || w < 44 || h < 44)) {
                issues.push(label);
            }
        }
        await inspect('fresh');
        await capture('header-fresh');
        for (const dir of ['ltr', 'rtl']) {
            await page.evaluate(d => document.documentElement.dir = d, dir);
            for (const width of [390, 320, 767]) {
                await page.setViewport({ width: 1024, height: 768 });
                await new Promise(resolve => setTimeout(resolve, 500));
                await page.setViewport({ width, height: 768 });
                await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
                const label = dir + '-' + width;
                await inspect(label);
                if (width === 390) await capture('header-' + label);
                await new Promise(resolve => setTimeout(resolve, 500));
                await inspect(label + '-settled');
                if (width !== 390) continue;
                const stamp = await page.$eval('#open_date', el => ({
                    text: el.textContent, direction: getComputedStyle(el).direction, isolated: getComputedStyle(el).unicodeBidi
                }));
                assert.ok(stamp.text && stamp.text !== '—');
                assert.equal(stamp.isolated, 'isolate');
                if (/am|pm/i.test(stamp.text)) assert.equal(stamp.direction, 'ltr');
                const searchButton = '#posnic-mobile-search';
                await page.focus(searchButton);
                await press('Enter');
                await page.waitForSelector('#cmdk-input:focus', { visible: true, timeout: 5000 });
                await press('Escape');
                await page.waitForSelector(searchButton + ':focus', { timeout: 5000 });
                await press('Tab');
                await page.waitForSelector('.topbar-mobile .topbar-toggle-hamburger:focus', { timeout: 5000 });
                await press('Enter');
                await page.waitForSelector('body.topbar-toggle-menu .topbar', { visible: true, timeout: 5000 });
                await capture('options-' + dir);
                await press('Enter');
                await page.waitForSelector('body:not(.topbar-toggle-menu)', { timeout: 5000 });
                await press('Tab');
                await page.waitForSelector('.topbar-mobile .menu-hamburger:focus', { timeout: 5000 });
                await press('Enter');
                await page.waitForSelector('body.toggle-menu .leftbar', { visible: true, timeout: 5000 });
                await press('Enter');
                await page.waitForSelector('body:not(.toggle-menu)', { timeout: 5000 });
                console.log('STATE shift header keyboard passed', dir);
            }
        }
        assert.deepEqual(issues, []);
        assert.deepEqual(await registers.findOne(), shift);
        assert.equal(await sales.countDocuments(), 0);
        return;
    }
    if(process.argv.includes('--shift-header')){
        await require('./shift-header.cjs')(page,origin,db,capture);
        assert.deepEqual(await registers.findOne(),shift);
        assert.equal(await sales.countDocuments(),0);
        return;
    }
    if(['--counter-invoices','--minute','--shift-sales'].some(flag=>process.argv.includes(flag)))return;
    if (process.argv.includes('--replica-shift')) {
        // Model the disconnected copy with matching cached cashier and device.
        const copy = { ...shift, _syncMeta: { src: 'remote', at: new Date() } };
        await registers.replaceOne({ _id: shift._id }, copy);
        const rejected = watch('/sales/keyboard-preview');
        await page.goto(origin + '/public/keyboard-sale.html');
        const response = await rejected;
        assert.equal(response.status(), 409);
        assert.equal((await response.json()).code, 'REGISTER_REQUIRED');
        await page.waitForSelector('.sale-recovery a:focus');
        await press('Enter');
        await page.waitForSelector('#salesRegisterModal.show #sales_choose_register_model', { visible:true });
        const option = '#sales_choose_register_model option[value="' + physical + '"]';
        await page.waitForSelector(option);
        assert.ok(await page.$eval(option, el => el.dataset.inuse === '1' && el.dataset.mine === '' && !el.dataset.session));
        assert.ok(await page.$eval('#salesRegisterModal .modal-footer button', el => el.disabled));
        assert.ok(await page.$eval('#sales_opening_float', el => !el.getClientRects().length));
        if (process.argv.includes('--refresh-picker')) {
            const combo = '#sales_choose_register_model + .select2 .select2-selection';
            const refresh = '#salesRegisterModal .register-refresh';
            await page.waitForSelector(combo + ':focus');
            await page.setViewport({width:320,height:568});
            await capture('occupied-small');
            const usable = await page.$eval(refresh, el => {
                const r = el.getBoundingClientRect();
                return r.left >= 0 && r.right <= innerWidth && r.height >= 44 &&
                    el.contains(document.elementFromPoint(r.x+r.width/2, r.y+r.height/2));
            });
            assert.ok(usable);
            await press('Tab');
            await page.waitForSelector(refresh + ':focus');
            await page.setOfflineMode(true);
            try {
                await press('Enter');
                await page.waitForFunction(() => document.querySelector('#salesRegisterModal .register-inuse-note')
                    .textContent.includes('Refresh failed'));
                assert.ok(await page.$eval('#sales_open_register', el => el.disabled));
                await capture('refresh-unavailable');
            } finally {
                await page.setOfflineMode(false);
            }
            assert.equal(await page.$eval(refresh, el => document.activeElement === el), true);
            await db.collection('branches').updateOne({branch_name:'Test Bakery'}, {$push:{register:{
                register_id:'000000000000000000000704', register_name:'Counter 704'
            }}});
            await press('Enter');
            await page.waitForSelector(combo + ':focus');
            assert.equal(await page.$eval('#sales_choose_register_model', el => el.value), physical);
            assert.ok(await page.$eval('#sales_open_register', el => el.disabled));
            await press('Enter');
            await page.waitForSelector(search + ':focus');
            await page.keyboard.type('704');
            await press('Enter');
            await page.waitForSelector('#sales_opening_float', {visible:true});
            assert.equal(await page.$eval('#sales_open_register', el => el.disabled), false);
            assert.equal(await registers.countDocuments(), 1);
            assert.equal(await sales.countDocuments(), 0);
            await capture('available-small');
            await page.setViewport({width:1366,height:768});
            await capture('available');
            if (process.argv.includes('--sales-register-open')) {
                let writes = 0;
                page.on('request', req => {
                    if (new URL(req.url()).pathname === '/registers/registerAdd' && req.method() === 'POST') writes++;
                });
                const typeOpening = async value => {
                    await page.focus('#sales_opening_float');
                    await page.keyboard.down('Control');
                    await press('a');
                    await page.keyboard.up('Control');
                    await page.keyboard.type(value);
                    assert.equal(await page.$eval('#sales_opening_float', el => el.value), value);
                    await press('Tab');
                };
                if (process.argv.includes('--local-float')) {
                    await typeOpening('-35');
                    await press('Enter');
                    await page.waitForSelector('#sales_opening_float[aria-invalid="true"]:focus');
                    assert.equal(writes, 0);
                    await typeOpening('35.555');
                    const rejected = watch('/registers/registerAdd');
                    await press('Enter');
                    assert.equal((await rejected).status(), 400);
                    await page.waitForSelector('#sales_opening_float[aria-invalid="true"]:focus');
                    assert.equal(await registers.countDocuments(), 1);
                    assert.equal(writes, 1);
                    console.log('STATE rejected negative locally and excess precision on server, no new shift');
                    assert.ok(await page.$eval('#sales_opening_float_error', el =>
                        el.offsetHeight > 0 && parseFloat(getComputedStyle(el).fontSize) >= 14 && el.textContent.includes('2')));
                    assert.equal(await page.$('.jq-toast-single.jq-icon-error'), null);
                    await capture('float-invalid');
                    writes = 0;
                    await typeOpening(process.argv.includes('--arabic-float') ? '٣٥٫٥٠' : '35,50');
                } else await typeOpening('35');
                await page.waitForSelector('#sales_open_register:focus');
                const confirmed = watch('/registers/registerAdd');
                await press('Enter');
                await press('Enter');
                assert.equal((await confirmed).status(), 200);
                await page.waitForSelector('#salesRegisterModal', {hidden:true});
                const second = await registers.findOne({ _id: { $ne: shift._id } });
                assert.ok(second);
                assert.equal(String(second.register_id), '000000000000000000000704');
                assert.equal(Number(second.opening_float), process.argv.includes('--local-float') ? 35.5 : 35);
                assert.equal(await page.evaluate(() => localStorage.getItem('cash_register_id')), String(second._id));
                assert.equal(await registers.countDocuments(), 2);
                assert.deepEqual(await registers.findOne({ _id: shift._id }), copy);
                assert.equal(writes, 1);
                assert.equal(await sales.countDocuments(), 0);
                console.log('STATE double Enter opened 704 once, 703 unchanged and no orders. Float',second.opening_float);
                return;
            }
            console.log('STATE closed-network failure, retry, read-only selection, another register available, no writes');
        }
        await page.goto(origin + '/public/dashboard.html#/registers');
        const rows = '#register_overview_body tr';
        await page.waitForFunction(selector => document.querySelector(selector)?.textContent.includes('Read only'), {}, rows);
        const actions = await page.$$eval(rows, all => all.map(row =>
            [row.cells[1].textContent, !!row.querySelector('.register-open-btn')]));
        const expected = [['Counter 703', false]];
        if (process.argv.includes('--refresh-picker')) expected.push(['Counter 704', true]);
        assert.deepEqual(actions, expected);
        assert.ok(await page.$eval('#register_cloeButton', el => el.disabled || !el.offsetWidth));
        const label = await page.$eval(rows + ' .register-replica', el => {
            const style = getComputedStyle(el);
            const light = value => {
                const rgb = value.match(/\d+/g).slice(0,3).map(Number).map(n => n/255)
                    .map(n => n <= .04045 ? n/12.92 : ((n+.055)/1.055)**2.4);
                return rgb[0]*.2126 + rgb[1]*.7152 + rgb[2]*.0722;
            };
            const a=light(style.color), b=light(style.backgroundColor);
            return {contrast:(Math.max(a,b)+.05)/(Math.min(a,b)+.05), size:parseFloat(style.fontSize)};
        });
        console.log('STATE read only label', label);
        assert.ok(label.contrast>=4.5 && label.size>=14);
        await capture('replica-shift');
        assert.deepEqual(await registers.findOne(), copy);
        assert.equal(await sales.countDocuments(), 0);
        assert.equal(await db.collection('stocklogs').countDocuments(), 0);
        console.log('STATE mirrored shift read only, checkout rejected, no resume, no postings');
        return;
    }
    const preview = watch('/sales/keyboard-preview');
    await page.goto(origin + '/public/keyboard-sale.html');
    const session = await (await preview).json();
    assert.equal(String(session.registerId), sessionId);
    await page.waitForSelector('#product-query:focus');
    if (session.salesTeamEnabled) {
        await page.keyboard.type('PNSELL1-00000000-0000-4000-8000-000000000154');
        await press('Enter');
        await page.waitForFunction(() => document.querySelector('.seller-trigger')?.textContent.includes('Meena'));
    }
    await page.keyboard.type('Cro');
    await press('Enter');
    await page.waitForSelector('#kb-save:enabled');
    await capture('shift-sale');
    let payment;
    const compact = process.argv.includes('--compact-sale');
    if (compact) {
        await page.click('#open-cart');
        await page.waitForSelector('#review:enabled', { visible: true });
        await page.click('#review');
        await page.waitForSelector('#cash[open] #confirm:enabled', { visible: true });
        await capture('compact-payment');
    }
    if (process.argv.includes('--switch-before-save')) {
        if (compact) {
            await page.$eval('#cash-given', input => input.select());
            await page.keyboard.type('50');
        }
        const other = await page.browserContext().newPage();
        try {
            await preparePage?.(other);
            await other.setViewport({ width: 1024, height: 768 });
            await other.goto(origin + '/public/dashboard.html#/registers', { waitUntil: 'domcontentloaded', timeout: 90000 });
            const resume = async (index, id) => {
                await other.bringToFront();
                console.log('STATE shift selecting register row', index);
                const button = '#register-overview-action-' + index;
                await other.waitForSelector(button, { visible: true, timeout: 60000 });
                assert.equal(await other.$eval(button, el => el.textContent.trim()), 'Resume');
                await other.click(button);
                await other.waitForSelector('#register_open_modal.show .modal-footer .btn-primary:focus');
                await other.keyboard.press('Enter');
                await other.waitForFunction(id => window.PosnicPro.registers.reportSession === id &&
                    window.PosnicPro.registers.reportReady, {}, id);
                await page.bringToFront();
                await page.waitForFunction(id => localStorage.getItem('cash_register_id') === id, {}, id);
            };
            await resume(0, String(shift._id));
            if (!compact) {
                await page.keyboard.down('Shift');
                await press('F9');
                await page.keyboard.up('Shift');
                await page.waitForSelector('#cash[open] #confirm:disabled', { visible: true, timeout: 5000 });
                await capture('paused-keyboard-save');
                await press('Escape');
                await page.waitForSelector('#cash:not([open])');
                await page.focus('#product-query');
                await press('F7');
                await page.waitForSelector('#cash[open] #confirm:disabled', { visible: true, timeout: 5000 });
                await capture('paused-keyboard-print');
                await press('Escape');
                await page.waitForSelector('#cash:not([open])');
                await page.focus('#product-query');
                await press('ArrowRight');
                await page.waitForSelector('#kb-save:disabled', { timeout: 5000 });
                await page.waitForFunction(() => document.querySelector('.modern-sale [role=status]')?.textContent.includes('704'), { timeout: 5000 });
                await capture('paused-quantity');
                await resume(1, sessionId);
                await capture('returned-quantity');
                await page.waitForSelector('#kb-save:enabled', { timeout: 5000 });
                await page.waitForFunction(() => document.querySelector('#sale-cart .total output').textContent.includes('80'));
                assert.equal(await sales.countDocuments(), 0);
                assert.equal(await db.collection('stocklogs').countDocuments(), 0);
                await capture('recovered-quantity');
                await page.focus('#product-query');
                await press('ArrowLeft');
                await page.waitForFunction(() => document.querySelector('#kb-save:enabled') &&
                    document.querySelector('#sale-cart .total output').textContent.includes('40'));
                console.log('STATE shift keyboard recovered edited basket without submitting');
            } else {
                await capture('other-shift');
                const paused = await page.$eval('#confirm', el => el.disabled);
                if (!paused) {
                    await page.click('#confirm');
                    await page.waitForFunction(() => document.querySelector('#cash [role=alert]')?.textContent ||
                        !document.querySelector('.lines')?.children.length, { timeout: 5000 });
                    await capture('other-shift-submit');
                }
                assert.equal(await sales.countDocuments(), 0);
                assert.equal(await db.collection('stocklogs').countDocuments(), 0);
                assert.ok(paused, 'Payment still enabled after another tab switched registers');
                assert.equal(await page.$$eval('.lines > *', rows => rows.length), 1);
                assert.match(await page.$eval('#cash-register-warning', el => el.innerText), /Resume.*704/);
                await page.$eval('#cash-given', input => input.select());
                await page.keyboard.type('50');
                assert.ok(await page.$eval('#confirm', el => el.disabled));
                await resume(1, sessionId);
                await page.waitForSelector('#confirm:enabled', { visible: true, timeout: 5000 });
                assert.equal(await sales.countDocuments(), 0);
                assert.equal(await page.$eval('#cash-given', el => el.value), '50');
                assert.ok(await page.$eval('#cash-register-warning', el => el.hidden));
                await capture('original-shift-restored');
                console.log('STATE shift returned to original payment with basket intact and zero prior charges');
            }
        } finally { await other.close(); }
    }
    if (compact) {
        payment = watch('/sales');
        await page.click('#confirm');
    } else {
        payment = watch('/sales');
        await page.keyboard.down('Shift');
        await press('F9');
        await page.keyboard.up('Shift');
    }
    assert.equal((await (await payment).json()).type, 'success');
    await page.waitForSelector('.lines:empty');
    assert.equal(await sales.countDocuments(), 1);
    assert.equal(await db.collection('stocklogs').countDocuments(), 1);
    const sale = await sales.findOne();
    assert.equal(String(sale.cashregister_id), sessionId);
    console.log('STATE posted one sale to opened register');
    if (process.argv.includes('--overview-sale')) {
        assert.equal(await registers.countDocuments(), 2);
        const first = await registers.findOne({ _id: shift._id });
        if (process.argv.includes('--switch-before-save')) {
            assert.deepEqual(first.register_sales, shift.register_sales);
            assert.equal(first.opening_float, shift.opening_float);
        } else assert.deepEqual(first, shift);
        const selected = await registers.findOne({ register_id: new (require('mongodb').ObjectId)('000000000000000000000704') });
        assert.equal(selected.register_sales.length, 1);
        assert.equal(Number(selected.register_sales[0].register_amount), 40);
        console.log('STATE shift first sale posted once to 704 with 703 opening and sales unchanged');
        if (!process.argv.includes('--compact-sale')) return;
        await page.goto(origin + '/public/dashboard.html#/registers');
        const resume = '#register-overview-action-0';
        await page.waitForSelector(resume, { visible: true, timeout: 60000 });
        await page.waitForSelector('#expected_cash_amount', { visible: true, timeout: 60000 });
        assert.equal(Number(await page.$eval('#expected_cash_amount', el => el.textContent)), 165.50);
        await page.focus(resume);
        await press('Enter');
        await page.waitForSelector('#register_open_modal.show .modal-footer .btn-primary:focus', { timeout: 5000 });
        assert.equal(await page.$eval('#register_open_name', el => el.textContent), 'Counter 703');
        assert.equal(await page.$eval('#register_open_float', el => el.getClientRects().length), 0);
        await capture('resume-original');
        const resumed = watch('/registers/registerAdd');
        await press('Enter');
        const reply = await resumed;
        assert.equal(JSON.parse(reply.request().postData()).resume_session_id, String(shift._id));
        assert.equal((await reply.json()).type, 'success');
        await page.waitForFunction(id => localStorage.getItem('cash_register_id') === id &&
            window.PosnicPro.registers.reportSession === id && window.PosnicPro.registers.reportReady, {}, String(shift._id));
        await page.waitForSelector('#register_overview_body tr[aria-current=true] #register-overview-name-0');
        assert.equal(Number(await page.$eval('#expected_cash_amount', el => el.textContent)), 100);
        assert.equal(await registers.countDocuments(), 2);
        assert.deepEqual(await registers.findOne({ _id: selected._id }), selected);
        assert.equal(await sales.countDocuments(), 1);
        assert.equal(await db.collection('stocklogs').countDocuments(), 1);
        await capture('resumed-original');
        console.log('STATE shift resumed 703 at 100, retained 704 at 165.50 and one sale');
        return;
    }
    const tenders = [];
    if (process.argv.includes('--custom-counts')) {
        // Synthetic tender history only in this disposable test register.
        tenders.push(['Gift card', 11], ['Gift_card', 22], ['QR / 店 (A)', 33], ['Club "Gold" & More', 44], ['Card', 55]);
        await registers.updateOne({ _id: shift._id }, {
            $set: { countedAmount: [{ paymenttype: 'Credit Card', value: 50 }] },
            $push: { register_sales: { $each: tenders.map(([register_paymentmode, register_amount]) =>
                ({ register_paymentmode, register_amount })) } }
        });
        await page.goto(origin + '/public/dashboard.html#/registers');
        const readRows = async () => {
            await page.waitForSelector('#counted_cash_amount', { visible: true, timeout: 60000 });
            const rows = await page.$$eval('#payment_tally_tbody tr', list => list.map(row => ({
                name: row.querySelector('th').textContent.trim().toLowerCase(),
                id: row.querySelector('a.editable').id,
                counted: row.querySelector('a.editable').textContent.trim(),
                difference: row.lastElementChild.querySelector('.register_price_fields').textContent.trim()
            })));
            assert.equal(new Set(rows.map(r => r.id)).size, rows.length);
            return Object.fromEntries(rows.map(r => [r.name, r]));
        };
        const initial = await readRows();
        assert.equal(initial.card.counted, '50.00');
        for (const [name, amount] of tenders) {
            const key = name.toLowerCase();
            assert.ok(initial[key], JSON.stringify(initial));
            await page.focus('#' + initial[key].id);
            await press('Enter');
            const input = '#payment_tally_tbody .editable-input input';
            await page.waitForSelector(input + ':focus', { visible: true, timeout: 6000 });
            await page.keyboard.down('Control');
            await press('a');
            await page.keyboard.up('Control');
            await page.keyboard.type(String(amount + 1));
            const written = watch('/registers/registerCountedAmount');
            await press('Enter');
            assert.equal((await written).status(), 200);
            await page.waitForSelector(input, { hidden: true, timeout: 6000 });
            assert.equal(Number((await readRows())[key].difference), 1);
        }
        await page.reload();
        const rows = await readRows();
        const saved = await registers.findOne({ _id: shift._id });
        assert.equal(saved.register_status, 'Opened');
        assert.equal(saved.countedAmount.length, tenders.length);
        assert.equal(rows.cash.counted, initial.cash.counted);
        for (const [name, amount] of tenders) {
            const key = name.toLowerCase();
            const stored = name === 'Card' ? 'Credit Card' : key;
            assert.equal(Number(saved.countedAmount.find(c => c.paymenttype === stored).value), amount + 1);
            assert.equal(Number(rows[key].counted), amount + 1);
            assert.equal(Number(rows[key].difference), 1);
        }
        await page.$eval('#payment_tally_tbody', el => el.scrollIntoView({ block: 'center' }));
        await capture('custom-counts');
        console.log('STATE shift custom counts survived reload and cash remained unchanged');
    }
    if (process.argv.includes('--shift-reports')) {
        await require('./shift-reports.cjs')(page, { origin, sale, physical, capture });
    }
    await page.goto(origin + '/public/dashboard.html#/registers');
    await page.waitForSelector('#counted_cash_amount', { visible: true, timeout: 60000 });
    assert.equal(await page.$eval('#close_cash_counted', el => el.textContent), '—');
    await capture('tally');
    assert.equal(Number(await page.$eval('#expected_cash_amount', el => el.textContent)), 140);
    for (const asset of ['clear.png', 'loading.gif']) {
        await page.evaluate(async file => {
            const image = new Image();
            image.src = 'img/' + file;
            await image.decode();
        }, asset);
    }
    const note = value => '#register_render_amount input[data-face="' + value + '"]';
    await page.focus(note(100));
    await page.keyboard.type('1');
    await page.focus(note(10));
    await page.keyboard.type('3');
    await press('ArrowUp');
    await press('-');
    assert.equal(await page.$eval('#denomTotal', el => el.textContent), '130.00');
    await page.focus('#apply_register_count');
    assert.ok(await page.$$eval('.register-note button:first-child bdi', notes =>
        notes.length > 0 && notes.every(note => note.getClientRects().length === 1)));
    await capture('worksheet');
    await press('Enter');
    await page.waitForSelector('.editable-input input:focus', { visible: true });
    assert.equal(await page.$eval('.editable-input input:focus', el => Number(el.value)), 130);
    assert.equal(await page.$eval('#close_cash_counted', el => el.textContent), '—');
    let closes = 0;
    page.on('request', request => {
        if (request.method() === 'POST' && new URL(request.url()).pathname === '/registers/registerClose') closes++;
    });
    await press('Enter');
    await page.waitForFunction(() => document.querySelector('#close_cash_difference')?.textContent.endsWith('-10.00'));
    await page.waitForSelector('#register_cloeButton:enabled', { visible: true });
    await page.focus('#register_cloeButton');
    await press('Enter');
    await page.waitForSelector('#register_close_reason:focus[aria-required="true"][aria-invalid="true"]');
    await page.waitForSelector('#close_reason_required', { visible: true });
    assert.equal(closes, 0);
    assert.equal((await registers.findOne()).register_status, 'Opened');
    await capture('shortage');
    const recount = async () => {
        await page.waitForSelector('#close_cash_edit:focus');
        await press('Enter');
        await page.waitForSelector('.editable-input input:focus', { visible: true });
        assert.equal(await page.$eval('.editable-input input:focus', el => Number(el.value)), 130);
    };
    await page.keyboard.down('Shift');
    await press('Tab');
    await page.keyboard.up('Shift');
    for (let attempt = 0; attempt < 4; attempt++) {
        await recount();
        await press('Escape');
        await page.waitForSelector('#close_cash_edit:focus');
        assert.equal(await page.$$eval('#payment_tally_tbody .editable-input input', els => els.length), 0);
    }
    await recount();
    await page.keyboard.down('Control');
    await press('a');
    await page.keyboard.up('Control');
    if(process.argv.includes('--local-count')){
        const writes=[];
        page.on('request',req=>{
            if(new URL(req.url()).pathname==='/registers/registerCountedAmount' && req.method()==='POST')
                writes.push(JSON.parse(req.postData()).countedAmount);
        });
        const selectAll=async()=>{
            await page.keyboard.down('Control');await press('a');await page.keyboard.up('Control');
        };
        for(const bad of ['1,400','١٤٠٫٠٠١','1,40.00','-10','١٬٤٠٠']){
            await page.keyboard.type(bad);
            await press('Enter');
            await page.waitForSelector('.editable-error-block:not(:empty)',{visible:true,timeout:3500});
            const error=await page.$eval('#payment_tally_tbody .editable-error-block',el=>{
                const bounds=el.getBoundingClientRect(),cell=el.closest('td');
                const buttons=cell.querySelector('.editable-buttons').getBoundingClientRect();
                return {fits:bounds.right<=cell.getBoundingClientRect().right+1 &&
                    bounds.left>=cell.getBoundingClientRect().left-1 && bounds.top>=buttons.bottom-1,
                    described:el.id && cell.querySelector('input').getAttribute('aria-describedby')===el.id};
            });
            assert.ok(error.fits && error.described,JSON.stringify(error));
            if(bad==='١٤٠٫٠٠١'){
                const targets=await page.$$eval('#payment_tally_tbody .editable-buttons button',buttons=>buttons.map(button=>{
                    const luminance=color=>color.match(/[0-9.]+/g).slice(0,3).reduce((sum,n,i)=>{
                        const ratio=Number(n)/255;
                        return sum+[.2126,.7152,.0722][i]*(ratio<=.04045?ratio/12.92:((ratio+.055)/1.055)**2.4);
                    },0);
                    const style=getComputedStyle(button),a=luminance(style.color),b=luminance(style.backgroundColor);
                    return {height:button.getBoundingClientRect().height,contrast:(Math.max(a,b)+.05)/(Math.min(a,b)+.05)};
                }));
                assert.equal(targets.length,2);
                assert.ok(targets.every(x=>x.height>=44 && x.contrast>=4.5),JSON.stringify(targets));
                console.log('STATE count control bounds',JSON.stringify(targets));
                await capture('count-precision');
            }
            assert.equal(writes.length,0);
            assert.equal(await page.$eval('#close_cash_counted',el=>el.textContent.endsWith('130.00')),true);
            await page.focus('.editable-input input');
            await selectAll();
        }
        const raw=process.argv.includes('--arabic-float')?'١٤٠٫٠٠':'140,00';
        await page.keyboard.type(raw);
        await capture('local-count');
        await press('Enter');
        await page.waitForSelector('#close_cash_edit:focus',{timeout:5500});
        assert.deepEqual(writes,[140]);
        console.log('STATE local count rejected ambiguous input and posted 140 once');
    }else{
        await page.keyboard.type('140');
        await press('Enter');
    }
    await page.waitForFunction(() => document.querySelector('#diffrent_cash_amount')?.textContent === '0.00');
    await page.waitForSelector('#close_cash_edit:focus');
    await page.waitForSelector('#register_close_reason[aria-required="false"]:not([aria-invalid])');
    await page.waitForSelector('#close_reason_required', { hidden: true });
    console.log('STATE shortage blocked, Escape retained 130, keyboard recount returned focus');
    await page.waitForSelector('#register_cloeButton:enabled', { visible: true });
    await page.focus(note(10));
    await press('+');
    assert.equal(await page.$eval('#denomTotal', el => el.textContent), '140.00');
    const saveSheet = watch('/registers/registerDenomsubmit');
    await page.focus('#saveDenominationBtn');
    await press('Enter');
    assert.equal((await (await saveSheet).json()).type, 'success');
    await page.waitForSelector('#updateDenominationBtn:enabled', { visible:true });
    const sheets = (await registers.findOne()).cashDenomDetail;
    assert.equal(sheets.length, 1);
    assert.equal(sheets[0][0][0].value, '4');
    assert.equal(sheets[0][1][0].value, '1');
    await page.reload({waitUntil:'domcontentloaded',timeout:120000});
    await page.waitForSelector('#counted_cash_amount', { visible:true, timeout:120000 });
    assert.equal(await page.$eval('#denomTotal', el => el.textContent), '140.00');
    assert.equal(await page.$eval(note(10), el => el.value), '4');
    assert.equal(await page.$eval(note(100), el => el.value), '1');
    assert.ok(await page.$eval('#updateDenominationBtn', button => button.closest('.register-note-actions') &&
        button.getBoundingClientRect().height >= 44));
    console.log('STATE worksheet applied for review, saved 4 x 10 and 1 x 100, reload retained 140');
    const confirmed = (await registers.findOne()).countedAmount;
    assert.ok(confirmed?.length);
    async function activate(control, endpoint) {
        const result = watch('/registers/' + endpoint);
        await page.focus(control);
        await press('Enter');
        const response = await (await result).json();
        assert.equal(response.type, 'success');
        if (endpoint === 'registerDenomsubmit') assert.equal(response.message, 'Saved');
    }
    await page.focus(note(10));
    await press('-');
    await activate('#updateDenominationBtn','registerDenomsubmit');
    await page.waitForSelector('#register_delete_sheet:enabled');
    assert.equal((await registers.findOne()).cashDenomDetail[0][0][0].value,'3');
    for (const cancel of [true,false]) {
        await page.focus('#register_delete_sheet');
        await press('Enter');
        await page.waitForSelector('#register_delete_cancel:focus');
        assert.equal(await page.$eval('#register_delete_amount', el => el.textContent), 'INR 130.00');
        if (cancel) {
            const dialog = await page.$eval('#register_delete_cancel', el => ({
                focused: el.matches(':focus'), height: el.getBoundingClientRect().height,
                outline: parseFloat(getComputedStyle(el).outlineWidth),
                fade: el.closest('.modal').classList.contains('fade')
            }));
            console.log('STATE dialog bounds', JSON.stringify(dialog));
            await capture('remove-sheet');
            assert.ok(dialog.focused && !dialog.fade && dialog.height >= 44 && dialog.outline >= 2);
            await press('Escape');
            await page.waitForSelector('#register_delete_sheet:focus');
            assert.equal((await registers.findOne()).cashDenomDetail.length,1);
        } else {
            await press('Tab');
            await page.waitForSelector('#register_delete_confirm:focus');
            await activate('#register_delete_confirm','deleteCashDenomination');
        }
    }
    await page.waitForSelector('#register_render_amount input:focus');
    const cleared = await registers.findOne();
    assert.equal(cleared.cashDenomDetail.length,0);
    assert.deepEqual(cleared.countedAmount,confirmed);
    assert.equal(await page.$eval('#denomTotal', el => el.textContent),'0.00');
    await page.focus(note(100));
    await page.keyboard.type('1');
    await page.focus(note(10));
    await page.keyboard.type('4');
    await activate('#saveDenominationBtn','registerDenomsubmit');
    await page.waitForSelector('#updateDenominationBtn:enabled',{visible:true});
    assert.equal((await registers.findOne()).cashDenomDetail.length,1);
    console.log('STATE updated to 130, cancelled then removed worksheet, kept counted 140 and recreated once');
    await page.focus('#register_cloeButton');
    await page.waitForSelector('#close_cash_review', { visible: true });
    const summary = await page.$$eval('#close_cash_review bdi', values => values.map(el => el.textContent));
    assert.match(summary[0], /140[.]00$/);
    assert.equal(summary[1], summary[0]);
    assert.equal(summary[2], summary[0].replace(/140[.]00$/, '0.00'));
    const measureButton = el => {
        const style = getComputedStyle(el);
        function luminance(color) {
            const [r,g,b] = color.match(/[0-9.]+/g).map(Number).slice(0,3).map(channel => {
                const c = channel / 255;
                return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
            });
            return 0.2126 * r + 0.7152 * g + 0.0722 * b;
        }
        const bg = luminance(style.backgroundColor);
        const fg = luminance(style.color);
        return { focused: document.activeElement === el, height: el.getBoundingClientRect().height,
            outline: parseFloat(style.outlineWidth), contrast: (Math.max(bg,fg)+0.05)/(Math.min(bg,fg)+0.05) };
    };
    const button = await page.$eval('#register_cloeButton', measureButton);
    console.log('STATE close button', JSON.stringify(button));
    assert.ok(button.focused && button.height >= 44 && button.outline >= 2 && button.contrast >= 4.5);
    const bounds = await page.evaluate(() => ({
        width: innerWidth, height: innerHeight,
        header: document.querySelector('.topbar')?.getBoundingClientRect().bottom || 0,
        title: document.querySelector('#register_note_currency').getBoundingClientRect().top,
        close: document.querySelector('#register_cloeButton').getBoundingClientRect().bottom
    }));
    console.log('STATE close framing', JSON.stringify(bounds));
    assert.ok(bounds.close <= bounds.height);
    if (bounds.width >= 1200 && bounds.height >= 680) assert.ok(bounds.title >= bounds.header);
    await capture('counted');
    if (process.argv.includes('--changed-card')) {
        assert.ok(tenders.length);
        assert.ok(await page.$eval('#register-sheet-status', el => el.textContent.trim()));
        await page.setViewport({ width: 1024, height: 768 });
        await page.focus('#register_cloeButton');
        const change = await registers.updateOne(
            { _id: shift._id, 'countedAmount.paymenttype': 'Credit Card' },
            { $set: { 'countedAmount.$.value': 57 } }
        );
        assert.equal(change.modifiedCount, 1);
        const conflict = watch('/registers/registerClose');
        await press('Enter');
        assert.equal((await conflict).status(), 409);
        assert.equal((await registers.findOne()).register_status, 'Opened');
        await page.waitForSelector('.register-load-error button:focus', { visible: true, timeout: 8000 });
        const retry = await page.$eval('.register-load-error button', measureButton);
        console.log('STATE shift refresh button', JSON.stringify(retry));
        assert.ok(retry.focused && retry.height >= 44 && retry.outline >= 2 && retry.contrast >= 4.5);
        await capture('changed-tally');
        await press('Enter');
        await page.waitForSelector('#counted_card_amount', { visible: true });
        assert.equal(closes, 1);
        assert.equal(await page.$eval('#counted_card_amount', el => el.textContent), '57.00');
        assert.equal(await page.$eval('#diffrent_card_amount', el => el.textContent), '2.00');
        await page.waitForSelector('.register-tally-changes:focus', { visible: true, timeout: 5000 });
        for (const width of [1024, 390]) {
            await page.setViewport({ width, height: 768 });
            const delta = await page.$eval('.register-tally-changes', el => {
                el.scrollIntoView({ block: 'center', behavior: 'instant' });
                const box = el.getBoundingClientRect();
                const scroll = document.querySelector('#payment_tally_tbody').closest('.table-responsive');
                return { text: el.textContent, rows: el.childElementCount, width: box.width,
                    overflow: scroll.scrollWidth - scroll.clientWidth,
                    toast: !!document.querySelector('.toast-error, .iziToast-error, .toast-success, .iziToast-success'),
                    visible: box.top > 60 && box.bottom < innerHeight && box.left >= 0 &&
                        box.right <= innerWidth && el.scrollWidth <= el.clientWidth };
            });
            console.log('STATE shift tally comparison', width, JSON.stringify(delta));
            assert.equal(delta.rows, 1);
            assert.match(delta.text, /Card.*Counted.*56[.]00.*57[.]00/);
            await capture('review-' + width);
            assert.ok(delta.visible);
            assert.equal(delta.overflow, 0);
            assert.equal(delta.toast, false);
        }
        await page.setViewport({ width: 1366, height: 768 });
        await page.focus('#register_cloeButton');
        console.log('STATE shift stale card count rejected and refreshed for review');
    }
    // Capture the report at the print boundary. Never invoke a native printer in QA.
    await page.evaluate(() => {
        PosnicPro.registers.printSummaryFrame = html => {
            const doc = new DOMParser().parseFromString(html, 'text/html');
            window.capturedShift = doc.body.textContent;
            window.shiftPrints ||= [];
            window.shiftPrints.push(Array.from(doc.querySelectorAll('#payment_types_print_tbody tr'),
                row => Array.from(row.cells, cell => cell.textContent.trim())));
        };
    });
    const closing = watch('/registers/registerClose');
    await press('Enter');
    assert.equal((await closing).status(), 200);
    assert.equal(closes, process.argv.includes('--changed-card') ? 2 : 1);
    await page.waitForFunction(id => window.capturedShift?.includes(id), {}, sessionId);
    assert.ok(await page.evaluate(() => window.capturedShift.includes('Counter 703')));
    console.log('STATE captured saved report for the same shift before printing');
    assert.equal(await registers.countDocuments(), 1);
    assert.equal((await registers.findOne()).register_status, 'Closed');
    if (tenders.length) {
        const expected = [['cash', '140.00', '140.00', '0.00'], ...tenders.map(([name, amount]) =>
            [name.toLowerCase(), amount.toFixed(2), (amount + 1).toFixed(2), '1.00'])];
        if (process.argv.includes('--changed-card')) {
            const card = expected.find(row => row[0] === 'card');
            card[2] = '57.00';
            card[3] = '2.00';
        }
        const printed = await page.evaluate(() => window.shiftPrints);
        assert.equal(printed.length, 1);
        assert.deepEqual(printed[0].sort(), expected.sort());
        await page.evaluate(id => PosnicPro.registers.printRegisterscreen(id), sessionId);
        await page.waitForFunction(() => window.shiftPrints.length === 2);
        const repeats = await page.evaluate(() => window.shiftPrints);
        assert.deepEqual(repeats[1], repeats[0]);
        assert.equal(closes, process.argv.includes('--changed-card') ? 2 : 1);
        console.log('STATE shift custom expected, counted and difference matched on close and reprint');
    }
    const blocked = watch('/sales/keyboard-preview');
    await page.goto(origin + '/public/keyboard-sale.html');
    assert.equal((await (await blocked).json()).code, 'REGISTER_REQUIRED');
    await page.waitForSelector('.sale-recovery a:focus');
    assert.equal(await sales.countDocuments(), 1);
    assert.equal(await db.collection('stocklogs').countDocuments(), 1);
    console.log('STATE counted 140, closed and confirmed next sale blocked');
};
