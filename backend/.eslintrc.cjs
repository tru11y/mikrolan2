// ESLint backend — NestJS + TypeScript (typescript-eslint).
// Ruleset pragmatique : vert sur le code existant, règles utiles en `warn`
// quand le code ne les respecte pas encore. Voir ci-dessous.
module.exports = {
  root: true,
  parser: '@typescript-eslint/parser',
  parserOptions: {
    project: './tsconfig.eslint.json',
    tsconfigRootDir: __dirname,
    sourceType: 'module',
  },
  plugins: ['@typescript-eslint'],
  extends: [
    'eslint:recommended',
    'plugin:@typescript-eslint/recommended',
  ],
  env: {
    node: true,
    jest: true,
  },
  ignorePatterns: [
    '.eslintrc.cjs',
    'dist/',
    'node_modules/',
    'coverage/',
    'prisma/migrations/',
  ],
  rules: {
    // Nest s'appuie massivement sur les décorateurs/DI : ces règles sont trop bruyantes ici.
    '@typescript-eslint/interface-name-prefix': 'off',
    '@typescript-eslint/explicit-function-return-type': 'off',
    '@typescript-eslint/explicit-module-boundary-types': 'off',
    // Verrou anti-régression : no-explicit-any interdit dans src/ (override tests ci-dessous).
    '@typescript-eslint/no-explicit-any': 'error',
    '@typescript-eslint/no-inferrable-types': 'off',
    // Verrou anti-régression : code propre, on bloque toute nouvelle occurrence.
    '@typescript-eslint/no-unused-vars': [
      'error',
      { argsIgnorePattern: '^_', varsIgnorePattern: '^_', ignoreRestSiblings: true },
    ],
    'no-empty': ['warn', { allowEmptyCatch: true }],
    '@typescript-eslint/no-require-imports': 'error',
    '@typescript-eslint/no-unsafe-function-type': 'error',
  },
  overrides: [
    {
      files: ['**/*.spec.ts', 'test/**/*.ts'],
      rules: {
        '@typescript-eslint/no-explicit-any': 'off',
        '@typescript-eslint/no-non-null-assertion': 'off',
      },
    },
  ],
};
