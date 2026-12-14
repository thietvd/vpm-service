import eslint from '@eslint/js';
import reactHooks from 'eslint-plugin-react-hooks';
import tseslint from 'typescript-eslint';

const MOCK_DYNAMIC_IMPORT_SELECTOR = {
  selector: 'ImportExpression[source.value=/(^|\\/)mock(\\/|$)/]',
  message: 'Không nhập động mã giả lập ngoài main.tsx và demo-bridge.tsx (W4).',
};

const DEMO_CLIENT_DYNAMIC_IMPORT_SELECTOR = {
  selector: "ImportExpression[source.value='@vpm/api-client/demo']",
  message: 'Chỉ mã trong apps/web/src/mock/ được nhập động @vpm/api-client/demo (W4).',
};

const HARDCODED_UI_TEXT_SELECTORS = [
  {
    selector: 'JSXText[value=/\\p{L}/u]',
    message: 'Không viết cứng chữ hiển thị trong JSX; dùng tệp ngôn ngữ i18n (W10).',
  },
  {
    selector: 'JSXElement > JSXExpressionContainer > Literal[value=/\\p{L}/u]',
    message: 'Không viết cứng chữ hiển thị trong biểu thức JSX; dùng tệp ngôn ngữ i18n (W10).',
  },
  {
    selector: 'JSXFragment > JSXExpressionContainer > Literal[value=/\\p{L}/u]',
    message: 'Không viết cứng chữ hiển thị trong biểu thức JSX; dùng tệp ngôn ngữ i18n (W10).',
  },
  {
    selector:
      'JSXAttribute[name.name=/^(label|placeholder|title|aria-label|description)$/] > Literal[value=/\\p{L}/u]',
    message: 'Không viết cứng thuộc tính chữ hiển thị; dùng tệp ngôn ngữ i18n (W10).',
  },
  {
    selector:
      'JSXAttribute[name.name=/^(label|placeholder|title|aria-label|description)$/] > JSXExpressionContainer > Literal[value=/\\p{L}/u]',
    message: 'Không viết cứng thuộc tính chữ hiển thị; dùng tệp ngôn ngữ i18n (W10).',
  },
];

export default [
  {
    ignores: [
      '**/dist/**',
      '**/coverage/**',
      '**/node_modules/**',
      'reference/**',
      '.vbsec-tmp/**',
      'vbsec-reports/**',
      'apps/web/public-demo/mockServiceWorker.js',
      'apps/web/playwright-report/**',
      'apps/web/test-results/**',
    ],
  },
  eslint.configs.recommended,
  ...tseslint.configs.recommendedTypeChecked,
  {
    languageOptions: {
      parserOptions: {
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
      },
    },
  },
  {
    files: ['**/*.{js,cjs,mjs}'],
    ...tseslint.configs.disableTypeChecked,
  },
  {
    files: ['**/*.cjs'],
    languageOptions: {
      sourceType: 'commonjs',
    },
  },
  {
    files: ['apps/web/**/*.{ts,tsx}'],
    ...reactHooks.configs.flat.recommended,
  },
  {
    files: ['apps/web/src/**/*.{ts,tsx}'],
    ignores: ['apps/web/src/mock/**', 'apps/web/src/**/*.test.{ts,tsx}'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          paths: [
            {
              name: '@vpm/api-client/demo',
              message: 'Chỉ mã trong apps/web/src/mock/ được nhập @vpm/api-client/demo (W4).',
            },
          ],
          patterns: [
            {
              group: ['**/mock/**', '**/mock', './mock/**', './mock', '../mock/**', '../mock'],
              message: 'Không nhập mã giả lập ngoài apps/web/src/mock/ (W4).',
            },
          ],
        },
      ],
      'no-restricted-syntax': [
        'error',
        MOCK_DYNAMIC_IMPORT_SELECTOR,
        DEMO_CLIENT_DYNAMIC_IMPORT_SELECTOR,
      ],
    },
  },
  {
    files: ['apps/web/src/**/*.tsx'],
    ignores: [
      'apps/web/src/mock/**',
      'apps/web/src/**/*.test.tsx',
      'apps/web/src/main.tsx',
      'apps/web/src/demo-bridge.tsx',
    ],
    rules: {
      'no-restricted-syntax': [
        'error',
        MOCK_DYNAMIC_IMPORT_SELECTOR,
        DEMO_CLIENT_DYNAMIC_IMPORT_SELECTOR,
        ...HARDCODED_UI_TEXT_SELECTORS,
      ],
    },
  },
  {
    files: ['apps/web/src/main.tsx', 'apps/web/src/demo-bridge.tsx'],
    rules: {
      'no-restricted-syntax': [
        'error',
        DEMO_CLIENT_DYNAMIC_IMPORT_SELECTOR,
        ...HARDCODED_UI_TEXT_SELECTORS,
      ],
    },
  },
  {
    files: ['apps/web/src/mock/**/*.tsx'],
    ignores: ['apps/web/src/**/*.test.tsx'],
    rules: {
      'no-restricted-syntax': ['error', ...HARDCODED_UI_TEXT_SELECTORS],
    },
  },
];
