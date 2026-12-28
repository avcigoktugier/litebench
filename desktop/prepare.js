/* prepare.js - builds LiteBench.html from the sources and copies it into app/, which is what the desktop program shows. */
const { execFileSync } = require('node:child_process'), fs = require('node:fs'), path = require('node:path');
const root = path.join(__dirname, '..');
for (const python of ['python', 'python3', 'py']) {
  try { execFileSync(python, [path.join(root, 'tools', 'bundle.py')], { stdio: 'ignore' }); break; } catch { /* try the next name; without Python the existing file is used */ }
}
fs.mkdirSync(path.join(__dirname, 'app'), { recursive: true });
fs.copyFileSync(path.join(root, 'LiteBench.html'), path.join(__dirname, 'app', 'index.html'));
