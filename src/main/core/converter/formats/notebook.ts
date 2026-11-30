/** Notebook outputs and attachments can hold arbitrary binary data. Only read cell source. */
export function notebookToMarkdown(text: string): string | null {
  const notebook = JSON.parse(text.replace(/^\uFEFF/, ''));
  const cells: unknown[] | undefined = Array.isArray(notebook?.cells)
    ? notebook.cells
    : notebook?.worksheets?.flatMap(
        (sheet: { cells?: unknown[] } | null) => sheet?.cells ?? [],
      );
  if (!Array.isArray(cells)) throw new Error('Notebook has no cells');

  const blocks: string[] = [];
  for (const cell of cells) {
    if (!cell || typeof cell !== 'object' || !('cell_type' in cell)) continue;
    const code = cell.cell_type === 'code';
    if (!code && cell.cell_type !== 'markdown') continue;
    const input =
      'source' in cell ? cell.source : code && 'input' in cell && cell.input;
    const source =
      Array.isArray(input) && input.every((s) => typeof s === 'string')
        ? input.join('')
        : input;
    if (typeof source !== 'string' || !source.trim()) continue;
    const body = source.replace(/\r\n?/g, '\n').replace(/\n+$/, '');
    blocks.push(code ? body.replace(/^/gm, '    ') : body);
  }
  return blocks.length ? blocks.join('\n\n') : null;
}
