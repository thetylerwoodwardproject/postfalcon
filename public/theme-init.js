(function () {
  var saved = localStorage.getItem('postfalcon-theme');
  var theme = saved === 'light' || saved === 'dark'
    ? saved
    : (window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
  document.documentElement.setAttribute('data-theme', theme);
  // Accent colour (web/src/accent.css), picked in Settings -> Appearance.
  var accent = localStorage.getItem('postfalcon-accent');
  if (accent && /^[a-z]+$/.test(accent)) document.documentElement.setAttribute('data-accent', accent);
  if (!saved && window.matchMedia) {
    window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', function (e) {
      if (!localStorage.getItem('postfalcon-theme')) {
        document.documentElement.setAttribute('data-theme', e.matches ? 'dark' : 'light');
      }
    });
  }
})();
