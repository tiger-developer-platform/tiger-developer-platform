import { existsSync } from 'node:fs';

import { typescriptAssets } from './assets';
import type { LanguageRecipe } from './language-recipe';

const PREFERENCES = {
  includeCompletionsForModuleExports: true,
  includeCompletionsForImportStatements: true,
  includePackageJsonAutoImports: 'auto',
  quotePreference: 'auto',
  allowIncompleteCompletions: true,
  // A new name goes to where the thing is defined, not to an alias in this file.
  providePrefixAndSuffixTextForRename: false,
};

/** JavaScript, TypeScript and React, with the compiler that comes with the app: nothing of the project is run. */
export const typescriptRecipe = (): LanguageRecipe => ({
  type: {
    id: 'typescript',
    name: 'JavaScript and TypeScript',
    extensions: { '.ts': 'typescript', '.mts': 'typescript', '.cts': 'typescript', '.tsx': 'typescriptreact', '.js': 'javascript', '.mjs': 'javascript', '.cjs': 'javascript', '.jsx': 'javascriptreact' },
    trust: null,
  },
  launch({ root }) {
    const { server, compiler } = typescriptAssets();
    for (const file of [server, compiler]) if (!existsSync(file)) return Promise.reject(new Error(`A part of the app is missing: ${file}`));
    return Promise.resolve({
      // The app's own program is also Node.js.
      command: { file: process.execPath, args: [server, '--stdio'], cwd: root, env: { ELECTRON_RUN_AS_NODE: '1' } },
      initializationOptions: {
        hostInfo: 'Tiger Developer Platform',
        // It would send the names of the project's packages to npm.
        disableAutomaticTypingAcquisition: true,
        preferences: PREFERENCES,
        // The quick server for syntax only would answer first, without what is needed here.
        tsserver: { path: compiler, useSyntaxServer: 'never' },
      },
      settings: {},
    });
  },
});
