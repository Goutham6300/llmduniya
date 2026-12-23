// Run once from your project root:  node add-theme.js
// Injects theme.css + theme.js into every HTML page (public/ and project root), safe to re-run.
const fs = require('fs'), path = require('path');
const TAGS = '    <link rel="stylesheet" href="/theme.css">\n    <script src="/theme.js"></script>\n';
for (const dir of ['public', '.']) {
  if (!fs.existsSync(dir)) continue;
  for (const f of fs.readdirSync(dir).filter(n => n.endsWith('.html'))) {
    const p = path.join(dir, f);
    let h = fs.readFileSync(p, 'utf8');
    if (h.includes('/theme.js') || !h.includes('</head>')) continue;
    h = h.replace('</head>', TAGS + '</head>');
    if (f === 'usage.html') {
      h = h.replace("grid: { color: '#27272a' }", "grid: { color: getComputedStyle(document.documentElement).getPropertyValue('--border').trim() || '#27272a' }");
      h = h.replace('loadUsageData(7);',
        "window.addEventListener('themechange', () => { if (chartInstance) { chartInstance.options.scales.y.grid.color = getComputedStyle(document.documentElement).getPropertyValue('--border').trim(); chartInstance.update(); } });\n        loadUsageData(7);");
    }
    fs.writeFileSync(p, h);
    console.log('patched', p);
  }
}
console.log('Done. Make sure theme.css and theme.js are in public/.');