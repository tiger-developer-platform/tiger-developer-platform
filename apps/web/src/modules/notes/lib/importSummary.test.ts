import assert from 'node:assert/strict';
import { test } from 'node:test';

import { importSummary } from './importSummary.ts';

test('says what was imported', () => {
  const none = { notebooks: 0, sections: 0, pages: 0, missingImages: 0, firstPageId: null };
  assert.equal(importSummary({ ...none, notebooks: 1, sections: 2, pages: 5 }), 'Imported 1 notebook, 2 sections and 5 pages.');
  assert.equal(importSummary({ ...none, pages: 1 }), 'Imported 1 page.');
  assert.equal(importSummary({ ...none, sections: 1, missingImages: 1 }), 'Imported 1 section and 0 pages.\n\n1 image could not be read from the file.');
});
