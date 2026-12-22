(() => {
  let mode = 'system';
  try {
    const saved = localStorage.getItem('gastos.theme');
    // Keep in sync with theme.ts so the saved palette applies before Angular starts.
    if (['light', 'dark', 'ocean', 'forest', 'christmas', 'cobalt', 'piglet', 'jungle'].includes(saved)) mode = saved;
  } catch { /* The device preference still works without storage. */ }
  document.documentElement.dataset.theme = mode;
})();
