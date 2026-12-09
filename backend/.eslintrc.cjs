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
    '@typescript-eslint/no-explicit-any': 'warn',
    '@typescript-eslint/no-inferrable-types': 'off',
    // Qualité : utile mais non bloquant tant que le code existant n'est pas nettoyé.
    '@typescript-eslint/no-unused-vars': [
      'warn',
      { argsIgnorePattern: '^_', varsIgnorePattern: '^_', ignoreRestSiblings: true },
    ],
    'no-empty': ['warn', { allowEmptyCatch: true }],
    // Présentes dans le code existant (tests surtout) : utiles mais non bloquantes.
    '@typescript-eslint/no-require-imports': 'warn',
    '@typescript-eslint/no-unsafe-function-type': 'warn',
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
