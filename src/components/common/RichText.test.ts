import test from 'node:test';
import assert from 'node:assert/strict';
import { expandInlineNumberedSteps, parseRichTextBlocks } from './RichText';

test('parseRichTextBlocks parses ATX headings, immediate bullet lists, pipe tables, and numbered steps', () => {
  const md = [
    'FastAPI automatically generates an OpenAPI spec.',
    '',
    '### Why Use Automatic Swagger Docs',
    '- Guarantees the live API contract is always visible to consumers.',
    '- Saves time: no separate doc generation step.',
    '',
    '### Comparison of Docs UI Options',
    '| UI | Default URL | Interactive? | Customizable |',
    '|----------|-------------|--------------|--------------|',
    '| Swagger | `/docs` | ✅ | ✅ (via `swagger_ui_parameters`) |',
    '| ReDoc | `/redoc` | ✅ (read-only) | ✅ (via `redoc_url`) |',
    '',
    '1. At app startup FastAPI inspects all route decorators.',
    '2. It builds a JSON OpenAPI schema.',
  ].join('\n');

  const blocks = parseRichTextBlocks(md);
  assert.equal(blocks[0]?.kind, 'paragraph');
  assert.deepEqual(blocks[1], {
    kind: 'heading',
    level: 3,
    text: 'Why Use Automatic Swagger Docs',
  });
  assert.deepEqual(blocks[2], {
    kind: 'ul',
    items: [
      'Guarantees the live API contract is always visible to consumers.',
      'Saves time: no separate doc generation step.',
    ],
  });
  assert.deepEqual(blocks[3], {
    kind: 'heading',
    level: 3,
    text: 'Comparison of Docs UI Options',
  });
  assert.equal(blocks[4]?.kind, 'table');
  if (blocks[4]?.kind === 'table') {
    assert.deepEqual(blocks[4].headers, ['UI', 'Default URL', 'Interactive?', 'Customizable']);
    assert.equal(blocks[4].rows.length, 2);
    assert.equal(blocks[4].rows[0]?.[1], '`/docs`');
  }
  assert.deepEqual(blocks[5], {
    kind: 'ol',
    items: [
      'At app startup FastAPI inspects all route decorators.',
      'It builds a JSON OpenAPI schema.',
    ],
  });
});

test('expandInlineNumberedSteps splits sequential task instructions without splitting version strings or code', () => {
  const prompt =
    'Create a GET /status endpoint on version 1.0.0 with `1. First item`. Your task: 1. Add the route using @app.get. 2. Return the required dictionary. 3. Run uvicorn solution:app.';
  const expanded = expandInlineNumberedSteps(prompt);
  const blocks = parseRichTextBlocks(expanded);

  assert.equal(blocks.length, 2);
  assert.equal(blocks[0]?.kind, 'paragraph');
  if (blocks[0]?.kind === 'paragraph') {
    assert.match(blocks[0].text, /version 1\.0\.0/);
    assert.match(blocks[0].text, /`1\. First item`/);
  }
  assert.deepEqual(blocks[1], {
    kind: 'ol',
    items: [
      'Add the route using @app.get.',
      'Return the required dictionary.',
      'Run uvicorn solution:app.',
    ],
  });
});
