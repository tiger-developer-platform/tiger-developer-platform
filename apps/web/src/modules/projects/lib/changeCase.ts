const words = (text: string) => text.replace(/([\p{Ll}\d])(\p{Lu})/gu, '$1 $2').replace(/(\p{Lu})(\p{Lu}\p{Ll})/gu, '$1 $2').split(/[\s_-]+/).filter(Boolean).map((word) => word.toLowerCase());
const capital = (word: string) => word.charAt(0).toUpperCase() + word.slice(1);

/** For names in code, so letters are changed as in English whatever the language of the system. */
export const CASES: Array<[label: string, change: (text: string) => string]> = [
  ['UPPERCASE', (text) => text.toUpperCase()],
  ['lowercase', (text) => text.toLowerCase()],
  ['camelCase', (text) => words(text).map((word, index) => (index ? capital(word) : word)).join('')],
  ['PascalCase', (text) => words(text).map(capital).join('')],
  ['snake_case', (text) => words(text).join('_')],
  ['UPPER_SNAKE_CASE', (text) => words(text).join('_').toUpperCase()],
  ['kebab-case', (text) => words(text).join('-')],
];
