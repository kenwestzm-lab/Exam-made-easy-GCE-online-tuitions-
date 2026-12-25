// Run from your project folder: node exam/install.js
const fs = require('fs');
const file = ['server.js', 'index.js', 'app.js', 'src/server.js', 'backend/server.js'].find(f => fs.existsSync(f) && /=\s*express\(\)/.test(fs.readFileSync(f, 'utf8')));
if (!file) { console.log('Could not find your server file. Send me the output of: ls'); process.exit(1); }
const code = fs.readFileSync(file, 'utf8');
if (code.includes('mountExam')) { console.log('Already installed in ' + file); process.exit(0); }
const m = code.match(/^[ \t]*(?:const|let|var)\s+(\w+)\s*=\s*express\(\)\s*;?[ \t]*$/m);
if (!m) { console.log('Could not find "const app = express();" on its own line in ' + file); process.exit(1); }
if (/^\s*import\s.+from\s/m.test(code)) { console.log('Your server uses "import". Send me the top 30 lines of ' + file); process.exit(1); }
let rel = require('path').relative(require('path').dirname(file), 'exam').replace(/\\/g, '/');
if (!rel.startsWith('.')) rel = './' + rel;
fs.writeFileSync(file + '.before-exam', code);
fs.writeFileSync(file, code.replace(m[0], () => m[0] + "\nrequire('" + rel + "')(" + m[1] + "); // mountExam: AI test maker"));
console.log('Installed in ' + file + ' (backup: ' + file + '.before-exam)');
