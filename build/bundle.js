const { build } = require('esbuild');
const path = require('path');

(async () => {
  try {
    const outdir = path.resolve(__dirname, '..', 'out');
    await build({
      entryPoints: [path.resolve(__dirname, '..', 'src', 'extension.ts')],
      bundle: true,
      platform: 'node',
      target: ['node16'],
      outfile: path.join(outdir, 'extension.js'),
      sourcemap: false,
      external: ['vscode', 'mongodb'],
      format: 'cjs',
      logLevel: 'info'
    });
    console.log('Bundle complete: ' + path.join(outdir, 'extension.js'));
  } catch (err) {
    console.error(err);
    process.exit(1);
  }
})();
