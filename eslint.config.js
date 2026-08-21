// ESLint flat config for the AssoPOS monorepo (backend + frontend).
//
// Scope: dead-code prevention only. This intentionally does NOT enable the full
// typescript-eslint "recommended" preset (which flags patterns like CommonJS
// `import x = require()` and intentionally-kept compat params as errors).
// The single goal here is to catch unused variables/imports so dead code cannot
// silently accumulate. Backend tsconfig lacks noUnusedLocals/noUnusedParameters;
// this config closes that gap for both workspaces.

import js from '@eslint/js';
import tseslint from 'typescript-eslint';
import globals from 'globals';

export default tseslint.config(
  // Global ignores: tooling, generated artifacts, and non-app directories.
  {
    ignores: [
      '**/dist/**',
      '**/coverage/**',
      '**/node_modules/**',
      '.kilo/**',
      '.kilocode/**',
      '**/*.config.js',
      '**/*.config.cjs',
      '**/*.config.mjs',
      '**/*.config.ts',
      'eslint.config.js',
      // Standalone scripts and the static manual site are not part of the
      // bundled app; linting them is out of scope for dead-code prevention.
      '*.mjs',
      // One-off GUI QA harness scripts and screenshot evidence.
      'gui-test-screenshots/**',
      'compare-locales.js',
      'i18n-audit.mjs',
      'i18n-cleanup.mjs',
      'manual/**',
      'mega-sidecar/**',
      'install.sh',
    ],
  },

  // Base JS recommended rules.
  js.configs.recommended,

  // TypeScript parser (no preset — we opt into specific rules below).
  {
    files: ['**/*.{ts,tsx}'],
    languageOptions: {
      ecmaVersion: 2022,
      sourceType: 'module',
      globals: {
        ...globals.node,
        ...globals.browser,
      },
      parser: tseslint.parser,
      parserOptions: {
        // Type-aware linting is intentionally disabled for speed on this
        // large codebase. The build (tsc) already provides type checking.
        projectService: false,
      },
    },
    plugins: {
      '@typescript-eslint': tseslint.plugin,
    },
    rules: {
      // Core dead-code prevention: flag unused vars, args, and imports.
      // Anything prefixed with _ is intentionally ignored.
      '@typescript-eslint/no-unused-vars': [
        'error',
        {
          argsIgnorePattern: '^_',
          varsIgnorePattern: '^_',
          caughtErrorsIgnorePattern: '^_',
          // Don't flag destructured-rest siblings that are intentionally unused.
          ignoreRestSiblings: true,
        },
      ],
      // Disable the base JS rule — the @typescript-eslint version above
      // handles TS-aware unused detection (avoiding double-reporting).
      'no-unused-vars': 'off',
      // `no-undef` doesn't understand TS imports/types and false-positives on
      // every imported symbol and global. TypeScript's own type-checker (tsc)
      // already catches genuinely undefined variables correctly.
      'no-undef': 'off',
      // Unused expressions (e.g. `foo;` with no effect) are often dead code.
      '@typescript-eslint/no-unused-expressions': [
        'error',
        { allowShortCircuit: true, allowTernary: true },
      ],
      // Allow `any` — large legacy codebase; unused-code is the focus, not types.
      '@typescript-eslint/no-explicit-any': 'off',
    },
  },
);
