// Fixy blob mascots — original SVG characters. Each bot has { shape, color }.
(() => {
  const C = (cx, cy, r) => `<circle cx="${cx}" cy="${cy}" r="${r}"/>`;
  const SHAPES = [
    // 0 pebble
    { body: '<path d="M50 9c23 0 41 16 41 40 0 25-17 42-42 42S9 75 9 51C9 27 27 9 50 9Z"/>', eyes: [41, 59, 46] },
    // 1 tilted squircle
    { body: '<rect x="15" y="15" width="70" height="70" rx="22" transform="rotate(-13 50 50)"/>', eyes: [40, 58, 47] },
    // 2 flower
    { body: [0, 72, 144, 216, 288].map((a) => { const r = (a - 90) * Math.PI / 180; return C(50 + 24 * Math.cos(r), 52 + 24 * Math.sin(r), 21); }).join('') + C(50, 52, 26), eyes: [41, 59, 50] },
    // 3 clover
    { body: C(50, 27, 21) + C(73, 50, 21) + C(50, 73, 21) + C(27, 50, 21) + C(50, 50, 24), eyes: [42, 58, 48] },
    // 4 bean
    { body: '<ellipse cx="50" cy="52" rx="42" ry="29" transform="rotate(-12 50 52)"/>', eyes: [40, 58, 49] },
    // 5 cloud
    { body: C(33, 58, 23) + C(67, 58, 23) + C(50, 41, 27) + '<rect x="18" y="56" width="64" height="25" rx="12"/>', eyes: [41, 59, 52] },
    // 6 drop
    { body: '<path d="M50 8c6 9 35 37 35 58a35 35 0 0 1-70 0C15 45 44 17 50 8Z"/>', eyes: [41, 59, 63] },
    // 7 ghost
    { body: '<path d="M18 48a32 32 0 0 1 64 0v34c0 6-6 8-10 4l-6-5-7 6c-3 3-6 3-9 0l-7-6-6 5c-4 4-10 2-10-4V48Z" transform="translate(0 -2)"/>', eyes: [41, 59, 46] },
  ];
  const COLORS = ['#6cc4b0', '#8b6cf6', '#e8559b', '#5b8def', '#6fcf7f', '#f0824a', '#f2c94c', '#56c8e8', '#c6c6c6'];

  function hash(s) { let h = 0; for (const c of String(s)) h = (h * 31 + c.charCodeAt(0)) | 0; return Math.abs(h); }

  window.blobOf = (bot) => bot?.blob || { shape: hash(bot?.id || bot?.name) % SHAPES.length, color: COLORS[hash((bot?.id || '') + 'c') % COLORS.length] };

  window.blob = (bot, size = 40, alive = false) => {
    const b = window.blobOf(bot);
    const s = SHAPES[b.shape % SHAPES.length];
    const [lx, rx, y] = s.eyes;
    const eye = (x) => `<ellipse class="eye" cx="${x}" cy="${y}" rx="5.4" ry="8.6" fill="#141414"/><circle cx="${x + 1.4}" cy="${y - 3.2}" r="1.7" fill="#fff" opacity=".85"/>`;
    return `<svg class="blob ${alive ? 'alive' : ''}" width="${size}" height="${size}" viewBox="0 0 100 100" aria-hidden="true">
      <g class="body" fill="${b.color}">${s.body}</g>
      <g class="eyes">${eye(lx)}${eye(rx)}</g></svg>`;
  };
  window.BLOB_SHAPES = SHAPES.length;
  window.BLOB_COLORS = COLORS;
})();
