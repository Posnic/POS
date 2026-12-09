// Extract locally. Only the operator-reviewed lines leave this device.
import {getDocument,GlobalWorkerOptions} from './assist-pdf.mjs';
GlobalWorkerOptions.workerSrc=new URL('./assist-pdf-worker.mjs',import.meta.url).href;

function readPage(items,purchase){
    const rows=[];
    for(const item of items){
        if(!item.str?.trim())continue;
        const y=item.transform[5],x=item.transform[4];
        rows.push({x,y,text:item.str.trim()});
    }
    rows.sort((a,b)=>b.y-a.y||a.x-b.x);
    const groups=[];
    for(const cell of rows){
        if(!groups.length||Math.abs(groups.at(-1)[0].y-cell.y)>2)groups.push([]);
        groups.at(-1).push(cell);
    }
    const suggested=[],source=[];
    let headers=null;
    for(const group of groups){
        group.sort((a,b)=>a.x-b.x);
        const text=group.map(c=>c.text).join(' ');
        source.push(text);
        if(/^\d+(?:\.\d{1,3})?\s*[x×]\s+\S/i.test(text)){
            suggested.push(purchase?text:text.replace(/\s+@\s*\d+(?:\.\d+)?$/,''));continue;
        }
        const quantity=group.find(c=>/^(qty\.?|quantity)$/i.test(c.text));
        const sku=group.find(c=>/^(sku|item code|barcode)$/i.test(c.text))||group.find(c=>/^(description|item|item name|product)$/i.test(c.text));
        if(quantity&&sku){
            headers={quantity,sku,price:group.find(c=>/^(unit (cost|price)|rate)$/i.test(c.text)),columns:group};
            continue;
        }
        if(!headers)continue;
        const cells=new Map();
        for(const cell of group){
            const column=headers.columns.reduce((a,b)=>Math.abs(a.x-cell.x)<=Math.abs(b.x-cell.x)?a:b);
            cells.set(column,[cells.get(column),cell.text].filter(Boolean).join(' '));
        }
        const qty=cells.get(headers.quantity),name=cells.get(headers.sku),price=cells.get(headers.price);
        if(qty&&/^\d+(?:\.\d{1,3})?$/.test(qty)&&name){
            suggested.push(qty+' x '+name+(purchase&&price?' @ '+price:''));
        }
    }
    return {suggested,source};
}

export async function extractLines(file,purchase){
    if(file.size>8*1024*1024)throw Error('Choose a PDF under 8 MB.');
    const task=getDocument({data:new Uint8Array(await file.arrayBuffer()),isEvalSupported:false,useSystemFonts:true});
    try{
        const doc=await task.promise;
        if(doc.numPages>30)throw Error('Choose a PDF with up to 30 pages.');
        const lines=[],pages=[];
        let characters=0;
        for(let page=1;page<=doc.numPages;page++){
            const pdfPage=await doc.getPage(page);
            const result=readPage((await pdfPage.getTextContent()).items,purchase);
            const text=result.source.join('\n');
            characters+=text.length+(page>1?1:0);
            if(characters>160000)throw Error('Split this document into smaller PDFs.');
            lines.push(...result.suggested);pages.push(text);
        }
        return {lines:lines.join('\n'),source:pages.join('\n'),pages};
    }finally{await task.destroy();}
}
export async function pageCanvas(file,number){
    if(file.size>8*1024*1024)throw Error('Choose a PDF under 8 MB.');
    const task=getDocument({data:new Uint8Array(await file.arrayBuffer()),isEvalSupported:false});
    try{
        const doc=await task.promise;
        if(!Number.isInteger(number)||number<1||number>doc.numPages)throw Error('Choose a page in this PDF.');
        const page=await doc.getPage(number),size=page.getViewport({scale:1});
        const viewport=page.getViewport({scale:Math.min(3,2200/Math.max(size.width,size.height))});
        const canvas=document.createElement('canvas');canvas.width=Math.ceil(viewport.width);canvas.height=Math.ceil(viewport.height);
        await page.render({canvas,viewport}).promise;
        return canvas;
    }finally{await task.destroy();}
}
