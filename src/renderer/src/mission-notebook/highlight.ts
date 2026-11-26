import { codeLanguageAliases } from '../../../shared/mission-notebook/core/codeLanguages';
import { createBundledHighlighter } from 'shiki/core';
import { createJavaScriptRegexEngine } from 'shiki/engine/javascript';
import light from '@shikijs/themes/light-plus';
import dark from '@shikijs/themes/dark-plus';

const grammarLoaders: Record<string, () => Promise<any>> = {
  javascript: () => import('@shikijs/langs/javascript'),
  typescript: () => import('@shikijs/langs/typescript'),
  python: () => import('@shikijs/langs/python'),
  json: () => import('@shikijs/langs/json'),
  html: () => import('@shikijs/langs/html'),
  css: () => import('@shikijs/langs/css'),
  shellscript: () => import('@shikijs/langs/shellscript'),
  sql: () => import('@shikijs/langs/sql'),
  swift: () => import('@shikijs/langs/swift'),
  rust: () => import('@shikijs/langs/rust'),
  go: () => import('@shikijs/langs/go'),
  yaml: () => import('@shikijs/langs/yaml'),
  markdown: () => import('@shikijs/langs/markdown'),
};

const createHighlighter = createBundledHighlighter({
  langs: Object.fromEntries([
    ...Object.entries(grammarLoaders),
    ...Object.entries(codeLanguageAliases)
      .filter(([, name]) => name in grammarLoaders)
      .map(([alias, name]) => [alias, grammarLoaders[name]] as const),
  ]),
  themes: { 'light-plus': () => Promise.resolve(light), 'dark-plus': () => Promise.resolve(dark) },
  engine: () => createJavaScriptRegexEngine(),
});
export const highlighter = createHighlighter({ themes: ['light-plus', 'dark-plus'], langs: [] });
