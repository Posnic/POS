/* global document, innerWidth, window */
'use strict';

const fs = require('node:fs');
const path = require('node:path');

// Only for the synthetic handset fixture. Do not record form values or headers.
module.exports = async function observeTask(t, page, dir) {
  const task = {
    name: t.name, viewport: page.viewportSize(), actions: [], screens: [],
    api: [], errors: [], navigations: 0,
  };
  const start = performance.now();
  const elapsed = () => Math.round(performance.now() - start);
  const file = t.name.replace(/[^a-z0-9]+/gi, '-').slice(0, 120) + '-' + task.viewport.width;
  const persist = () => fs.writeFileSync(path.join(dir, 'task-' + file + '.json'),
    JSON.stringify(task, null, 2));
  t.after(() => {
    persist();
    const failures = task.screens.filter(screen => screen.violations.length || screen.overflow > 1 ||
      screen.samples.some(sample => sample.state === 'fail'));
    if (failures.length || task.errors.length)
      throw new Error('Handset task audit failed. See task-' + file + '.json');
  });
  page.on('pageerror', err => task.errors.push(err.name));
  page.on('framenavigated', frame => {
    if (frame === page.mainFrame()) task.navigations++;
  });
  const log = (r, status) => {
    const route = new URL(r.url()).pathname;
    if (route.startsWith('/api/ask-posnic/'))
      task.api.push({ ms: elapsed(), route, status });
  };
  page.on('response', r => log(r.request(), r.status()));
  page.on('requestfailed', r => log(r, 'interrupted'));
  await page.exposeFunction('observeAssistInput', kind =>
    task.actions.push({ ms: elapsed(), kind }));
  const observe = () => {
    if (window.assistObserved) return;
    window.assistObserved = true;
    for (const kind of ['click', 'change']) {
      document.addEventListener(kind, e => {
        if (kind === 'change' && !e.target.matches('textarea,input[type=text],input[type=number]')) return;
        window.observeAssistInput(kind);
      }, true);
    }
  };
  await page.addInitScript(observe);
  await page.evaluate(observe);
  const capture = page.screenshot.bind(page);
  page.screenshot = async options => {
    const image = await capture(options);
    const ms = elapsed();
    if (!(await page.evaluate(() => !!window.axe)))
      await page.addScriptTag({ path: process.env.AXE_CORE_PATH });
    const audit = await page.evaluate(async () => {
      const result = await window.axe.run(document, {
        runOnly: { type: 'tag', values: ['wcag2a','wcag2aa','wcag21a','wcag21aa','wcag22aa'] },
      });
      return {
        overflow: document.documentElement.scrollWidth - innerWidth,
        axe: result.testEngine.version,
        passed: result.passes.map(r => r.id),
        incomplete: result.incomplete.map(r => r.id),
        review: result.incomplete.map(r => ({
          id: r.id, targets: r.nodes.map(n => n.target), reasons: r.nodes.map(n => n.failureSummary),
        })),
        violations: result.violations.map(r => ({
          id: r.id, impact: r.impact,
          nodes: r.nodes.map(n => ({ target: n.target, reason: n.failureSummary })),
        })),
      };
    });
    const targets = audit.review.find(rule => rule.id === 'color-contrast')?.targets ?? [];
    audit.samples = await require('./handset-contrast.cjs').measure(page, capture, targets);
    task.screens.push({ file: path.basename(options.path), ms, scanMs: elapsed() - ms, ...audit });
    persist();
    return image;
  };
};
