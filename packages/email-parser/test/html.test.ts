import { describe, expect, it } from 'vitest';
import { cellLines, documentLines, extractTables } from '../src/html.js';

describe('html utilities', () => {
  describe('cellLines', () => {
    it('splits CRLF/CR/LF, trims spaces and nbsp, and drops empty lines', () => {
      expect(cellLines('  \u00a0Line 1 \u00a0 \r\n\r\n\tLine 2\r\u00a0\n  Line 3  ')).toEqual([
        'Line 1',
        'Line 2',
        'Line 3',
      ]);
    });

    it('returns empty array for whitespace-only input', () => {
      expect(cellLines(' \t\r\n\u00a0 ')).toEqual([]);
    });
  });

  describe('extractTables', () => {
    it('extracts cells with <br>, <p>, entities, and &nbsp;', () => {
      const html = '<table><tr><td>&nbsp;A<br>B</td><td><p>x</p><p>y</p></td></tr></table>';
      const result = extractTables(html).map((t) => t.map((r) => r.map(cellLines)));
      expect(result).toEqual([
        [
          [
            ['A', 'B'],
            ['x', 'y'],
          ],
        ],
      ]);
    });

    it('handles nested tables by attributing rows only to their nearest table', () => {
      const html =
        '<table><tr><td><table><tr><td>c</td></tr></table></td></tr><tr><td>d</td></tr></table>';
      const tables = extractTables(html);
      expect(tables).toHaveLength(2);
      expect(tables[0]).toHaveLength(2);
      expect(tables[0]?.[1]?.map((cell) => cell.trim())).toEqual(['d']);
      expect(tables[1]).toEqual([['c']]);
    });

    it('extracts rows from thead, tbody, tfoot and both th and td cells', () => {
      const html = [
        '<table>',
        '<thead><tr><th>Col 1</th><th>Col 2</th></tr></thead>',
        '<tbody><tr><td><div>Val 1a</div><div>Val 1b</div></td><td>Val &amp; 2</td></tr></tbody>',
        '<tfoot><tr><td>Foot 1</td><td>Foot 2</td></tr></tfoot>',
        '</table>',
      ].join('');

      const tables = extractTables(html);
      expect(tables).toHaveLength(1);
      expect(tables[0]?.map((r) => r.map(cellLines))).toEqual([
        [['Col 1'], ['Col 2']],
        [['Val 1a', 'Val 1b'], ['Val & 2']],
        [['Foot 1'], ['Foot 2']],
      ]);
    });

    it('returns empty array when html has no tables', () => {
      expect(extractTables('')).toEqual([]);
      expect(extractTables('<p>No table here</p>')).toEqual([]);
    });
  });

  describe('documentLines', () => {
    it('strips style and script blocks, converts breaks/blocks to newlines, and decodes entities', () => {
      const html = '<style>p{}</style><p>Dear A</p><p>Máy &amp; B</p>';
      expect(documentLines(html)).toEqual(['Dear A', 'Máy & B']);
    });

    it('handles script tags, br, div, tr, and nbsp', () => {
      const html =
        '<script>alert("x")</script><div>&nbsp;Line 1<br/>Line 2</div><table><tr><td>Row 1</td></tr><tr><td>Row 2</td></tr></table>';
      expect(documentLines(html)).toEqual(['Line 1', 'Line 2', 'Row 1', 'Row 2']);
    });

    it.each([
      ['a table right after a line', 'Intro<table><tr><td>A</td><td>B</td></tr></table>', 'Intro'],
      [
        'a mail that starts with a table',
        '<TABLE id="x"><tr><TH>A</TH><td>B</td></tr></TABLE>',
        'A',
      ],
      ['a mail inside a layout table', '<table><tr><td>Intro</td><td>B</td></tr></table>', 'Intro'],
    ])('does not join the cells of a table to the first line: %s', (_name, html, first) => {
      expect(documentLines(html)[0]).toBe(first);
    });

    it('returns empty array for empty html', () => {
      expect(documentLines('')).toEqual([]);
    });
  });
});
