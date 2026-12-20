'use strict';
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const file = path.join(__dirname, '..', 'client', 'Horizon-Rush-night-music.html');
const html = fs.readFileSync(file, 'utf8');
const scripts = [...html.matchAll(/<script\\b([^>]*)>([\\s\\S]*?)<\\/script>/gi)]
  .filter(match => !/\\bsrc\\s*=/.test(match[1]))
  .map(match => match[2])
  .filter(code => code.trim());

if (!scripts.length) throw new Error('No inline game scripts found.');
for (let i = 0; i < scripts.length; i++) {
  new vm.Script(scripts[i], { filename: path.basename(file) + '#inline-' + (i + 1) });
}
process.stdout.write('Game HTML inline JavaScript syntax OK (' + scripts.length + ' script block(s)).\\n');
