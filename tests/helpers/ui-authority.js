'use strict';
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const source = fs.readFileSync(path.join(__dirname, '../../frontend/static/script/js/core/PosnicPro.js'), 'utf8');
const policy = source.match(/authority: (Object\.freeze\(\{[\s\S]*?\n    \}\))/);
module.exports = vm.runInNewContext(policy[1]);
