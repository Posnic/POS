'use strict';

const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const {nextDelivery,reportRange,reportingInstant}=require('../../src/services/assist-report-calendar');

// Independent oracle: enumerate real instants with ICU instead of using the
// scheduler's timezone library or constructing a local Date in the host zone.
const step=15*60000;
const times=['00:00','00:15','01:30','02:15','02:30','03:30','08:00','23:45'];
const zones=['America/New_York','America/Havana','America/Santiago','America/St_Johns',
  'Europe/London','Europe/Berlin','Australia/Lord_Howe','Pacific/Auckland',
  'Asia/Kathmandu','Asia/Kolkata','Pacific/Chatham','UTC'];

test('scheduled weekly and monthly windows follow the local calendar through 2026',()=>{
  const results=[];
  for(const timezone of zones){
    const fmt=new Intl.DateTimeFormat('sv-SE',{timeZone:timezone,year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
    const days=new Map();
    for(let ms=Date.UTC(2025,10,28);ms<Date.UTC(2027,1,4);ms+=step){
      const local=fmt.format(new Date(ms));
      const date=local.slice(0,10),clock=local.slice(-5);
      if(!days.has(date))days.set(date,{date,start:ms,times:new Map()});
      const row=days.get(date);
      if(!row.times.has(clock))row.times.set(clock,ms);
    }
    const calendar=Array.from(days.values());
    for(const frequency of ['weekly','monthly']){
      for(const clock of times){
        const [hour,minute]=clock.split(':').map(Number);
        const schedule={timezone,frequency,hour,minute,weekday:0};
        let checks=0,shifted=0;
        for(const [index,row] of calendar.entries()){
          if(!row.date.startsWith('2026-'))continue;
          const day=new Date(row.date+'T00:00:00Z');
          if(frequency==='weekly'?day.getUTCDay()!==0:day.getUTCDate()!==1)continue;
          const previous=frequency==='weekly'?calendar[index-7]:calendar.find(r=>r.date===new Date(Date.UTC(2026,day.getUTCMonth()-1,1)).toISOString().slice(0,10));
          const due=r=>r.times.get(clock)??r.start+(hour*60+minute)*60000;
          const expected=due(row);
          if(!row.times.has(clock))shifted++;
          const label=[timezone,frequency,row.date,clock].join(' ');
          const next=nextDelivery(schedule,new Date(due(previous)));
          assert.equal(+next,expected,label);
          const range=reportRange(schedule,next);
          assert.equal(+range.starting_date,previous.start,label);
          assert.equal(+range.ending_date,row.start-1,label);
          const following=frequency==='weekly'?calendar[index+7]:calendar.slice(index+1).find(r=>r.date.endsWith('-01'));
          assert.equal(+nextDelivery(schedule,next),due(following),label);
          const overdue={...schedule,next_run_at:new Date(due(previous))};
          assert.equal(+reportingInstant(overdue,new Date(expected-1)),due(previous),label);
          assert.equal(+reportingInstant(overdue,new Date(expected)),expected,label);
          const beforeFollowing=new Date(due(following)-1);
          assert.equal(+reportingInstant(overdue,beforeFollowing),expected,label);
          const manual=new Date(expected+60000);
          assert.equal(+reportingInstant({...overdue,next_run_at:manual},beforeFollowing),+manual,label);
          assert.equal(+reportingInstant({...overdue,retry_period_at:overdue.next_run_at},beforeFollowing),due(previous),label);
          checks++;
        }
        assert.equal(checks,frequency==='weekly'?52:12);
        results.push({timezone,frequency,clock,checks,shifted});
      }
    }
  }
  if(process.env.ASSIST_CALENDAR_MATRIX)fs.writeFileSync(process.env.ASSIST_CALENDAR_MATRIX,
    JSON.stringify({icu:process.versions.icu,tz:process.versions.tz,results},null,2));
});
