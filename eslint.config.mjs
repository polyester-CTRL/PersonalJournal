import tseslint from 'typescript-eslint'
export default [
  { ignores: ['**/dist/**', '**/.wrangler/**', '**/.astro/**', '.tools/**', 'test-results/**'] },
  ...tseslint.configs.recommended,
]
