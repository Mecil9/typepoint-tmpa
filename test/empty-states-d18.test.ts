import assert from 'node:assert/strict';
import test from 'node:test';
import { getDiagramsEmptyGuide, getPagesEmptyGuide } from '../src/core/emptyGuides.js';

test('D18: Pages and Diagrams empty guides clearly state what is missing and where to configure in zh and en', () => {
  for (const lang of ['zh', 'en'] as const) {
    const pagesGuide = getPagesEmptyGuide(lang);
    assert.ok(pagesGuide.title.length > 0);
    assert.ok(pagesGuide.missingWhat.includes('page_progress'));
    assert.ok(pagesGuide.whereToConfig.includes('.tmpa/config.json'));
    assert.ok(pagesGuide.configKeys.includes('prototypeDirs'));
    assert.ok(pagesGuide.configKeys.includes('pageProgress'));
    assert.ok(pagesGuide.snippet.includes('prototypeDirs'));

    const diagGuide = getDiagramsEmptyGuide(lang);
    assert.ok(diagGuide.title.length > 0);
    assert.ok(diagGuide.missingWhat.includes('.html'));
    assert.ok(diagGuide.whereToConfig.includes('.tmpa/config.json'));
    assert.ok(diagGuide.configKeys.includes('diagramDirs'));
    assert.ok(diagGuide.configKeys.includes('prototypeDirs'));
    assert.ok(diagGuide.snippet.includes('diagramDirs'));
  }
});
