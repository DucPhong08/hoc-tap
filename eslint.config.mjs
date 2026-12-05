// @ts-check
import eslint from '@eslint/js';
import { defineConfig, globalIgnores } from 'eslint/config';
import eslintPluginPrettierRecommended from 'eslint-plugin-prettier/recommended';
import globals from 'globals';
import tseslint from 'typescript-eslint';

export default defineConfig(
  globalIgnores([
    'eslint.config.mjs',
    'mikro/**/*.js',
    'dist/**/*',
    'coverage/**/*',
  ]),

  eslint.configs.recommended,
  tseslint.configs.recommendedTypeChecked,

  {
    languageOptions: {
      globals: {
        ...globals.node,
      },
      sourceType: 'module',
      parserOptions: {
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
      },
    },
  },

  {
    rules: {
      '@typescript-eslint/no-empty-object-type': [
        'error',
        { allowInterfaces: 'with-single-extends' },
      ],
      '@typescript-eslint/no-namespace': ['error', { allowDeclarations: true }],
      '@typescript-eslint/no-explicit-any': 'error',
      '@typescript-eslint/no-floating-promises': 'error',
      '@typescript-eslint/no-unsafe-argument': 'error',
      '@typescript-eslint/no-unsafe-assignment': 'error',
      '@typescript-eslint/no-unsafe-member-access': 'error',
      '@typescript-eslint/no-unsafe-return': 'error',
      '@typescript-eslint/no-unsafe-call': 'error',
      '@typescript-eslint/require-await': 'warn',
      'no-prototype-builtins': 'error',

      // Bước 2 (Nỗi đau 7): tạm đặt mức 'warn' để đo vi phạm hiện có, nâng lên 'error' ở Bước 6
      '@typescript-eslint/consistent-type-imports': [
        'warn',
        {
          prefer: 'type-imports',
          fixStyle: 'inline-type-imports',
          disallowTypeAnnotations: true,
        },
      ],
      'no-restricted-syntax': [
        'warn',
        {
          selector: 'TSEnumDeclaration',
          message:
            'Cấm dùng enum; hãy dùng hằng object as const và suy luận union type.',
        },
        {
          selector: 'ExportAllDeclaration',
          message:
            'Cấm dùng barrel export * from ...; hãy import trực tiếp từ file nguồn.',
        },
      ],
    },
  },

  {
    files: ['src/**/*.ts'],
    ignores: ['**/*.spec.ts', '**/*.test.ts'],
    rules: {
      'max-lines': [
        'warn',
        { max: 400, skipBlankLines: true, skipComments: true },
      ],
      'max-lines-per-function': [
        'warn',
        { max: 80, skipBlankLines: true, skipComments: true },
      ],
      'max-params': ['warn', 4],
      'max-depth': ['warn', 3],
    },
  },

  {
    files: [
      'src/infra/repositories/**/*.ts',
      'src/infra/base/**/*.ts',
      'src/infra/excel/**/*.ts',
      'src/infra/exchange/exchange.types.ts',
      'src/infra/exchange/exchange.service.ts',
      'src/infra/exchange/row-validator.ts',
    ],
    rules: {
      'no-restricted-imports': [
        'warn',
        {
          paths: [
            {
              name: 'express',
              message:
                'Tầng base và excel không được import trực tiếp từ express.',
            },
          ],
        },
      ],
    },
  },

  {
    files: ['src/modules/**/*controller.ts'],
    rules: {
      'no-restricted-imports': [
        'warn',
        {
          patterns: [
            {
              group: ['@mikro-orm/*', '**/repositories/**', '*repository*'],
              message:
                'Controller cấm import trực tiếp ORM hoặc Repository; chỉ giao tiếp qua Service.',
            },
          ],
        },
      ],
    },
  },

  {
    files: ['**/*.spec.ts', '**/*.test.ts', 'test/**/*.ts'],
    languageOptions: {
      globals: {
        ...globals.jest,
      },
    },
    rules: {
      '@typescript-eslint/unbound-method': 'off',
    },
  },

  eslintPluginPrettierRecommended,

  {
    rules: {
      'prettier/prettier': [
        'error',
        { endOfLine: 'auto' },
      ],
    },
  },
);
