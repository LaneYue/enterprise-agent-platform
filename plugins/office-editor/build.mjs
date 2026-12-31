import { appendFileSync, globSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { build } from 'vite'

const root = import.meta.dirname
const assets = {
  chunkFileNames: 'assets/[hash].js',
  assetFileNames: 'assets/[hash][extname]',
}

await build({
  root, base: './', configFile: false, envFile: false, publicDir: false,
  // BetterOffice also styles unscoped editable elements. Keep DSH's chat input independent.
  css: { postcss: { plugins: [{
    postcssPlugin: 'workthink-docx',
    Rule(rule) {
      rule.selector = rule.selector.replace(/(^|,)\[contenteditable=true\]/g, '$1.oox-root [contenteditable=true]')
    },
  }] } },
  worker: { format: 'es', rollupOptions: { output: { ...assets, entryFileNames: 'assets/[hash].js' } } },
  build: {
    target: 'esnext', cssCodeSplit: false, reportCompressedSize: false,
    license: { fileName: 'licenses.txt' },
    rollupOptions: {
      input: join(root, 'web/better.jsx'), preserveEntrySignatures: 'strict',
      output: {
        ...assets, entryFileNames: 'index.js',
        assetFileNames: ({ names }) => names.includes('style.css') ? 'index.css' : assets.assetFileNames,
      },
    },
  },
})

// The npm packages keep font and WASM notices separately from their top-level licenses.
const notices = join(root, 'dist/licenses.txt')
appendFileSync(notices, '\nBetterOffice\nCopyright 2026 Elia Hilse, The OpenOOXML Project\n')
const dir = join(root, '../../node_modules/@betteroffice')
for (const file of globSync(['*/LICENSES/*.txt', '*/THIRD-PARTY-NOTICES.md'], { cwd: dir }).sort()) {
  appendFileSync(notices, '\n## ' + file + '\n\n' + readFileSync(join(dir, file), 'utf8'))
}
