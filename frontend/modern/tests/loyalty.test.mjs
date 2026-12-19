import test from 'node:test';
import assert from 'node:assert/strict';
import {pointInput,outcome} from '../loyalty.mjs';

test('points accept whole positive localized counts only',()=>{
    for (const locale of ['ar-EG','fa-IR','de-DE','ja-JP','bn-BD']) {
        const parse=pointInput(locale);
        assert.equal(parse(new Intl.NumberFormat(locale).format(125)),125);
        for(const bad of ['1e2','-2','0','1,500','2.5','9007199254740992',''])
            assert.equal(parse(bad),null);
    }
});

test('a pending adjustment takes precedence over stale receipt numbers',()=>{
    const data={loyalty_result:{redeemed:5,earned:3,balance:18}};
    assert.match(outcome(data,'en'),/5 points used.*3 earned.*18 points left/);
    assert.doesNotMatch(outcome({...data,loyalty_pending:true},'en'),/18/);
    assert.equal(outcome({},'en'),'');
});
