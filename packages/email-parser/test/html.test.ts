import { isDeepStrictEqual } from 'node:util';
import { describe, expect, it } from 'vitest';
import { expectSafe } from '../../../apps/web/e2e/helpers-core.js';
import { cellLines, extractTables, visibleLines } from '../src/html.js';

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
      const html =
        '<table><tr></tr><tr><td>&nbsp;A<br>B</td><td><p>x</p><p>y</p></td></tr></table>';
      const result = extractTables(html).map((t) => t.map((r) => r.map(cellLines)));
      expect(result).toEqual([
        [
          [],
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
    ])('sees nothing in <%s>, at each place', (tag) => {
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
        {
          place: 'between tr and td, below the header',
          html: `<table>${rows}<tr>${hide('<td>List Events</td>')}</tr></table>`,
          tables: [[...cells, []]],
        },
        {
          place: 'in a cell below the header',
          html: `<table>${rows}<tr><td>${hide('List Events')}</td></tr></table>`,
          tables: [[...cells, [[]]]],
        },
      ];
      const wrong = places
        .filter(({ html, tables }) => !isDeepStrictEqual(cellsOf(html), tables))
        .map(({ place }) => place);
      expect(wrong).toEqual([]);
    });

    it('a table in a cell breaks the line at its place; tables keep the order of the mail', () => {
      // The first row is a header, which has no lines.
      const tableOf = (cell: string) => `<table><tr></tr><tr><td>${cell}</td></tr></table>`;
      const nested = tableOf(`2${tableOf('3')}`);
      const html = `<div>${tableOf(`Line A${nested}Line B${tableOf('4')}`)}</div>${tableOf('5')}`;
      expectSafe(
        isDeepStrictEqual(cellsOf(html), [
          [[], [['Line A', 'Line B']]],
          [[], [['2']]],
          [[], [['3']]],
          [[], [['4']]],
          [[], [['5']]],
        ]),
        'the tables are different',
      );
    });

    it('a header is one line, with a space where a reader sees a new line', () => {
      const cells = ['&nbsp;A<br>B', 'Li<hr>st', 'x<table><tr><td>1</td></tr></table>y', ''];
      const row = cells.map((cell) => `<td>${cell}</td>`).join('');
      expectSafe(
        isDeepStrictEqual(extractTables(`<table><tr>${row}</tr></table>`)[0], [
          ['A B', 'Li st', 'x y', ''],
        ]),
        'the header is different',
      );
    });

    it('finds a table below 50 000 levels of nested HTML', () => {
      expect(extractTables(`${'<div>'.repeat(50_000)}<table></table>`).length).toBe(1);
    });
  });

  describe('visibleLines', () => {
    const expectLines = (html: string, outside: string[], inTable: string[] = []) => {
      const lines = visibleLines(html);
      const textsOf = (isInTable: boolean) =>
        lines.filter((line) => line.isInTable === isInTable).map(({ text }) => text);
      expectSafe(isDeepStrictEqual(textsOf(false), outside), 'the lines outside tables differ');
      expectSafe(isDeepStrictEqual(textsOf(true), inTable), 'the lines in tables differ');
    };

    it('skips style and script, breaks lines after p and div and at br, decodes entities', () => {
      expectLines('<style>p{}</style><p>Dear A</p><p>Máy &amp; B</p>', ['Dear A', 'Máy & B']);
      expectLines(
        '<script>alert("x")</script><div>&nbsp;Line 1<br/>Line 2</div>Line 3<br>Line 4\r\nLine 5',
        ['Line 1', 'Line 2', 'Line 3', 'Line 4', 'Line 5'],
      );
      expectLines('a<b>b</b><span>c</span><!-- > d -->e', ['abce']);
      expectLines('', []);
    });

    it.each(['head', 'title', 'noscript', 'template', 'object', 'svg'])('skips <%s>', (tag) => {
      expectLines(`<${tag}>Hidden</${tag}><p>Line <${tag}>x</${tag}>1</p>`, ['Line 1']);
    });

    it.each<[string, string, string[], string[]]>([
      ['a table after a text', 'a<table><tr><td>1</td></tr></table>b', ['a', 'b'], ['1']],
      ['cells', '<table><tr><th>1</th><td>2</td></tr></table>', [], ['1', '2']],
      [
        'cells without a closing tag',
        '<table><tr><td>1<td>2<tr><th>3</table>a',
        ['a'],
        ['1', '2', '3'],
      ],
      // The parser puts such a <th> inside the <td>.
      ['<th> after an open <td>', '<table><tr><td>1<th>2</table>', [], ['1', '2']],
      [
        'a table in a table',
        '<table><tr><td>1<table><tr><td>2</td></tr></table>3</td></tr></table>a',
        ['a'],
        ['1', '2', '3'],
      ],
      [
        'text of a table outside its cells',
        '<table>1<tr>2<td>3</td></tr></table>',
        [],
        ['1', '2', '3'],
      ],
      ['cells outside any table', 'a<td>b</td><tr>c</tr>d', ['a', 'b', 'c', 'd'], []],
    ])('tables, rows and cells break the line: %s', (_name, html, outside, inTable) => {
      expectLines(html, outside, inTable);
    });

    it('reads 50 000 levels of nested HTML', () => {
      expectLines(`${'<div>'.repeat(50_000)}a`, ['a']);
    });
  });
});
