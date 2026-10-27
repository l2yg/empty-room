(() => {
  if(new URLSearchParams(location.search).get('miniWorkbench')==='1') {
    document.documentElement.dataset.miniWorkbench='true';document.documentElement.dataset.theme='dark';return;
  }
  let theme = 'dark';
  try {
    const saved = localStorage.getItem('empty-room-theme');
    if (saved === 'light' || saved === 'dark') theme = saved;
  } catch {}
  document.documentElement.dataset.theme = theme;
})();
