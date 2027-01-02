// Offline receipt media catalogue. Dimensions in mm. Only the active form can
// identify the configured stock. A model match alone gives choices, never a job.
(function(root) {
    'use strict';
    const models = [
        // https://starmicronics.com/product/tsp143iii-thermal-receipt-printer
        // https://www.starmicronics.com/support/Mannualfolder/TSP100_sm_en_74.pdf#page=59
        { match:/\bTSP[ -]?(?:100|143)(?:III|II)?(?:U|LAN|BI|W|ECO|USB)?\b/i, widths:{58:50.8,80:72}, forms:{51:58,72:80} },
        // https://download4.epson.biz/sec_pubs/bs/pdf/TM-T20III_trg_en_revF.pdf#page=79
        { match:/\bTM[ -]?T20III\b/i, widths:{58:52.5,80:72} },
        // https://download4.epson.biz/sec_pubs/bs/pdf/TM-T88VI_trg_en_revM.pdf#page=113
        // Use the narrower 48-column area when the column mode is unknown.
        { match:/\bTM[ -]?T88VI\b/i, widths:{58:50.8,80:67.7}, max80:72 },
        // https://www.citizen-systems.com/resource/support/POS/Manuals/User_Manuals/CT-S310II_Manual_EN.pdf#page=43
        { match:/\bCT[ -]?S310II\b/i, widths:{58:48,80:72} },
        // https://www.bixolon.com/pdf/Range%20Brochure_English_Jan26_V2_compressed.pdf#page=15
        { match:/\bSRP[ -]?35[02](?:III|V)\b/i, widths:{58:48,80:72} }
    ];
    const standard = {58:48,80:72,112:104};
    function detect(info, chosenWidth) {
        const model=models.find(m=>m.match.test(info.driver || '')) ||
            models.find(m=>m.match.test([info.name, info.displayName].join(' ')));
        const choices=Object.keys(model ? model.widths : standard).map(Number);
        const unknown={choices,known:!!model};
        const form=String(info.form || '').trim();
        const sheet=/^(?:iso[ _-]?)?(a4|a5|(?:us )?letter)(?:$|\s*\()/i.exec(form);
        const w=Number(info.paperWidthMm), h=Number(info.paperHeightMm);
        const area=Number(info.printableMm);
        if (!chosenWidth && /error|offline|unavailable/i.test(info.status || '')) return unknown;
        // Some Windows receipt drivers report the print head width as the
        // custom form width. Require corroborating active form measurements.
        if (!chosenWidth && /^custom(?: size)?$/i.test(form) && h>=120 &&
            info.orientation==='portrait' && Math.abs(w-area)<0.3) {
            const roll=/^(?:POS-80C|Xprinter XP-80)$/i.test(info.driver) ? 80 :
                /^POS-58-Series Driver$/i.test(info.driver) ? 58 : 0;
            if (roll && Math.abs(w-standard[roll])<0.3) {
                return detect({...info,form:roll+'mm roll',paperWidthMm:roll});
            }
        }
        if (!chosenWidth && sheet && !model) {
            const key=sheet[1].toLowerCase().replace('us ','');
            const dims={a4:[210,297],a5:[148,210],letter:[215.9,279.4]}[key];
            if((w && Math.abs(w-dims[0])>2) || (h && Math.abs(h-dims[1])>2)) return unknown;
            return {key,choices:[],label:key==='letter'?'US Letter':key.toUpperCase()};
        }
        if (!chosenWidth && !model && !sheet && w && h) {
            const stock=[['a4',210,297,'A4'],['a5',148,210,'A5'],['letter',215.9,279.4,'US Letter']]
                .find(([,x,y])=>Math.abs(w-x)<1 && Math.abs(h-y)<1);
            if(stock && !/label|sticker|envelope|roll|receipt/i.test(form)) return {key:stock[0],choices:[],label:stock[3]};
        }
        if (!chosenWidth && (sheet || /label|sticker|envelope|photo|black mark|\bA[0-9]\b/i.test(form))) return unknown;
        const mm=/^(\d{2,3})(?:\.0+)?\s*mm(?:\s*[x×]\s*(?:receipt|roll|200\s*mm)|\s+(?:roll|receipt|thermal))?$/i.exec(form);
        const active=mm && Number(mm[1]);
        const mapped=model?.forms?.[active];
        const physical=choices.find(n=>Math.abs(w-n)<=1.2);
        let width=chosenWidth || mapped || active || physical;
        if(!choices.includes(width)) return unknown;
        if(!chosenWidth) {
            if (physical && physical!==width) return unknown;
            if (w && Math.abs(w-width)>1.2 && !(mapped && Math.abs(w-active)<=1)) return unknown;
            if (!model && !/receipt|roll|thermal/i.test([form,info.driver,info.name].join(' ')) && !(h>=500 && physical)) return unknown;
            if (info.orientation==='landscape' || (h && h<120)) return unknown;
            if (area && (area>width+0.5 || area<width*0.65)) return unknown;
        }
        let printable=model?.widths[width] || standard[width];
        if (!chosenWidth && area>0 && Number.isFinite(area)) {
            const limit=width===80 && model?.max80 || printable;
            printable=Math.min(limit,Math.floor(area*10)/10);
        }
        return {key:width+'mm', width, printable, choices, label:width+' mm roll · '+printable+' mm printable'};
    }
    const api=Object.freeze({detect});
    if (typeof module!=='undefined' && module.exports) module.exports=api;
    if (root) root.PosnicPrinterCatalog=api;
})(typeof window==='undefined'?null:window);
