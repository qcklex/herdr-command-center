import js from '@eslint/js';
import globals from 'globals';

const banImports = (patterns, message) => ({
  'no-restricted-imports': ['error', { patterns: patterns.map(group => ({ group: [group], message })) }],
  'no-restricted-syntax': [
    'error',
    { selector: 'ImportExpression', message: 'Dynamic import can bypass the folder import rules.' },
    { selector: "CallExpression[callee.name='require']", message: 'Use static ES imports so the folder rules can be checked.' },
  ],
});

export default [
  { ignores: ['node_modules/**', 'dist/**', 'ui/vendor/**', 'native/**', 'data/**', 'docs/**'] },
  js.configs.recommended,
  { rules: { 'no-control-regex': 'off', 'no-irregular-whitespace': ['error', { skipRegExps: true, skipStrings: true, skipTemplates: true, skipComments: true }] } },
  {
    files: ['core/**/*.mjs'],
    languageOptions: { globals: globals.node },
    rules: banImports(['**/electron/**', '**/ui/**', '**/tools/**', '**/bin/**', '**/phone/**', 'electron'], 'core is the shared layer: it may not import electron, ui, phone, tools or bin.'),
  },
  {
    files: ['electron/**/*.mjs'],
    languageOptions: { globals: globals.node },
    rules: banImports(['**/ui/**', '**/tools/**', '**/bin/**'], 'electron may import core, not ui, tools or bin.'),
  },
  {
    files: ['phone/*.mjs'],
    languageOptions: { globals: globals.node },
    rules: banImports(['**/core/**', '**/electron/**', '**/ui/**', '**/tools/**', '**/bin/**', 'electron'], 'phone is the door for a paired phone: it gets what it needs handed in and imports nothing from the app.'),
  },
  {
    files: ['phone/ui/*.js'],
    languageOptions: { sourceType: 'script', globals: globals.browser },
    rules: { 'no-restricted-globals': ['error', { name: 'require', message: 'the phone page runs in the browser: no node modules.' }, { name: 'process', message: 'the phone page runs in the browser: no node globals.' }] },
  },
  { files: ['electron/**/*.cjs'], languageOptions: { sourceType: 'commonjs', globals: globals.node } },
  {
    files: ['bin/**/*.mjs'],
    languageOptions: { globals: globals.node },
    rules: banImports(['**/ui/**', '**/electron/**', 'electron'], 'bin may import core, not ui or electron.'),
  },
  {
    files: ['model/**/*.mjs'],
    languageOptions: { globals: globals.node },
    rules: banImports(['**/core/**', '**/electron/**', '**/ui/**', '**/tools/**', '**/bin/**', 'electron'], 'model holds the TLA+ model and its chart words: it imports nothing from the app.'),
  },
  {
    files: ['tools/**/*.mjs'],
    languageOptions: { globals: globals.node },
    rules: { 'no-restricted-imports': ['error', { patterns: [{ group: ['**/ui/**'], message: 'tools may import core, electron and the test harness, not ui.' }] }] },
  },
  {
    files: ['ui/*.js'],
    languageOptions: { sourceType: 'script', globals: { ...globals.browser, THREE: 'readonly' } },
    rules: {
      'no-restricted-globals': ['error',
        { name: 'require', message: 'ui runs in the page: no node modules.' },
        { name: 'process', message: 'ui runs in the page: no node globals.' },
        { name: 'module', message: 'ui runs in the page: no node modules.' },
      ],
    },
  },
  {
    files: ['tests/**/*.mjs'],
    languageOptions: { globals: { ...globals.node, ...globals.browser } },
    rules: { 'no-unused-vars': ['error', { args: 'none' }] },
  },
];
