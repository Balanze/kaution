// Runs before the page paints, so a chosen theme never flashes the other one.
try { const t = localStorage.getItem('kaution-theme'); if (t === 'dark' || t === 'light') document.documentElement.dataset.theme = t; } catch { /* storage blocked: follow the system */ }
