const fs = require('fs'), path = require('path');
const src = path.join(__dirname, '..', '..', 'data', 'floors.js');
const dst = path.join(__dirname, '..', '..', 'dist', 'data', 'floors.js');
fs.copyFileSync(src, dst);
console.log('copied', src, '->', dst, fs.statSync(dst).size, 'bytes');
