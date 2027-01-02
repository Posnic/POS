const assert = require('node:assert/strict');
const { chromium } = require('playwright');

async function main() {
  const url = new URL(process.env.ASSIST_BETA_URL);
  assert.equal(url.hostname, '127.0.0.1');
  const browser = await chromium.launch({ channel: process.env.BROWSER_CHANNEL || 'msedge' });
  try {
    const page = await browser.newPage({ viewport: { width: 360, height: 800 } });
    await page.goto(url.href);
    await page.getByRole('button', { name: 'Open AI Assist' }).click();
    const composer = page.getByRole('textbox', { name: 'Message AI Assist' });
    await composer.fill('Sell one COKE-300 for cash');
    await composer.press('Enter');
    const card = page.locator('.assist-sale-review').last();
    await card.getByRole('button', { name: 'Edit', exact: true }).click();
    const input = card.getByRole('spinbutton');
    const plus = card.getByRole('button', { name: /Increase quantity/ });
    const minus = card.getByRole('button', { name: /Decrease quantity/ });
    assert.equal(await input.inputValue(), '1');
    assert.equal(await minus.isDisabled(), true);
    await plus.click();
    assert.equal(await input.inputValue(), '2');
    await input.press('ArrowDown');
    assert.equal(await input.inputValue(), '1');
    await input.fill('0.125');
    await plus.click();
    assert.equal(await input.inputValue(), '1.125');
    await minus.click();
    assert.equal(await input.inputValue(), '0.125');
    await input.fill('100000');
    assert.equal(await plus.isDisabled(), true);
    await input.fill('1.0001');
    await card.getByRole('button', { name: 'Review changes' }).click();
    assert.equal(await input.evaluate(el => el.validity.stepMismatch), true);
    await input.fill('1.125');
    assert.ok(await card.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
    await card.getByRole('button', { name: 'Review changes' }).click();
    await page.locator('.assist-cart-editor').waitFor({ state: 'detached' });
    assert.equal(await card.locator('tbody tr td').nth(1).innerText(), '1.125');
    await page.locator('.assist-cash-choices').last().getByRole('button', { name: 'Cancel' }).click();
    console.log('Verified whole-unit steps, fractional quantities and receipt review at 360px.');
  } finally {
    await browser.close();
  }
}

main().catch(error => { console.error(error.message); process.exitCode = 1; });
