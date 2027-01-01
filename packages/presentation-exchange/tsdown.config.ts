import { defineConfig } from 'tsdown'

export default defineConfig({
  entry: ['./src/index.ts', './src/anoncreds/index.ts'],
  format: ['esm'],
  outDir: 'build',
  dts: true,
  sourcemap: true,
  clean: true,
  target: 'node22',
  tsconfig: './tsconfig.build.json',
})
