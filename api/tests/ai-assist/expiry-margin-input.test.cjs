'use strict';

const test=require('node:test');
const assert=require('node:assert/strict');
const {request}=require('../../src/services/ai-assist-expiry-pricing');
const query={status:'upcoming',period:'window',days:14};
const prior={intent:'expiry_pricing',margin_bps:2500,scope:{branch_id:'current'},expiry_query:query};

for(const value of ['-5','- 5','−5','100.01','125.25','25,50','25.125','0','5–10','5 to 10','1 000','1e2','.25']){
  test('Ask before interpreting '+value+'% as a margin',()=>{
    for(const prefix of ['Suggest offers for expiring stock with ','how about ']){
      const reply=request(prefix+value+'% margin',prior,null,'current');
      assert.ok(reply?.problem);
      assert.equal(reply.query,undefined);
    }
  });
}
for(const [value,bps] of [['0.01',1],['2.5',250],['25',2500],['99.99',9999]]){
  test('Preserve '+value+'% and the earlier window for the same outlet',()=>{
    const follow='how about '+value+' percent gross margin?';
    assert.deepEqual(request(follow,prior,null,'current'),{query,bps});
    assert.equal(request(follow,prior,null,'other'),undefined);
    assert.equal(request('Recommend discounts on items expiring in 14 days with '+value+'% margin').bps,bps);
  });
}
