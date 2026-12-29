'use strict';
// Synthetic packages for isolated test hosts only. Never use a shop key or
// write to an app's installed package directory.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { AssetUpdater } = require('../../../src/asset-updater');

module.exports = function basketPackages() {
    const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
    const root = fs.mkdtempSync(path.join(fs.realpathSync(require('node:os').tmpdir()), 'basket-fixture-'));
    const files = new Map(), directories = [root];
    function write(directory, name, content) {
        const target = path.join(directory, name);
        fs.writeFileSync(target, content, { flag: 'wx' });
        files.set(target, AssetUpdater.hash(Buffer.from(content)));
    }
    function dispose() {
        for (const dir of directories) {
            if (fs.realpathSync(dir) !== dir || fs.lstatSync(dir).isSymbolicLink()) throw Error('Fixture path changed');
        }
        for (const [target, hash] of files) {
            const stat = fs.lstatSync(target);
            if (!stat.isFile() || stat.nlink !== 1 || AssetUpdater.hash(fs.readFileSync(target)) !== hash)
                throw Error('Fixture file changed');
        }
        for (const target of files.keys()) fs.unlinkSync(target);
        for (const dir of directories.slice().reverse()) fs.rmdirSync(dir);
    }
    function create(id, fields) {
        const version = '1.0.0';
        const metadata = {
            id, version, manifestVersion: 1, apiVersion: 1, entrypoint: 'worker.js',
            requiredCapabilities: ['sales.basket-details.v1'], commands: {}, initialState: 'state.json',
            ui: { html: 'view.html', css: 'view.css', script: 'view.js' },
            contributes: { basketDetails: { version: 1, fields } }
        };
        if(process.argv.includes('--sale-guides')){
            metadata.displayName=id==='example.pick'?'Order packing':'Gift service';
            metadata.requiredCapabilities.push('sales.guide.v1');
            metadata.contributes.saleGuide={version:1,translations:{
                en:id==='example.pick'?
                    {title:'Pack the order',steps:['Check the item count against the basket.', 'Place cold drinks in a separate bag.']}:
                    {title:'Gift collection',steps:['Confirm the collection name.', 'Attach the gift tag before sealing the bag.']},
                ar:{title:'تجهيز الطلب',steps:['تحقق من عدد المنتجات.']}
            }};
        }
        const contents = {
            'extension.json': JSON.stringify(metadata), 'state.json': '{}',
            'worker.js': 'throw Error("Unexpected command");',
            'view.html': '<p>Test fixture</p>', 'view.css': ' ', 'view.js': ' '
        };
        const manifest = {
            kind: 'extension:' + id, version,
            files: Object.entries(contents).map(([name, bytes]) => ({ path: name, sha256: AssetUpdater.hash(Buffer.from(bytes)) }))
        };
        manifest.signature = crypto.sign(null, Buffer.from(AssetUpdater.signedPayload(manifest)), privateKey).toString('base64');
        let dir = root;
        for (const part of [id, 'versions', version]) {
            dir = path.join(dir, part);
            fs.mkdirSync(dir);
            directories.push(dir);
        }
        write(path.join(root, id), 'current', version);
        for (const [name, content] of Object.entries(contents)) write(dir, name, content);
        const bytes = JSON.stringify(manifest);
        write(dir, 'manifest.json', bytes);
        return { extensionId: id, packageDigest: crypto.createHash('sha256').update(bytes).digest('hex') };
    }
    try {
        const rows = [create('example.pick', ['barcode', 'unit-price']), create('example.total', ['unit-price', 'line-total'])];
        const bytes = [...files.keys()].reduce((sum, target) => sum + fs.statSync(target).size, 0);
        return { root, publicKey: publicKey.export({ type: 'spki', format: 'pem' }), rows, bytes, dispose };
    } catch (error) {
        dispose();
        throw error;
    }
};
