// Only validated display preferences may cross the pre-login boundary.
(() => {
  let locale = 'en';
  let theme = 'system';
  try {
    const savedLocale = localStorage.getItem('arkebraid.locale');
    const savedTheme = localStorage.getItem('arkebraid.theme');
    if (['en', 'de', 'es', 'fr'].includes(savedLocale)) locale = savedLocale;
    if (['system', 'light', 'dark'].includes(savedTheme)) theme = savedTheme;
  } catch {
    // Display preferences remain usable when browser storage is unavailable.
  }
  document.documentElement.lang = locale;
  document.documentElement.dataset.theme =
    theme === 'system'
      ? matchMedia('(prefers-color-scheme: dark)').matches
        ? 'dark'
        : 'light'
      : theme;
})();
