// The esbuild settings of the logic, shared by build.mjs and the tests (src/load.ts), so both make the same file.
// No time goes into the file, so the same sources give the same digest.
export const LOGIC_BUILD = {
  bundle: true,
  minify: true,
  format: 'iife',
  target: 'es2022',
  platform: 'neutral',
  mainFields: ['module', 'main'],
  conditions: ['import'],
  legalComments: 'none',
  logLevel: 'warning',
};
