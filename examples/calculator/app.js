// A plain calculator. No frameworks, no WOrS SDK, no idea it's running inside an OS.
(function () {
  const exprEl = document.getElementById('expr');
  const outEl = document.getElementById('out');
  let expr = '';

  function evaluate(s) {
    // A tiny recursive-descent parser, because eval() is how you get a CVE.
    let i = 0;
    const peek = () => s[i];
    const num = () => {
      let j = i;
      while (i < s.length && /[0-9.]/.test(s[i])) i++;
      if (j === i) throw new Error('expected a number');
      return parseFloat(s.slice(j, i));
    };
    const factor = () => {
      if (peek() === '-') { i++; return -factor(); }
      if (peek() === '(') { i++; const v = expression(); if (s[i++] !== ')') throw new Error('missing )'); return v; }
      return num();
    };
    const term = () => {
      let v = factor();
      while (peek() === '*' || peek() === '/') { const op = s[i++]; const r = factor(); v = op === '*' ? v * r : v / r; }
      return v;
    };
    const expression = () => {
      let v = term();
      while (peek() === '+' || peek() === '-') { const op = s[i++]; const r = term(); v = op === '+' ? v + r : v - r; }
      return v;
    };
    const v = expression();
    if (i !== s.length) throw new Error('unexpected ' + s[i]);
    return v;
  }

  function show() {
    exprEl.textContent = expr;
    try { outEl.textContent = expr ? String(+evaluate(expr).toPrecision(12)) : '0'; } catch { /* incomplete */ }
  }

  function press(k) {
    if (k === 'C') expr = '';
    else if (k === '=') { try { expr = String(+evaluate(expr).toPrecision(12)); } catch { outEl.textContent = 'Error'; return; } }
    else if (k === 'Backspace') expr = expr.slice(0, -1);
    else expr += k;
    show();
  }

  document.getElementById('keys').addEventListener('click', (e) => { if (e.target.dataset.k) press(e.target.dataset.k); });
  document.addEventListener('keydown', (e) => {
    if (/^[0-9.+\-*/()]$/.test(e.key)) press(e.key);
    else if (e.key === 'Enter' || e.key === '=') press('=');
    else if (e.key === 'Backspace') press('Backspace');
    else if (e.key === 'Escape') press('C');
  });
})();
