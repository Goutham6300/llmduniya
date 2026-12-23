// Run AFTER add-theme.js:  node add-theme-extras.js   (safe to re-run)
// 1) Usage chart (tick/tooltip/grid colours) follows the theme.
// 2) Google Sign-In button switches between dark and light styles.
const fs = require('fs'), path = require('path');
const V = n => `getComputedStyle(document.documentElement).getPropertyValue('${n}').trim()`;
const find = f => ['public', '.'].map(d => path.join(d, f)).find(p => fs.existsSync(p));
function edit(file, fn) {
  const p = find(file); if (!p) return console.log('skip (not found):', file);
  const before = fs.readFileSync(p, 'utf8'), after = fn(before);
  if (after !== before) { fs.writeFileSync(p, after); console.log('patched', p); } else console.log('already ok', p);
}
const THEME_EXPR = "(document.documentElement.getAttribute('data-theme')==='light'?'outline':'filled_black')";

edit('usage.html', h => {
  h = h.replace("backgroundColor: '#111111',", `backgroundColor: ${V('--bg-surface')}, titleColor: ${V('--text-primary')}, bodyColor: ${V('--text-secondary')},`);
  h = h.split("color: '#a1a1aa',").join(`color: ${V('--text-secondary')},`);
  h = h.replace("grid: { color: '#27272a' }", `grid: { color: ${V('--border')} }`);
  if (!h.includes('/*tt-chart*/')) h = h.replace('</body>', `<script>/*tt-chart*/
window.addEventListener('themechange',()=>{if(typeof chartInstance==='undefined'||!chartInstance)return;const v=n=>${V('n').replace(/'n'/, 'n')};const o=chartInstance.options;o.scales.x.ticks.color=o.scales.y.ticks.color=v('--text-secondary');o.scales.y.grid.color=v('--border');Object.assign(o.plugins.tooltip,{backgroundColor:v('--bg-surface'),titleColor:v('--text-primary'),bodyColor:v('--text-secondary')});chartInstance.update();});
</script></body>`);
  return h;
});

edit('login.html', h => {
  h = h.replace('theme: "filled_black"', 'theme: ' + THEME_EXPR);
  if (!h.includes('/*tt-gsi*/')) h = h.replace('</body>', `<script>/*tt-gsi*/
window.addEventListener('themechange',e=>{try{google.accounts.id.renderButton(document.getElementById('googleBtnSlot'),{theme:e.detail==='light'?'outline':'filled_black',size:'large',width:'100%',text:'continue_with'})}catch(_){}});
</script></body>`);
  return h;
});

edit('admin-login.html', h => {
  h = h.replace("theme: 'filled_black'", 'theme: ' + THEME_EXPR);
  if (!h.includes('/*tt-gsi*/')) h = h.replace('</body>', `<script>/*tt-gsi*/
window.addEventListener('themechange',e=>{try{google.accounts.id.renderButton(document.getElementById('googleBtn'),{theme:e.detail==='light'?'outline':'filled_black',size:'large',text:'continue_with',shape:'pill'})}catch(_){}});
</script></body>`);
  return h;
});