/* LLMDuniya theme toggle. Load in <head> (sync) so the theme is set before first paint. */
(function () {
  var KEY = 'llmduniya-theme', root = document.documentElement;
  function read() { try { return localStorage.getItem(KEY); } catch (e) { return null; } }
  function write(v) { try { localStorage.setItem(KEY, v); } catch (e) {} }

  function apply(t) {
    root.setAttribute('data-theme', t);
    var m = document.querySelector('meta[name="theme-color"]');
    if (!m) { m = document.createElement('meta'); m.name = 'theme-color'; document.head.appendChild(m); }
    m.content = t === 'light' ? '#f5f6fa' : '#0a0a0a';
    var b = document.querySelector('.theme-toggle');
    if (b) {
      b.setAttribute('aria-pressed', String(t === 'dark'));
      b.setAttribute('aria-label', 'Switch to ' + (t === 'dark' ? 'light' : 'dark') + ' mode');
      b.title = 'Switch to ' + (t === 'dark' ? 'light' : 'dark') + ' mode';
    }
    window.dispatchEvent(new CustomEvent('themechange', { detail: t }));
  }

  apply(read() === 'light' ? 'light' : 'dark');

  function toggle(e) {
    var next = root.getAttribute('data-theme') === 'light' ? 'dark' : 'light';
    write(next);
    var reduce = window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (reduce) { apply(next); return; }
    if (!document.startViewTransition) {
      root.classList.add('theme-anim'); apply(next);
      setTimeout(function () { root.classList.remove('theme-anim'); }, 600);
      return;
    }
    var r = e.currentTarget.getBoundingClientRect();
    var x = r.left + r.width / 2, y = r.top + r.height / 2;
    var end = Math.hypot(Math.max(x, innerWidth - x), Math.max(y, innerHeight - y));
    var t = document.startViewTransition(function () { apply(next); });
    t.ready.then(function () {
      root.animate(
        { clipPath: ['circle(0px at ' + x + 'px ' + y + 'px)', 'circle(' + end + 'px at ' + x + 'px ' + y + 'px)'] },
        { duration: 850, easing: 'cubic-bezier(0.22, 1, 0.36, 1)', pseudoElement: '::view-transition-new(root)' }
      );
    }).catch(function () {});
  }

  function build() {
    if (document.querySelector('.theme-toggle')) return;
    var b = document.createElement('button');
    b.type = 'button'; b.className = 'theme-toggle';
    b.innerHTML =
      '<span class="tt-knob">' +
      '<svg class="tt-sun" viewBox="0 0 24 24" fill="currentColor" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="12" cy="12" r="4.2" stroke="none"/><path d="M12 2v2.5M12 19.5V22M2 12h2.5M19.5 12H22M4.9 4.9l1.8 1.8M17.3 17.3l1.8 1.8M4.9 19.1l1.8-1.8M17.3 6.7l1.8-1.8" fill="none"/></svg>' +
      '<svg class="tt-moon" viewBox="0 0 24 24" fill="currentColor"><path d="M20.5 14.2A8.5 8.5 0 0 1 9.8 3.5a.6.6 0 0 0-.8-.7A10 10 0 1 0 21.2 15a.6.6 0 0 0-.7-.8z"/></svg>' +
      '</span>';
    b.addEventListener('click', toggle);

    var topbar = document.querySelector('.topbar'),
        topRight = document.querySelector('.top-right'),
        back = document.querySelector('.header > .back-btn');
    if (topbar) topbar.appendChild(b);
    else if (topRight) topRight.insertBefore(b, topRight.firstChild);
    else if (back) back.parentNode.appendChild(b);
    else { b.classList.add('tt-fixed'); document.body.appendChild(b); }
    apply(root.getAttribute('data-theme'));
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', build); else build();
  window.addEventListener('storage', function (e) {
    if (e.key === KEY) apply(e.newValue === 'light' ? 'light' : 'dark');
  });
})();