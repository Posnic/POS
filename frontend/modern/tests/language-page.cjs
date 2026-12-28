'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const chrome = require('node:module').createRequire(path.resolve('api/package.json'))('puppeteer');

module.exports = async function run(exercise) {
    const packs = fs.readdirSync('languages').filter(file => /^[a-z]{2}(-[A-Z]{2})?\.json$/.test(file))
        .map(file => file.slice(0, -5));
    assert.ok(packs.includes('ar') && packs.includes('ta') && packs.includes('de'));
    const browser = await chrome.launch({ headless:true, args:['--disable-background-networking','--disable-sync'] });
    try {
        const page = await browser.newPage();
        const errors = [];
        page.on('pageerror', error => errors.push(error.message));
        await page.setRequestInterception(true);
        page.on('request', req => {
            const url = new URL(req.url());
            if (url.hostname !== 'till.invalid') return req.abort();
            const name = url.pathname.slice(1);
            if (!name) return req.respond({contentType:'text/html',body:
                '<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="theme.css"><link rel="stylesheet" href="sale.css"><main class="modern-sale"></main>'});
            if (name === 'languages/index.json') return req.respond({contentType:'application/json',
                body: JSON.stringify(packs.map(code => ({code})))});
            if (packs.some(code => name === 'languages/' + code + '.json'))
                return req.respond({contentType:'application/json',body:fs.readFileSync(name)});
            if (name === 'theme.css') return req.respond({contentType:'text/css',
                body:fs.readFileSync('frontend/static/style/css/theme-variables.css')});
            if (/^[\w.-]+\.(css|mjs)$/.test(name) && fs.existsSync('frontend/modern/' + name))
                return req.respond({contentType:name.endsWith('.css')?'text/css':'text/javascript',
                    body:fs.readFileSync('frontend/modern/' + name)});
            return req.abort();
        });
        await page.goto('https://till.invalid/');
        await exercise(page,packs,errors);
    } finally { await browser.close(); }
};
