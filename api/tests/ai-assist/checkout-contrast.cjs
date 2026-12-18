/* global document, requestAnimationFrame, getComputedStyle */
// Exercise the rendered checkout with the dashboard's styles and local fonts.
const fs=require('node:fs');
const path=require('node:path');
const assert=require('node:assert/strict');

module.exports=async function checkoutContrast(page,panel,width,stage,reviewDir){
  const dir=reviewDir || process.env.ASSIST_CHECKOUT_THEMES;
  const themes=['light','dark','comfort','brown','terminal','dosblue','macos','cleanlight','softdark','warmnight','github'];
  const samples=[];
  for(const theme of themes){
    const sample=await page.evaluate(async theme=>{
      document.documentElement.dataset.theme=theme;
      await document.fonts.ready;
      await new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done)));
      const root=document.querySelector('#ai-assist-chat'),feed=root.querySelector('.assist-feed');
      const canvas=document.createElement('canvas');
      canvas.width=canvas.height=1;
      const ctx=canvas.getContext('2d',{willReadFrequently:true});
      const rgb=()=>Array.from(ctx.getImageData(0,0,1,1).data).slice(0,3);
      const paint=color=>{ctx.fillStyle=color;ctx.fillRect(0,0,1,1);};
      const lum=channels=>channels.map(x=>x/255).reduce((sum,v,i)=>
        sum+[.2126,.7152,.0722][i]*(v<=.04045?v/12.92:((v+.055)/1.055)**2.4),0);
      const ratio=(a,b)=>(Math.max(lum(a),lum(b))+.05)/(Math.min(lum(a),lum(b))+.05);
      const controls=[];
      for(const el of root.querySelectorAll('.assist-feed button[data-pending-change]:enabled,.assist-draft-changes [aria-hidden],.assist-cash-tender :is(label,input,output,button),.assist-cash-decision button:enabled,.assist-sale-saved,.assist-cancel-status,.assist-completed :is(button,a)')){
        if(!el.offsetHeight)continue;
        const layers=[];
        for(let e=el;e;e=e.parentElement){
          const style=getComputedStyle(e);
          if(style.backgroundImage!=='none'||style.opacity!=='1')throw Error('Unsupported layer '+e.className);
          layers.unshift(style.backgroundColor);
        }
        paint('white');
        layers.forEach(paint);
        const bg=rgb(),style=getComputedStyle(el);
        paint(style.color);
        const fg=rgb(),rect=el.getBoundingClientRect();
        const metric={name:el.getAttribute('aria-label')||el.innerText||el.tagName,fg,bg,ratio:ratio(fg,bg),height:rect.height};
        if(el.matches(':focus-visible') && style.outlineStyle!=='none'){
          paint('white');
          layers.slice(0,-1).forEach(paint);
          const surface=rgb();
          paint(style.outlineColor);
          metric.outline=ratio(rgb(),surface);
        }
        if(el.matches('input[placeholder]') && !el.value){
          const placeholder=getComputedStyle(el,'::placeholder');
          ctx.clearRect(0,0,1,1);
          paint('white');layers.forEach(paint);
          ctx.globalAlpha=Number(placeholder.opacity);
          paint(placeholder.color);
          ctx.globalAlpha=1;
          controls.push({name:'Placeholder',bg,fg:rgb(),ratio:ratio(rgb(),bg)});
        }
        controls.push(metric);
      }
      return {theme,controls,overflow:feed.scrollWidth>feed.clientWidth+1};
    },theme);
    samples.push(sample);
    await panel.screenshot({path:path.join(dir,width+'-'+stage+'-'+theme+'.png')});
  }
  await page.evaluate(()=>delete document.documentElement.dataset.theme);
  fs.writeFileSync(path.join(dir,width+'-'+stage+'-themes.json'),JSON.stringify(samples));
  const failed=samples.flatMap(({theme,controls,overflow})=>{
    assert.ok(controls.length && !overflow,theme+' '+stage);
    return controls.filter(c=>c.ratio<4.5 || c.outline<3).map(c=>({theme,...c}));
  });
  assert.deepEqual(failed,[],JSON.stringify(failed.slice(0,3)));
};
