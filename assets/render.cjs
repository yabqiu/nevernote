const { chromium } = require('playwright');
const fs = require('fs');
(async () => {
  const b = await chromium.launch({ channel: 'chrome' });
  try {
    const p = await b.newPage();
    const dir = 'dist/Nevernote.iconset';
    fs.mkdirSync(dir, { recursive: true });
    const svg = fs.readFileSync('assets/Nevernote.svg', 'utf8');
    await p.setContent(
      '<style>body{margin:0}svg{display:block;width:100vw;height:100vh}</style>' + svg,
    );
    for (const point of [16, 32, 128, 256, 512]) {
      for (const scale of [1, 2]) {
        const size = point * scale;
        await p.setViewportSize({ width: size, height: size });
        await p.screenshot({
          omitBackground: true,
          path: dir + '/icon_' + point + 'x' + point + (scale === 2 ? '@2x' : '') + '.png',
        });
      }
    }
  } finally {
    await b.close();
  }
})();
