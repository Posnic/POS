'use strict';
const service = require('../../../src/services/ask-posnic.service');
const monthly = require('../../../src/services/ai-assist-monthly-sales');
const { salesGrouping } = require('../../../src/services/ai-assist-report-capabilities');

test.each(['இன்றைக்கு', 'இன்னைக்கு', 'innaikku', 'indraikku'])('spoken current date %s', (word) => {
  expect(service.localPeriod(word, true)).toBe('today');
  expect(service.localPeriod(word + ' சராசரி விலை')).toBe('today');
  expect(service.localPeriod(word + ' கடந்த மாதம்')).toBeUndefined();
});
test.each(['इस साल', 'இந்த ஆண்டு', 'indha aandu', 'இந்த வருடத்தில்'])(
  'the local current year starts at midnight in the shop %s',
  (word) => {
    const current = new Date('2026-12-31T19:30:00Z');
    const result = monthly.range(word + ' sales by month', 'Asia/Kolkata', {}, current);
    expect(result.label).toBe('2027');
    expect(result.start_date.toISOString()).toBe('2026-12-31T18:30:00.000Z');
    expect(result.end_date).toEqual(current);
  }
);
test.each(['पिछले साल', 'கடந்த ஆண்டின்', 'pichhle saal'])(
  'the previous year includes December %s',
  (word) => {
    const prior = monthly.range(
      word + ' monthly sales',
      'Asia/Kolkata',
      {},
      new Date('2026-03-02')
    );
    expect(prior.label).toBe('2025');
    expect(prior.end_date.toISOString()).toBe('2025-12-31T18:29:59.999Z');
  }
);
test('calendar trend recognition keeps additional filters out of the plain series', () => {
  expect(monthly.matches('கடந்த ஆண்டு மாத வாரியாக வருவாய் காட்டுங்கள்')).toBe(true);
  expect(monthly.matches('इस साल मासिक बिक्री दिखाओ')).toBe(true);
  expect(monthly.matches('इस साल मासिक बिक्री दिल्ली दिखाओ')).toBe(false);
  expect(monthly.matches('இந்த ஆண்டு மாதந்தோறும் விற்பனை சென்னை')).toBe(false);
  expect(service.localPeriod('ippothu sales')).toBe('today');
  expect(service.localPeriod('ippothu last year sales')).toBeUndefined();
});
test('conflicting years must be clarified', () => {
  expect(() => monthly.range('கடந்த ஆண்டு monthly sales this year', 'UTC')).toThrow();
});
test('costs before overheads describe gross profit', () => {
  expect(service.intentFrom('Dukan ke kharche se pehle profit kitna hua?')).toBe('gross_profit');
  expect(service.intentFrom('profit margin kharche se pehle')).not.toBe('gross_profit');
});
test('a spoken employee comparison keeps the employee axis', () => {
  expect(salesGrouping('Uh, compare revenue across cashiers today?')).toBe('employee_performance');
  for (const q of [
    'compare sales for employees Ravi and Lisa',
    'compare employee card sales today',
    'compare sales by employee today versus yesterday',
  ]) {
    expect(salesGrouping(q)).toBeUndefined();
    expect(service.intentFrom(q)).not.toBe('comparison');
  }
});
test('unit volume and stock velocity have different meanings', () => {
  expect(service.intentFrom('Which items had the highest units sold this month?')).toBe(
    'top_items'
  );
  expect(service.intentFrom('Show fastest moving products by sales velocity')).toBe(
    'stock_velocity'
  );
});
