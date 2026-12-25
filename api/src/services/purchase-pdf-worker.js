'use strict';
// Rebuild the visible pages in a short-lived process. No application credentials.
const { PDFParse } = require('pdf-parse');
const PDFDocument = require('pdfkit');

async function render() {
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  const parser = new PDFParse({
    data: Buffer.concat(chunks),
    isEvalSupported: false,
    stopAtErrors: true,
    maxImageSize: 16000000,
    disableFontFace: true,
  });
  try {
    const { total } = await parser.getInfo();
    if (!total || total > 20) throw new Error('Page limit');
    const info = await parser.getInfo({ parsePageInfo: true });
    const doc = new PDFDocument({ autoFirstPage: false });
    doc.pipe(process.stdout);
    for (let i = 0; i < total; i++) {
      const { width, height } = info.pages[i];
      if (!(width >= 10 && height >= 10 && width <= 3000 && height <= 3000))
        throw new Error('Page dimensions');
      const scale = Math.min(2, 2000 / Math.max(width, height));
      const result = await parser.getScreenshot({ partial: [i + 1], scale, imageDataUrl: false });
      doc.addPage({ size: [width, height] });
      doc.image(Buffer.from(result.pages[0].data), 0, 0, { width, height });
    }
    doc.end();
  } finally {
    await parser.destroy();
  }
}
render().catch(() => {
  process.exitCode = 1;
});
