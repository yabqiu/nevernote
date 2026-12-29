import { build } from 'esbuild';
import { readFileSync, writeFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';

const root = 'node_modules/@excalidraw/excalidraw/dist/prod/';
const { outputFiles } = await build({
  entryPoints: ['src/board.jsx'], bundle: true, minify: true, write: false,
  outfile: 'board.js', define: { 'process.env.NODE_ENV': '"production"' },
  plugins: [{
    name: 'offline-board',
    setup(build) {
      build.onLoad({filter: /excalidraw[\\/]dist[\\/]prod[\\/].*\.js$/}, ({path}) => ({
        contents: readFileSync(path, 'utf8').replace(/"\.\/fonts\/([\w.-]+\/[\w.-]+\.woff2)"/g,
          (_, file) => file.startsWith('Xiaolai/') ? '"local:system-ui"' : JSON.stringify(font(file)))
      }));
    }
  }]
});
function font(file) {
  return 'data:font/woff2;base64,' + readFileSync(root+'fonts/'+file).toString('base64');
}
const css = readFileSync(root+'index.css','utf8').replace(/url\(["']?\.\/?fonts\/([^"')]+)["']?\)/g, (_,file)=>'url('+font(file)+')');
const packed = gzipSync(JSON.stringify([css, outputFiles[0].text])).toString('base64');
writeFileSync('src/drawing-assets.js', 'export default "' + packed + '";');
