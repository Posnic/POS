'use strict';
// A standalone browser callback for both Playwright and Puppeteer.
module.exports=function iconContrast(root=document.body){
  // Check every rendered icon font, including glyphs axe cannot classify.
  // Composite each ancestor as an isolated layer so opacity on a parent
  // dims both its text and its background together.
  const rgba=css=>{
    if(!/^rgba?\(/.test(css))throw new Error('Unsupported color '+css);
    const [r,g,b,a=1]=css.match(/[\d.]+/g).map(Number);
    return [r*a,g*a,b*a,a];
  };
  const over=(a,b)=>a.map((c,i)=>c+b[i]*(1-a[3]));
  const luminance=color=>color.slice(0,3).reduce((sum,c,i)=>{
    const s=c/255;
    return sum+[0.2126,0.7152,0.0722][i]*(s<=0.04045?s/12.92:((s+0.055)/1.055)**2.4);
  },0);
  const icons=[];
  for(const el of root.querySelectorAll('*')){
    if(el.childElementCount || !/[\uE000-\uF8FF]/u.test(el.textContent) || !el.getClientRects().length)continue;
    const style=getComputedStyle(el);
    if(style.visibility!=='visible')continue;
    let front=rgba(style.color),back=[0,0,0,0];
    const layers=[];
    for(let node=el;node;node=node.parentElement){
      const s=getComputedStyle(node);
      if(s.backgroundImage!=='none'||s.filter!=='none'||s.mixBlendMode!=='normal')throw new Error('Complex icon backdrop');
      const fill=rgba(s.backgroundColor),opacity=Number(s.opacity);
      if(fill[3] || opacity!==1)layers.push([s.backgroundColor,opacity]);
      const composite=pixel=>over(pixel,fill).map(c=>c*opacity);
      front=composite(front);
      back=composite(back);
      if(!opacity)break;
    }
    if(front[3]===0)continue;
    if(back[3]<1)throw new Error('Unresolved icon background');
    const [lo,hi]=[luminance(front),luminance(back)].sort((a,b)=>a-b);
    const owner=el.closest('[role="button"],[role="tab"]');
    icons.push({glyph:el.textContent.codePointAt(0).toString(16),label:owner?.getAttribute('aria-label')||owner?.innerText.slice(0,50),
      disabled:!!el.closest('[disabled],[aria-disabled="true"]'),ink:style.color,layers,
      ratio:(hi+0.05)/(lo+0.05)});
  }
  return icons;
};
