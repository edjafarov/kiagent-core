/** @jest-environment node */
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(__dirname, '../../../..');
const guide = fs.readFileSync(
  path.join(root, 'docs/connectors-authoring-guide.md'),
  'utf8',
);

describe('connector authoring guide', () => {
  it('references existing repository files and local Markdown destinations', () => {
    const references = new Set<string>();
    for (const [ref] of guide.matchAll(
      /(?<![\w@./-])(?:src|sdk|docs)\/[\w./-]*[\w-]/g,
    )) {
      // The worked example builds the extension author's own entry point.
      if (ref !== 'src/index.ts') references.add(ref);
    }
    for (const [, href] of guide.matchAll(/\]\(([^)#\s]+)(?:#[^)]*)?\)/g)) {
      if (!/^(?:[a-z][a-z\d+.-]*:|\/\/)/i.test(href))
        references.add(path.join('docs', href));
    }
    expect(
      [...references].filter((ref) => !fs.existsSync(path.join(root, ref))),
    ).toEqual([]);
  });

  it('documents inference lane defaults and caller-supplied overrides', () => {
    expect(guide).toContain(
      "`inference` calls default to the `'interactive'` lane",
    );
    expect(guide).toContain('caller-supplied `lane` option');
    expect(guide).not.toContain(
      "inference calls are **forced onto the 'interactive' lane**",
    );
  });
});
