import { isDeepStrictEqual } from 'node:util';
import { describe, expect, it } from 'vitest';
import { expectSafe } from '../../../apps/web/e2e/helpers-core.js';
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

    const cellsOf = (html: string) =>
      extractTables(html).map((table) => table.map((row) => row.map(cellLines)));

    it.each([
      'style',
      'script',
      'head',
      'title',
      'noscript',
      'template',
      'iframe',
      'object',
      'svg',
      'math',
    ])('sees nothing in <%s>, at each of the four places', (tag) => {
      const hide = (html: string) => `<${tag}>${html}</${tag}>`;
      // `500000` stands for an amount of money.
      const rows = '<tr><td>DENOM</td></tr><tr><td>500000</td></tr>';
      const cells = [[['DENOM']], [['500000']]];
      const places: { place: string; html: string; tables: string[][][][] }[] = [
        {
          place: 'around a table',
          html: `${hide(`<table>${rows}</table>`)}<table></table>`,
          tables: [[]],
        },
        {
          place: 'between table and tr',
          html: `<table>${hide('<tr><td>List Events</td></tr>')}${rows}</table>`,
          tables: [cells],
        },
        {
          place: 'between tr and td',
          html: `<table><tr>${hide('<td>List Events</td>')}</tr>${rows}</table>`,
          tables: [[[], ...cells]],
        },
        {
          place: 'in a cell',
          html: `<table><tr><td>${hide('List Events')}</td></tr>${rows}</table>`,
          tables: [[[[]], ...cells]],
        },
      ];
      const wrong = places
        .filter(({ html, tables }) => !isDeepStrictEqual(cellsOf(html), tables))
        .map(({ place }) => place);
      expect(wrong).toEqual([]);
    });

    it('a table in a cell breaks the line at its place; tables keep the order of the mail', () => {
      const tableOf = (cell: string) => `<table><tr><td>${cell}</td></tr></table>`;
      const nested = tableOf(`2${tableOf('3')}`);
      const html = `<div>${tableOf(`Line A${nested}Line B${tableOf('4')}`)}</div>${tableOf('5')}`;
      expectSafe(
        isDeepStrictEqual(cellsOf(html), [
          [[['Line A', 'Line B']]],
          [[['2']]],
          [[['3']]],
          [[['4']]],
          [[['5']]],
        ]),
        'the tables are different',
      );
    });

    it('finds a table below 50 000 levels of nested HTML', () => {
      expect(extractTables(`${'<div>'.repeat(50_000)}<table></table>`).length).toBe(1);
    });
  });

  describe('documentLines', () => {
    const expectLines = (html: string, lines: string[]) =>
      expectSafe(isDeepStrictEqual(documentLines(html), lines), 'the lines are different');

    it('strips style and script blocks, converts breaks/blocks to newlines, and decodes entities', () => {
      expectLines('<style>p{}</style><p>Dear A</p><p>Máy &amp; B</p>', ['Dear A', 'Máy & B']);
    });

    it('handles script tags, br, div, tr, and nbsp', () => {
      expectLines(
        '<script>alert("x")</script><div>&nbsp;Line 1<br/>Line 2</div><table><tr><td>Row 1</td></tr><tr><td>Row 2</td></tr></table>',
        ['Line 1', 'Line 2', 'Row 1', 'Row 2'],
      );
    });

    it.each<[string, string, string[]]>([
      [
        'a table right after a line',
        'Intro<table><tr><td>A</td><td>B</td></tr></table>',
        ['Intro', 'A', 'B'],
      ],
      [
        'a mail that starts with a table',
        '<TABLE id="x"><tr><TH>A</TH><td>B</td></tr></TABLE>',
        ['A', 'B'],
      ],
      [
        'a mail inside a layout table',
        '<table><tr><td>Intro</td><td>B</td></tr></table>',
        ['Intro', 'B'],
      ],
    ])('does not join the cells of a table to the first line: %s', (_name, html, lines) => {
      expectLines(html, lines);
    });

    it('returns empty array for empty html', () => {
      expectLines('', []);
    });
  });
});
