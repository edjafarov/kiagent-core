import { MAX_MARKDOWN_CHARS } from '@main/core/engine/convert';

import {
  contentChars,
  GROUNDED_PROMPT,
  groundedPrompt,
  isVisualPage,
  mergeExtraction,
  mergeLayer,
  pageText,
  withDescription,
} from '../merge';

it('single page: sections without page markers', () => {
  expect(mergeExtraction([{ ocrText: 'hello world' }])).toBe(
    '**Text content (OCR):**\n\nhello world',
  );
});

it('multi page: --- page N --- headers, description + ocr', () => {
  const out = mergeExtraction([
    { ocrText: 'p1 text', description: 'a chart' },
    { description: 'a photo' },
  ]);
  expect(out).toContain('--- page 1 ---');
  expect(out).toContain('**Description:** a chart');
  expect(out).toContain('**Text content (OCR):**\n\np1 text');
  expect(out).toContain('--- page 2 ---');
});

it('caps at 1MB', () => {
  const out = mergeExtraction([{ ocrText: 'x'.repeat(2_000_000) }]);
  expect(out.length).toBeLessThanOrEqual(1_000_000);
});

it('empty pages produce empty string', () => {
  expect(mergeExtraction([{}, { ocrText: '   ' }])).toBe('');
});

it('labels by real page number', () => {
  const md = mergeExtraction([
    { page: 3, ocrText: 'three' },
    { page: 17, ocrText: 'seventeen' },
  ]);
  expect(md).toContain('--- page 3 ---');
  expect(md).toContain('--- page 17 ---');
  expect(md.indexOf('three')).toBeLessThan(md.indexOf('seventeen'));
});

it('a single page numbered > 1 is still labelled', () => {
  expect(mergeExtraction([{ page: 5, ocrText: 'five' }])).toContain(
    '--- page 5 ---',
  );
});

describe('page sections and descriptions', () => {
  const LABEL = '**Description (by a vision model, figures may be wrong):**';
  const three = [
    '--- page 1 ---\n\n**Text content (OCR):**\n\nfirst page words',
    '--- page 2 ---\n\n**Text content (OCR):**\n\nsecond page words',
    '--- page 4 ---\n\n**Text content (OCR):**\n\nfourth page words',
  ].join('\n\n');

  it('reads the text stored for one page', () => {
    expect(pageText(three, 2)).toBe('second page words');
    expect(pageText(three, 3)).toBe('');
  });
  it('markdown with no marker is page 1', () => {
    const image = '**Text content (OCR):**\n\nreceipt total 12,40';
    expect(pageText(image, 1)).toBe('receipt total 12,40');
    expect(pageText(image, 2)).toBe('');
    expect(pageText('', 1)).toBe('');
  });
  it('the page text leaves out a description already written', () => {
    const md = `--- page 1 ---\n\n${LABEL} a site plan\n\nNorth arrow, scale 1:500`;
    expect(pageText(md, 1)).toBe('North arrow, scale 1:500');
  });

  it('puts the description first in an image, on one line', () => {
    expect(
      withDescription(
        '**Text content (OCR):**\n\nreceipt total 12,40',
        1,
        'A till receipt.\n\nTotal 12,40.',
        { pdf: false },
      ),
    ).toBe(
      `${LABEL} A till receipt. Total 12,40.\n\n**Text content (OCR):**\n\nreceipt total 12,40`,
    );
    expect(withDescription('', 1, 'A dog on a beach', { pdf: false })).toBe(
      `${LABEL} A dog on a beach`,
    );
  });
  it('a page with no section gets one, in page order', () => {
    expect(withDescription(three, 3, 'A borehole drawing', { pdf: true })).toBe(
      [
        '--- page 1 ---\n\n**Text content (OCR):**\n\nfirst page words',
        '--- page 2 ---\n\n**Text content (OCR):**\n\nsecond page words',
        `--- page 3 ---\n\n${LABEL} A borehole drawing`,
        '--- page 4 ---\n\n**Text content (OCR):**\n\nfourth page words',
      ].join('\n\n'),
    );
  });
  it('an existing section gets the description as its first line', () => {
    expect(withDescription(three, 4, 'A lab report', { pdf: true })).toContain(
      `--- page 4 ---\n\n${LABEL} A lab report\n\n**Text content (OCR):**\n\nfourth page words`,
    );
  });
  it('a PDF always gets page markers', () => {
    expect(
      withDescription('**Text content (OCR):**\n\nonly page', 1, 'A cover', {
        pdf: true,
      }),
    ).toBe(
      `--- page 1 ---\n\n${LABEL} A cover\n\n**Text content (OCR):**\n\nonly page`,
    );
    expect(withDescription('', 2, 'A photo', { pdf: true })).toBe(
      `--- page 2 ---\n\n${LABEL} A photo`,
    );
    expect(
      withDescription('layer text of page one', 3, 'A map', { pdf: true }),
    ).toBe(
      `--- page 1 ---\n\nlayer text of page one\n\n--- page 3 ---\n\n${LABEL} A map`,
    );
  });
  it('gives null when the description would not fit', () => {
    const full = 'x'.repeat(MAX_MARKDOWN_CHARS - 10);
    expect(withDescription(full, 1, 'A long description', { pdf: false })).toBe(
      null,
    );
  });

  it('counts content without markers and labels', () => {
    expect(contentChars(three)).toBe(
      'firstpagewordssecondpagewordsfourthpagewords'.length,
    );
    expect(contentChars(`--- page 2 ---\n\n${LABEL} A photo`)).toBe(6);
    expect(contentChars('')).toBe(0);
  });
});

describe('visual pages', () => {
  const longLine = 'a'.repeat(70);
  const shortLine = 'b'.repeat(10);
  it('under 200 characters is visual', () => {
    expect(isVisualPage('a'.repeat(199))).toBe(true);
    expect(isVisualPage('a'.repeat(200))).toBe(false);
    expect(isVisualPage('')).toBe(true);
  });
  it('30% of the characters in short lines is visual, 20% is not', () => {
    // 700 chars in long lines + 300 in short ones.
    const visual = [
      ...Array.from({ length: 10 }, () => longLine),
      ...Array.from({ length: 30 }, () => shortLine),
    ].join('\n');
    // 800 + 200.
    const prose = [
      ...Array.from({ length: 10 }, () => 'a'.repeat(80)),
      ...Array.from({ length: 20 }, () => shortLine),
    ].join('\n');
    expect(isVisualPage(visual)).toBe(true);
    expect(isVisualPage(prose)).toBe(false);
  });
  it('a line of 25 characters with spaces in it is not short', () => {
    const line = 'abcde fghij klmno pqrst uvwxy'; // 25 non-space
    expect(
      isVisualPage(Array.from({ length: 10 }, () => line).join('\n')),
    ).toBe(false);
  });
});

describe('a text layer and the recognised text of the same page', () => {
  const prose =
    'The tenant shall pay the rent on the first day of each month. ';
  it('nothing recognised: the layer stays', () => {
    expect(mergeLayer('layer text', 'sparse', '  ')).toBe('layer text');
  });
  it('a sparse or garbled layer is replaced', () => {
    expect(mergeLayer('x', 'sparse', 'recognised words')).toBe(
      'recognised words',
    );
    expect(mergeLayer('%&$ ((', 'garbled', 'recognised words')).toBe(
      'recognised words',
    );
  });
  it('a good layer stays and gains the words it glued together', () => {
    const layer = `${prose}grundwasseroberflächeansammelndeölphase`;
    const ocr = `${prose}Grundwasseroberfläche ansammelnde Ölphase ab`;
    expect(mergeLayer(layer, 'good', ocr)).toBe(
      `${layer}\n\nAlso recognised on the page: Grundwasseroberfläche ansammelnde Ölphase`,
    );
  });
  it('no extra line when the layer has every word, whatever the case', () => {
    expect(mergeLayer(prose, 'good', prose.toUpperCase())).toBe(prose);
  });
  it('each extra word once, in page order', () => {
    expect(mergeLayer(prose, 'good', `Zebra ${prose} apple zebra`)).toBe(
      `${prose}\n\nAlso recognised on the page: Zebra apple`,
    );
  });
  it('a stamp over a scanned page is replaced by the recognised text', () => {
    const stamp =
      'Received 12 March 2013, registry of the building authority, file 4471 / B, copy two.';
    const ocr = prose.repeat(40);
    expect(stamp.replace(/\s/g, '').length).toBeLessThan(100);
    expect(mergeLayer(stamp, 'good', ocr)).toBe(ocr);
  });
});

describe('the grounded prompt', () => {
  it('ends with the page text, cut at 6000 characters', () => {
    const p = groundedPrompt('x'.repeat(7000));
    expect(p.startsWith(GROUNDED_PROMPT)).toBe(true);
    expect(GROUNDED_PROMPT.endsWith('Recognised text:\n')).toBe(true);
    expect(p.length).toBe(GROUNDED_PROMPT.length + 6000);
    expect(GROUNDED_PROMPT).toContain(
      'Do not state a figure that is not in the recognised text.',
    );
  });
});
