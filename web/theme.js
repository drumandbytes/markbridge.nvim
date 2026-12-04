// Before first paint, so a dark page never flashes light. app.js keeps it in sync afterwards.
(() => {
  let m = 'auto';
  try { m = localStorage.getItem('markbridge-theme') || 'auto'; } catch {}
  const dark = m === 'dark' || (m !== 'light' && matchMedia('(prefers-color-scheme: dark)').matches);
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
})();
