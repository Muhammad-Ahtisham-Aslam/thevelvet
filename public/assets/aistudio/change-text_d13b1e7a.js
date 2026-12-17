/* ============================================================
   THE VELVET — TEXT CHANGER TOOL (change-text.js)
   ------------------------------------------------------------
   Ek command se SAB HTML files mein text change:
     node change-text.js "purana text" "naya text"

   Ek saath kai texts:
     node change-text.js "purana1" "naya1" "purana2" "naya2"

   • Sab .html files (index, apply, gateway, portal, queens,
     unified, bms) AND master file ke andar ka embedded content
     bhi change hota hai (JSON-escaped form samajhta hai).
   • Change hone se pehle changed files ki copy
     .text-backups/ folder mein rakh deta hai (safety).
   ============================================================ */
const fs = require('fs');
const path = require('path');

const ROOT = __dirname;

/* ---- JSON string escape (python json.dumps style, ensure_ascii) ----
   Master file ke andar modules JSON-encoded hote hain — wahan
   "—" jaisa char \u2014 ban jata hai, is liye ye escape zaroori hai. */
function jsonEscape(s) {
  let out = '';
  for (const ch of s) {
    const code = ch.codePointAt(0);
    if (ch === '\\') out += '\\\\';
    else if (ch === '"') out += '\\"';
    else if (code === 10) out += '\\n';
    else if (code === 13) out += '\\r';
    else if (code === 9) out += '\\t';
    else if (code === 8) out += '\\b';
    else if (code === 12) out += '\\f';
    else if (code < 32 || code > 126) {
      if (code > 0xFFFF) {
        const H = Math.floor((code - 0x10000) / 0x400) + 0xD800;
        const L = ((code - 0x10000) % 0x400) + 0xDC00;
        out += '\\u' + H.toString(16).padStart(4, '0') + '\\u' + L.toString(16).padStart(4, '0');
      } else {
        out += '\\u' + code.toString(16).padStart(4, '0');
      }
    } else out += ch;
  }
  /* bundle mein </ escaped hota hai as <\/ */
  return out.split('</').join('<\\/');
}

function countOccurrences(hay, needle) {
  if (!needle) return 0;
  let n = 0, i = 0;
  while ((i = hay.indexOf(needle, i)) !== -1) { n++; i += needle.length; }
  return n;
}

function collectHtmlFiles(dir) {
  let out = [];
  for (const name of fs.readdirSync(dir)) {
    if (name.startsWith('.') || name === 'node_modules') continue;
    const full = path.join(dir, name);
    const stat = fs.statSync(full);
    if (stat.isDirectory()) out = out.concat(collectHtmlFiles(full));
    else if (name.toLowerCase().endsWith('.html')) out.push(full);
  }
  return out;
}

/* ---- args ---- */
const args = process.argv.slice(2);
if (args.length < 2 || args.length % 2 !== 0) {
  console.log('\nUsage:');
  console.log('  node change-text.js "purana text" "naya text"');
  console.log('  node change-text.js "purana1" "naya1" "purana2" "naya2"\n');
  process.exit(1);
}
const pairs = [];
for (let i = 0; i < args.length; i += 2) pairs.push([args[i], args[i + 1]]);

/* ---- backup folder ---- */
const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
const backupDir = path.join(ROOT, '.text-backups', stamp);
fs.mkdirSync(backupDir, { recursive: true });

/* ---- process ---- */
const files = collectHtmlFiles(ROOT);
let touched = 0;

for (const file of files) {
  let content = fs.readFileSync(file, 'utf8');
  const original = content;
  const report = [];

  for (const [oldText, newText] of pairs) {
    if (!oldText) continue;
    let c = countOccurrences(content, oldText);
    if (c > 0) {
      content = content.split(oldText).join(newText);
      report.push(`"${oldText.slice(0, 40)}" -> ${c}x`);
    }
    /* master bundle (JSON-encoded) form */
    const escOld = jsonEscape(oldText);
    const cEsc = countOccurrences(content, escOld);
    if (cEsc > 0 && escOld !== oldText) {
      content = content.split(escOld).join(jsonEscape(newText));
      report.push(`"${oldText.slice(0, 40)}" (master-bundle) -> ${cEsc}x`);
    }
  }

  if (content !== original) {
    const rel = path.relative(ROOT, file);
    const safeName = rel.replace(/[\\/]/g, '__');
    fs.writeFileSync(path.join(backupDir, safeName), original, 'utf8');
    fs.writeFileSync(file, content, 'utf8');
    touched++;
    console.log(`\n✔ ${rel}`);
    report.forEach(r => console.log('   • ' + r));
  }
}

if (touched === 0) {
  console.log('\n✖ Koi file nahi badli — ye text kahin nahi mila. Spelling check karo (exact match chahiye).');
} else {
  console.log(`\n========== ${touched} file(s) update ho gayi. Backup: .text-backups/${stamp} ==========`)
  console.log('Browser mein Ctrl+Shift+R (hard refresh) kar ke naya text dekho.');
}
