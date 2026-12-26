import { isDeepStrictEqual } from 'node:util';
import { beforeAll, describe, expect, it } from 'vitest';
import { expectSafe } from '../../../apps/web/e2e/helpers-core.js';
import { TPBANK_TMS_TEMPLATE } from '../src/config.js';
import { mailBlocks, textBlocks, type MailBlock } from '../src/mail-blocks.js';
import { readEmlBody } from '../src/read-eml-body.js';
import { loadSamples } from './load-samples.js';

const COLUMNS = Object.values(TPBANK_TMS_TEMPLATE.fields).map(({ column }) => column);
const MAX_CHARS = 200_000;

const tableOf = (...rows: string[][]) =>
  `<table>${rows
    .map((cells) => `<tr>${cells.map((cell) => `<td>${cell}</td>`).join('')}</tr>`)
    .join('')}</table>`;
const FIELD_HEADER = ['ATM ID', 'Step', 'Tower'];
/** `500000` stands for an amount of money, which must never come out. */
const MONEY = tableOf(['DENOM', 'AMT', 'COUNTER'], ['500000', '99', '1']);

const read = (html: string) => mailBlocks(html, COLUMNS);
const showsMoney = (html: string) => JSON.stringify(read(html)).includes('500000');
const textOf = (blocks: readonly MailBlock[]) =>
  blocks.flatMap((block) =>
    block.kind === 'text' ? block.lines : block.kind === 'table' ? block.rows.flat() : [],
  );
/** Compares without printing: a block of a mail must not be in the output of a failed test. */
const expectBlocks = (html: string, blocks: MailBlock[], truncated = false) =>
  expectSafe(isDeepStrictEqual(read(html), { blocks, truncated }), 'the blocks are different');

describe('T02-08 mailBlocks on the 70 sample mails', { timeout: 60_000 }, () => {
  let results: ReturnType<typeof mailBlocks>[];

  beforeAll(async () => {
    results = [];
    for (const { raw } of loadSamples()) {
      results.push(read((await readEmlBody(raw)).html));
    }
  });

  it('shows 106 tables and hides 114', () => {
    const count = (kind: MailBlock['kind']) =>
      results.flatMap(({ blocks }) => blocks).filter((block) => block.kind === kind).length;
    expect([results.length, count('table'), count('hidden_table')]).toEqual([70, 106, 114]);
    expect(results.filter(({ truncated }) => truncated)).toHaveLength(0);
  });

  it.each(['TOTAL CASH', 'DENOM', 'COUNTER', 'Card Name'])('never shows "%s"', (word) => {
    const found = results.filter(({ blocks }) =>
      textOf(blocks).some((text) => text.toLowerCase().includes(word.toLowerCase())),
    );
    expect(found.length).toBe(0);
  });
});

describe('T02-09 what never comes out of a mail', () => {
  it('a money table inside a cell of the table of fields', () => {
    const html = tableOf(FIELD_HEADER, [`1${MONEY}`, 'b', 'c']);
    expectSafe(!showsMoney(html), 'the money table is shown');
    expectBlocks(html, [
      { kind: 'table', rows: [FIELD_HEADER, ['1', 'b', 'c']] },
      { kind: 'hidden_table', row_count: 2 },
    ]);
  });

  it.each([
    [
      'a money table with one known column',
      tableOf(['Step', 'DENOM', 'AMT'], ['1', '500000', '9']),
    ],
    [
      'a money table under a repeated "Status"',
      tableOf(['Status', 'Status', 'Status'], ['1', '500000', '9']),
    ],
    ['a table with only two known columns', tableOf(['Step', 'Tower'], ['500000', '9'])],
    [
      'a <template> header between table and tr',
      `<table><template><tr><td>ATM ID</td><td>Step</td><td>Tower</td></tr></template><tr><td>DENOM</td><td>500000</td><td>99</td></tr></table>`,
    ],
    [
      'a <noscript> header between table and tr',
      `<table><noscript><tr><td>List Events</td></tr></noscript><tr><td>500000</td></tr></table>`,
    ],
    [
      'a <template> header between tr and td',
      `<table><tr><template><td>List Events</td></template></tr><tr><td>500000</td></tr></table>`,
    ],
    [
      'a <noscript> header between tr and td',
      `<table><tr><noscript><td>List Events</td></noscript></tr><tr><td>500000</td></tr></table>`,
    ],
    [
      'a <template> header inside a cell',
      `<table><tr><td><template>List Events</template></td></tr><tr><td>500000</td></tr></table>`,
    ],
  ])('%s', (_name, html) => {
    const { blocks } = read(html);
    expect(blocks.map(({ kind }) => kind)).toEqual(['hidden_table']);
    expectSafe(!showsMoney(html), 'the money table is shown');
  });

  it('scripts, attributes and addresses of links', () => {
    expectBlocks(
      '<head><title>H1</title></head><p onclick="E1">a<script>E2</script><style>E3</style> <img src="x" onerror="E4"><a href="https://example.com/E5">b</a></p><svg><text>E6</text></svg>',
      [{ kind: 'text', lines: ['a b'] }],
    );
  });
});

describe('T02-10 limits', () => {
  it('200 blocks', () => {
    const { blocks, truncated } = read('<p>x</p><table><tr><td>a</td></tr></table>'.repeat(150));
    expect([blocks.length, truncated]).toEqual([200, true]);
  });

  it('200 blocks when the next one is a table of fields or a text', () => {
    const full = '<table><tr><td>a</td></tr></table>'.repeat(200);
    const kindsAfter = (html: string) => {
      const { blocks, truncated } = read(full + html);
      return [blocks.length, blocks.at(-1)?.kind, truncated];
    };
    expect(kindsAfter('')).toEqual([200, 'hidden_table', false]);
    expect(kindsAfter(tableOf(FIELD_HEADER))).toEqual([200, 'hidden_table', true]);
    expect(kindsAfter('<p>x</p>')).toEqual([200, 'hidden_table', true]);
  });

  it('200 rows of one table; what follows is still shown', () => {
    const rows = Array.from({ length: 200 }, () => ['1', '2', '3']);
    const { blocks, truncated } = read(`${tableOf(FIELD_HEADER, ...rows)}<p>after</p>`);
    expect(
      blocks.map((block) => (block.kind === 'table' ? block.rows.length : block.kind)),
    ).toEqual([200, 'text']);
    expect(truncated).toBe(true);
  });

  it('200 000 characters of one line', () => {
    const { blocks, truncated } = read(`<p>${'a'.repeat(MAX_CHARS + 1)}</p>`);
    expect([textOf(blocks).map((line) => line.length), truncated]).toEqual([[MAX_CHARS], true]);
  });

  it('exactly 200 000 characters are not cut; one more block then is', () => {
    const html = `<p>${'a'.repeat(MAX_CHARS)}</p>`;
    expect(read(html).truncated).toBe(false);
    const { blocks, truncated } = read(`${html}${MONEY}<p>b</p>`);
    expect([blocks.map(({ kind }) => kind), truncated]).toEqual([['text', 'hidden_table'], true]);
  });

  it('nothing follows the block that was cut', () => {
    const { blocks, truncated } = read(
      `<p>First</p><p>${'a'.repeat(MAX_CHARS)}</p><p>Last</p>${MONEY}`,
    );
    expect(blocks.map(({ kind }) => kind)).toEqual(['text']);
    expect(textOf(blocks).map((line) => line.length)).toEqual([5, MAX_CHARS - 5]);
    expect(truncated).toBe(true);
  });

  it('the cells of a table count as well', () => {
    const { blocks, truncated } = read(
      `${tableOf(FIELD_HEADER, ['a'.repeat(150_000), 'b'.repeat(150_000), 'c'], ['Last', 'x', 'y'])}<p>Last</p>`,
    );
    expect(textOf(blocks).join('').length).toBe(MAX_CHARS);
    expectSafe(!textOf(blocks).includes('Last'), 'a later row or block is shown');
    expect(truncated).toBe(true);
  });

  it('1 000 000 characters of HTML', () => {
    // Eight characters each, so the cut falls between two tags.
    const { blocks, truncated } = read(`${'<p></p> '.repeat(175_000)}<p>Last</p>`);
    expect([blocks.length, truncated]).toEqual([0, true]);
  });

  it.each([
    ['50 000 nested div', '<div>'.repeat(50_000)],
    ['5 000 nested tables', '<table><tr><td>'.repeat(5_000)],
  ])('%s', (_name, open) => {
    const { blocks, truncated } = read(`<p>First</p>${open}x`);
    expect([blocks[0]?.kind, blocks.length <= 200, truncated]).toEqual(['text', true, true]);
  });
});

describe('small rules of mailBlocks', () => {
  it('joins white space, breaks lines at br and block elements, drops empty lines', () => {
    expectBlocks('a<div> b\n\t c&nbsp;<br><br>d</div>e<p></p><span>f</span>g', [
      { kind: 'text', lines: ['a', 'b c', 'd', 'e', 'fg'] },
    ]);
    expectBlocks(tableOf(FIELD_HEADER, ['a<div>b</div>c<br>d', '', ' e  f ']), [
      { kind: 'table', rows: [FIELD_HEADER, ['a\nb\nc\nd', '', 'e f']] },
    ]);
  });

  it('compares column names without case and extra spaces; "Status" is allowed', () => {
    const header = ['atm  id', 'STEP', 'Status', ''];
    expectBlocks(tableOf(header), [{ kind: 'table', rows: [['atm id', 'STEP', 'Status', '']] }]);
  });

  it('keeps the order: text, table, tables nested in it, text; no block for a table without rows', () => {
    expectBlocks(
      `before${tableOf([`List Events${tableOf(['x'])}${tableOf(FIELD_HEADER)}`])}<table></table>after`,
      [
        { kind: 'text', lines: ['before'] },
        { kind: 'table', rows: [['List Events']] },
        { kind: 'hidden_table', row_count: 1 },
        { kind: 'table', rows: [FIELD_HEADER] },
        { kind: 'text', lines: ['after'] },
      ],
    );
  });
});

describe('T02-14 textBlocks', () => {
  it('gives one block with every line', () => {
    expectSafe(
      isDeepStrictEqual(textBlocks('Dear  all\r\n\r\n line 2 \nline 3'), {
        blocks: [{ kind: 'text', lines: ['Dear all', 'line 2', 'line 3'] }],
        truncated: false,
      }),
      'the lines are different',
    );
  });

  it('gives no block for an empty text', () => {
    expect(textBlocks(' \r\n ')).toEqual({ blocks: [], truncated: false });
  });

  it('T02-10 cuts at 200 000 characters', () => {
    const { blocks, truncated } = textBlocks('a'.repeat(MAX_CHARS + 1));
    expect([textOf(blocks).map((line) => line.length), truncated]).toEqual([[MAX_CHARS], true]);
    expect(textBlocks('a'.repeat(MAX_CHARS)).truncated).toBe(false);
  });
});
