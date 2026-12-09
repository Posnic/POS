'use strict';
const root='node_modules/';
module.exports=[
    ['static/script/js/core/assist-local-ocr.mjs','assist-local-ocr.mjs'],
    [root+'tesseract.js/dist/tesseract.esm.min.js','assist-tesseract.mjs'],
    [root+'tesseract.js/dist/worker.min.js','assist-ocr-worker.js'],
    [root+'tesseract.js-core/tesseract-core-lstm.wasm.js','assist-ocr-core.js'],
    ...['eng','tam','hin','tel','mal','kan','ara','fra','spa'].map(code=>[
        root+'@tesseract.js-data/'+code+'/4.0.0_best_int/'+code+'.traineddata.gz',code+'.traineddata.gz'
    ])
];
