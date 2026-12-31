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

// Chữ hiển thị phải nằm ở tệp ngôn ngữ (W10, FR-M1-07). Ca kiểm: scripts/hardcoded-text.test.js.
const HARDCODED_TEXT_MESSAGE = 'Không viết cứng chữ hiển thị; dùng tệp ngôn ngữ i18n (W10).';

/** Chuỗi hoặc phần chữ của chuỗi mẫu, có ít nhất một chữ cái. */
const textIn = (parent) => [
  `${parent} > Literal[value=/\\p{L}/u]`,
  `${parent} > TemplateLiteral > TemplateElement[value.raw=/\\p{L}/u]`,
];

/** Chữ đặt thẳng trong `{…}`, hoặc là một nhánh của `? :`, `&&`, `||`, `??`, lồng tối đa hai lớp. */
const textInExpression = (parent) => {
  const branch = ':matches(ConditionalExpression, LogicalExpression)';
  const container = `${parent} > JSXExpressionContainer`;
  return [container, `${container} > ${branch}`, `${container} > ${branch} > ${branch}`].flatMap(
    textIn,
  );
};

const TEXT_ATTRIBUTE =
  'JSXAttribute[name.name=/^(label|placeholder|title|alt|description|message|tooltip|help|error|summary|aria-label|aria-description|aria-roledescription|aria-valuetext|aria-placeholder)$/]';
const TEXT_PROPERTY =
  'Property[key.name=/^(label|placeholder|title|description|message|tooltip|help|subtitle|heading|caption|text|summary|content)$/]';

const toRestriction = (selector) => ({ selector, message: HARDCODED_TEXT_MESSAGE });

const HARDCODED_JSX_TEXT = [
  'JSXText[value=/\\p{L}/u]',
  ...textInExpression(':matches(JSXElement, JSXFragment)'),
  `${TEXT_ATTRIBUTE} > Literal[value=/\\p{L}/u]`,
  ...textInExpression(TEXT_ATTRIBUTE),
].map(toRestriction);

// Áp dụng cả tệp `.ts`. Chữ có dấu tiếng Việt thì chặn ở mọi vị trí; chữ không dấu chỉ nhận ra được
// theo tên thuộc tính, vì mã nghiệp vụ và tên khóa cũng là chuỗi không dấu.
const HARDCODED_STRING = [
  'Literal[value=/[À-ÖØ-öø-ỹ]/u]',
  'TemplateElement[value.raw=/[À-ÖØ-öø-ỹ]/u]',
  ...textIn(TEXT_PROPERTY),
].map(toRestriction);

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
        ...HARDCODED_STRING,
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
        ...HARDCODED_STRING,
        ...HARDCODED_JSX_TEXT,
      ],
    },
  },
  {
    files: ['apps/web/src/main.tsx', 'apps/web/src/demo-bridge.tsx'],
    rules: {
      'no-restricted-syntax': [
        'error',
        DEMO_CLIENT_DYNAMIC_IMPORT_SELECTOR,
        ...HARDCODED_STRING,
        ...HARDCODED_JSX_TEXT,
      ],
    },
  },
  {
    files: ['apps/web/src/mock/**/*.tsx'],
    ignores: ['apps/web/src/**/*.test.tsx'],
    rules: {
      'no-restricted-syntax': ['error', ...HARDCODED_JSX_TEXT],
    },
  },
];
