import { readFile, copyFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import postcss from 'postcss';
import manifest from './integrations/dsh/package.json' with { type: 'json' };

const require = createRequire(import.meta.url);
const file = path => fileURLToPath(new URL(path, import.meta.url));

function scopedCanvasStyles() {
  const virtual = '\0shotweave:canvas-styles';
  return {
    name: 'shotweave-canvas-styles',
    resolveId(id) { if (id === 'shotweave:canvas-styles') return virtual; },
    async load(id) {
      if (id !== virtual) return;
      const inputs = [require.resolve('@xyflow/react/dist/style.css'), file('./src/styles.css'), file('./src/production.css')];
      const sheets = await Promise.all(inputs.map(async path => {
        this.addWatchFile(path);
        const sheet = postcss.parse(await readFile(path, 'utf8'), { from: path });
        sheet.walkRules(rule => {
          if (rule.parent.type === 'atrule' && rule.parent.name.endsWith('keyframes')) return;
          rule.selectors = rule.selectors.map(selector => selector === ':root' || selector === 'body' ? ':scope' : selector);
        });
        sheet.walkAtRules('media', rule => { if (/^\((min|max)-width:/.test(rule.params)) rule.name = 'container'; });
        sheet.walkAtRules('keyframes', rule => { rule.params = 'shotweave-' + rule.params; });
        sheet.walkDecls(/^animation(?:-name)?$/, decl => {
          decl.value = decl.value.replace(/\b(pulse-dot|fadeUp|spin)\b/g, 'shotweave-$1');
        });
        return sheet.toString();
      }));
      return `export default ${JSON.stringify(sheets.join('\n'))};`;
    },
    async closeBundle() { await copyFile(file('./LICENSE'), file('./integrations/dsh/dist/LICENSE')); },
  };
}

export default defineConfig({
  plugins: [react(), scopedCanvasStyles()],
  // Library mode deliberately leaves NODE_ENV untouched unless defined. The DSH
  // browser realm has no Node globals, including in React Flow's dependencies.
  define: { 'process.env.NODE_ENV': JSON.stringify('production') },
  build: {
    target: 'es2022',
    outDir: file('./integrations/dsh/dist'),
    emptyOutDir: true,
    lib: { entry: file('./src/dsh-client.tsx'), formats: ['cjs'], fileName: () => 'client.js' },
    rollupOptions: {
      external: ['react', 'react/jsx-runtime', 'react-dom'],
      output: {
        banner: `window.__ModuleLoader__.load({id: ${JSON.stringify(manifest.name)}, factory(require) { const exports = {};`,
        footer: 'return exports; }});',
        inlineDynamicImports: true,
      },
    },
  },
});
