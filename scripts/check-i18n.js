// Validate locale files: key parity, placeholder parity with zh-CN, and basic JSON validity.
// Usage: node scripts/check-i18n.js
const fs = require('fs');
const path = require('path');

const dir = path.join(__dirname, '..', 'public', 'i18n');
const base = JSON.parse(fs.readFileSync(path.join(dir, 'zh-CN.json'), 'utf8'));
const baseKeys = Object.keys(base);
const ph = (s) => [...String(s).matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort().join(',');

let bad = 0;
for (const f of fs.readdirSync(dir).filter((x) => x.endsWith('.json'))) {
  const code = f.replace(/\.json$/, '');
  if (code === 'zh-CN') continue;
  let d;
  try { d = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')); }
  catch (e) { console.log('[' + code + '] INVALID JSON: ' + e.message); bad++; continue; }
  const missing = baseKeys.filter((k) => !(k in d));
  const extra = Object.keys(d).filter((k) => !(k in base));
  const phDiff = baseKeys.filter((k) => k in d && ph(d[k]) !== ph(base[k])).map((k) => k + ' (' + ph(base[k]) + ' != ' + ph(d[k]) + ')');
  const noLoginId = 'hint.out' in d && !/id=\\?"hintLogin\\?"/.test(d['hint.out']) ? ['hint.out missing id="hintLogin"'] : [];
  const issues = [];
  if (missing.length) issues.push('missing ' + missing.length + ': ' + missing.join(', '));
  if (extra.length) issues.push('extra ' + extra.length + ': ' + extra.join(', '));
  if (phDiff.length) issues.push('placeholder mismatch: ' + phDiff.join('; '));
  if (noLoginId.length) issues.push(noLoginId.join('; '));
  if (issues.length) { bad++; console.log('[' + code + '] ' + issues.join(' | ')); }
  else console.log('[' + code + '] OK (' + Object.keys(d).length + ' keys)');
}
process.exit(bad ? 1 : 0);
