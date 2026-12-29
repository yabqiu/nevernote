// Keep the PDF renderer out of the editor's startup path.
import { build } from 'esbuild';
import { writeFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
const dir = 'node_modules/pdfjs-dist/legacy/build/';
const bundle = async (file) =>
  (
    await build({
      entryPoints: [dir + file],
      write: false,
      bundle: true,
      format: 'iife',
      globalName: 'nevernotePDF',
      minify: true,
      platform: 'browser',
      external: ['node:*'],
      define: { 'import.meta.url': '"about:blank"' },
    })
  ).outputFiles[0].text;
const payload = await Promise.all(['pdf.mjs', 'pdf.worker.mjs'].map(bundle));
writeFileSync(
  'src/pdf-assets.js',
  'export default "' + gzipSync(JSON.stringify(payload)).toString('base64') + '";',
);
