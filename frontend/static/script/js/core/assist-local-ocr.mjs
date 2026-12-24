import Tesseract from './assist-tesseract.mjs';

const asset=name=>new URL(name,import.meta.url).href;
let scanning=false;
export async function recognizeFile(file,page,language,progress){
    if(scanning)throw Error('Finish the current scan before starting another.');
    scanning=true;
    let worker;
    try{
        let canvas;
        if(/\.pdf$/i.test(file.name)){
            const {pageCanvas}=await import('./assist-pdf-lines.mjs');
            canvas=await pageCanvas(file,page);
        }else{
            const bitmap=await createImageBitmap(file);
            try{
                const scale=Math.min(1,2200/Math.max(bitmap.width,bitmap.height));
                canvas=document.createElement('canvas');canvas.width=Math.max(1,Math.round(bitmap.width*scale));canvas.height=Math.max(1,Math.round(bitmap.height*scale));
                const ctx=canvas.getContext('2d');ctx.fillStyle='#fff';ctx.fillRect(0,0,canvas.width,canvas.height);ctx.drawImage(bitmap,0,0,canvas.width,canvas.height);
            }finally{bitmap.close();}
        }
        worker=await Tesseract.createWorker(language==='eng'?'eng':[language,'eng'],1,{
            workerPath:asset('./assist-ocr-worker.js'),corePath:asset('./assist-ocr-core.js'),langPath:asset('./'),
            workerBlobURL:false,logger:event=>{if(event.status==='recognizing text')progress(Math.round(event.progress*100));}
        });
        const {data}=await worker.recognize(canvas);
        return data.text.trim();
    }finally{
        try{if(worker)await worker.terminate();}finally{scanning=false;}
    }
}
