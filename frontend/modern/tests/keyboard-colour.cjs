// Samples actual computed foregrounds and the first opaque background behind each.
const assert=require('node:assert/strict');
module.exports=async function check(page,shot){
    const themes=await page.evaluate(()=>Object.keys(PosnicPro.themeManager.presets));
    for(const preset of [...themes,'custom']){
        const sample=await page.evaluate(preset=>{
            PosnicPro.themeManager.applyTheme({preset,overrides:preset==='custom'?
                {primaryColor:'#743956',bodyBg:'#fbf4f1',cardBg:'#fffafd',textPrimary:'#352036'}:{}});
            const canvas=document.createElement('canvas');
            canvas.width=canvas.height=1;
            const ctx=canvas.getContext('2d',{willReadFrequently:true});
            function light(css){
                ctx.fillStyle=css;
                ctx.fillRect(0,0,1,1);
                const [r,g,b]=ctx.getImageData(0,0,1,1).data.slice(0,3);
                const linear=x=>x<=.04045?x/12.92:((x+.055)/1.055)**2.4;
                return .2126*linear(r/255)+.7152*linear(g/255)+.0722*linear(b/255);
            }
            function ratio(a,b){
                const x=light(a),y=light(b);
                return (Math.max(x,y)+.05)/(Math.min(x,y)+.05);
            }
            function surface(node){
                while(node){
                    const color=getComputedStyle(node).backgroundColor;
                    if(color!=='rgba(0, 0, 0, 0)' && color!=='transparent')return color;
                    node=node.parentElement;
                }
                throw Error('Missing background');
            }
            const text={};
            for(const selector of ['header strong','.kb-scan-key','.kb-last small','.kb-cols','.lines b',
                '.lines [data-current] b','[data-current] [role=spinbutton]','.kb-tools kbd',
                '.kb-foot output','.kb-facts bdi','#kb-save','#kb-print']){
                const el=document.querySelector(selector);
                text[selector]=ratio(getComputedStyle(el).color,surface(el));
            }
            const input=document.querySelector('#product-query');
            text.placeholder=ratio(getComputedStyle(input,'::placeholder').color,surface(input));
            const focus=ratio(getComputedStyle(input).borderTopColor,surface(input));
            return {text,focus,total:document.querySelector('.total output').textContent,
                fits:document.querySelector('#kb-print').getBoundingClientRect().bottom<=innerHeight+1};
        },preset);
        console.log(preset,'min',Math.min(...Object.values(sample.text)).toFixed(2),'focus',sample.focus.toFixed(2),
            JSON.stringify(Object.entries(sample.text).filter(([,value])=>value<4.5)));
        if(['comfort','dark','custom','github'].includes(preset))await shot(preset);
        assert.ok(sample.fits,preset+' footer');
        assert.match(sample.total,/170/);
        assert.ok(sample.focus>=3,preset+' scan border');
        for(const [selector,value] of Object.entries(sample.text))assert.ok(value>=4.5,preset+' '+selector+' '+value);
    }
    await page.evaluate(()=>PosnicPro.themeManager.applyTheme({preset:'comfort',overrides:{}}));
};
