/* global document, getComputedStyle */
'use strict';
// A standalone browser callback for both Playwright and Puppeteer.
module.exports=function iconContrast(root=document.body,selectors,part='text'){
  // Also support explicit elements for unresolved color-contrast checks.
  // Puppeteer serializes an omitted root argument as null.
  root ||= document.body;
  // Check every rendered icon font, including glyphs axe cannot classify.
  // Composite each ancestor as an isolated layer so opacity on a parent
  // dims both its text and its background together.
  const rgba=css=>{
    if(css.startsWith('color(srgb ')){
      const [r,g,b,a=1]=css.slice(11,-1).split(/\s+|\//).filter(Boolean).map(Number);
      if(![r,g,b,a].every(v=>v>=0&&v<=1))throw new Error('Unsupported color '+css);
      return [r*255*a,g*255*a,b*255*a,a];
    }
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
  const candidates=selectors?selectors.map(s=>root.querySelector(s)):root.querySelectorAll('*');
  for(const el of candidates){
    if(!selectors&&(el.childElementCount || !/[\uE000-\uF8FF]/u.test(el.textContent)))continue;
    if(!el.getClientRects().length)continue;
    const style=getComputedStyle(el);
    if(style.visibility!=='visible')continue;
    const placeholder=part==='placeholder'?getComputedStyle(el,'::placeholder'):null;
    const ink=placeholder?.color ?? ({border:style.borderTopColor,outline:style.outlineColor,
      fill:style.backgroundColor}[part] || style.color);
    if(part==='border' && !parseFloat(style.borderTopWidth))throw new Error('Missing border');
    if(part==='outline' && !parseFloat(style.outlineWidth))throw new Error('Missing outline');
    let front=rgba(ink).map(c=>c*Number(placeholder?.opacity??1)),back=[0,0,0,0];
    const layers=[];
    for(let node=el;node;node=node.parentElement){
      const s=getComputedStyle(node);
      if(s.backgroundImage!=='none'||s.filter!=='none'||s.mixBlendMode!=='normal')throw new Error('Complex icon backdrop');
      // Outlines and filled buttons contrast against the surrounding surface.
      const fill=node===el && ['fill','outline'].includes(part)?[0,0,0,0]:rgba(s.backgroundColor);
      const opacity=Number(s.opacity);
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
    const identity=selectors?{selector:selectors[candidates.indexOf(el)]}:
      {glyph:el.textContent.codePointAt(0).toString(16),label:owner?.getAttribute('aria-label')||owner?.innerText.slice(0,50)};
    icons.push({...identity,
      disabled:!!el.closest('[disabled],[aria-disabled="true"]'),ink,layers,
      ratio:(hi+0.05)/(lo+0.05)});
  }
  return icons;
};
