import {build} from 'esbuild'
import {copyFile, writeFile} from 'node:fs/promises'

await build({
  entryPoints: ['src/background.ts', 'src/content.ts', 'src/ui.tsx'],
  outdir: 'dist',
  bundle: true,
  minify: true,
  legalComments: 'eof',
  target: 'chrome120',
  jsx: 'automatic',
})
await copyFile('manifest.json', 'dist/manifest.json')
await writeFile('dist/opening.html', '<!doctype html><meta charset="utf-8"><title>曾见 · 正在打开</title>')
for (const page of ['popup', 'recall']) {
  await writeFile('dist/' + page + '.html', `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>曾见 · OnceSeen</title><link rel="stylesheet" href="ui.css"></head>
<body><div id="root"></div><script src="ui.js"></script></body></html>`)
}
