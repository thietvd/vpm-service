import { isDeepStrictEqual } from 'node:util';
import { beforeAll, describe, expect, it } from 'vitest';
import { expectSafe } from '../../../apps/web/e2e/helpers-core.js';
import { TPBANK_TMS_TEMPLATE } from '../src/config.js';
import { LINE_BREAKING, SKIPPED } from '../src/html-tree.js';
import { mailBlocks, textBlocks, type MailBlock } from '../src/mail-blocks.js';
import { readEmlBody } from '../src/read-eml-body.js';
import { parseTableFields } from '../src/table-fields.js';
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
/** One line whose start, middle and end differ, so a wrong part of it cannot pass as the right one. */
const markedText = (length: number) => {
  const half = Math.floor(length / 2);
  return `START${'a'.repeat(half - 5)}MIDDLE${'b'.repeat(length - half - 9)}END`;
};
const LIMITS = { blocks: 200, rows: 200, chars: MAX_CHARS, depth: 200, input: 1_000_000 };
const readCut = (html: string) => mailBlocks(html, COLUMNS, undefined, true);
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
    const cut = results.filter(({ truncated }) => truncated).length;
    expect([results.length, count('table'), count('hidden_table'), cut]).toEqual([70, 106, 114, 0]);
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
    expect(COLUMNS.length).toBe(9);
    const cells = COLUMNS.map((_column, i) => `value ${i}`);
    const html = tableOf(
      COLUMNS,
      cells.map((cell, i) => (COLUMNS[i] === 'Problem' ? `${cell}${MONEY}` : cell)),
    );
    expectSafe(!showsMoney(html), 'the money table is shown');
    expectBlocks(html, [
      { kind: 'table', rows: [COLUMNS, cells] },
      { kind: 'hidden_table', row_count: 2 },
    ]);
  });

  it.each([
    ['List Events, 5 levels', ['List Events'], 5],
    ['three known columns, 5 levels', FIELD_HEADER, 5],
    ['List Events, the default levels', ['List Events'], undefined],
    ['three known columns, the default levels', FIELD_HEADER, undefined],
  ])('a money table whose unknown column is nested too deeply: %s', (_name, names, depth) => {
    const levels = (depth ?? 200) + 1;
    const deep = `${'<div>'.repeat(levels)}DENOM${'</div>'.repeat(levels)}`;
    const html = `<p>First</p>${tableOf([...names, deep], ['500000', '500000', '500000', '500000'])}<p>Last</p>`;
    const { blocks, truncated } =
      depth === undefined ? read(html) : mailBlocks(html, COLUMNS, { ...LIMITS, depth });
    expectSafe(!JSON.stringify(blocks).includes('500000'), 'the money is shown');
    expect(blocks.map(({ kind }) => kind)).toEqual(['text', 'hidden_table']);
    expectSafe(isDeepStrictEqual(textOf(blocks), ['First']), 'something after the cut is shown');
    expect(truncated).toBe(true);
  });

  describe('a table whose first row was cut', () => {
    const html = [
      '<p>First</p><table class="a"><tr id="b"><td class="c">List Events</td>',
      '<td class="d"><div class="e">DE<br class="f">NOM</div></td></tr>',
      '<tr class="g"><td>500000</td></tr></table>',
    ].join('');
    // The first row has certainly ended only when the next one begins.
    const secondRow = html.indexOf('<tr class="g">') + '<tr class="g">'.length;

    it.each([
      [
        'more HTML than the limit',
        (cut: number) => mailBlocks(html, COLUMNS, { ...LIMITS, input: cut }),
      ],
      ['a file that was cut', (cut: number) => readCut(html.slice(0, cut))],
    ])('is hidden, wherever the cut falls: %s', (_name, blocksAt) => {
      const kinds = new Set<string>();
      for (let cut = 0; cut < html.length; cut += 1) {
        const { blocks, truncated } = blocksAt(cut);
        const last = blocks.at(-1)?.kind;
        expectSafe(last !== 'table', 'the table is shown');
        expectSafe(truncated, 'the cut is not marked');
        if (cut >= secondRow) {
          expectSafe(last === 'hidden_table', 'the table is missing');
        }
        kinds.add(last ?? 'none');
      }
      expect([...kinds]).toEqual(['none', 'text', 'hidden_table']);
    });

    it('is hidden as well when the cut falls in a table nested in that row', () => {
      const nested = `<table><tr><td>List Events<table><tr><td>List Events</td></tr><tr><td>x</td></tr>`;
      const { blocks } = readCut(nested);
      expect(blocks.map(({ kind }) => kind)).toEqual(['hidden_table', 'table']);
    });

    it.each<[string, string, (string | number)[]]>([
      [
        'the third row was cut',
        '<table><tr><td>List Events</td></tr><tr><td>1</td></tr><tr><td class="x',
        [3],
      ],
      [
        'the second row was cut',
        '<table><tr><td>List Events</td></tr><tr><td>1</td><td class="x',
        [2],
      ],
      [
        'it ended before the one that was cut',
        '<table><tr><td>List Events</td></tr></table><table><tr><td>List Events</td><td class="x',
        [1, 'hidden_table'],
      ],
      ['it ended before the cut', '<table><tr><td>List Events</td></tr></table><p class="x', [1]],
    ])('is still shown when %s', (_name, cutHtml, expected) => {
      const { blocks } = readCut(cutHtml);
      expect(
        blocks.map((block) => (block.kind === 'table' ? block.rows.length : block.kind)),
      ).toEqual(expected);
    });

    it('is still shown when nothing was cut and the tags are only not closed', () => {
      expect(read('<table><tr><td>List Events').blocks.map(({ kind }) => kind)).toEqual(['table']);
    });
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

  it('a table inside an element that a reader does not see', () => {
    expectBlocks(`<template>${tableOf(['List Events'], ['500000'])}</template>`, []);
  });

  it('scripts, attributes and addresses of links', () => {
    expectBlocks(
      '<head><title>H1</title></head><p onclick="E1">a<script>E2</script><style>E3</style> <img src="x" onerror="E4"><a href="https://example.com/E5">b</a></p><svg><text>E6</text></svg>',
      [{ kind: 'text', lines: ['a b'] }],
    );
  });
});

describe('a table that the analysis reads is never hidden', () => {
  // Every element with a rule of its own, and two without one.
  const TAGS = [...LINE_BREAKING, ...SKIPPED, 'br', 'table', 'b', 'span'];
  /** Ways to put an element in or around the header `name`, which the first cell of a table has. */
  const PLACES: Record<string, (name: string, tag: string) => string> = {
    'around the name': (name, tag) => `<tr><td><${tag}>${name}</${tag}></td>`,
    'around a part of a word': (name, tag) =>
      `<tr><td>${name.slice(0, 2)}<${tag}>${name.slice(2)}</${tag}></td>`,
    'alone in a word': (name, tag) =>
      `<tr><td>${name.slice(0, 2)}<${tag}></${tag}>${name.slice(2)}</td>`,
    'not closed in a word': (name, tag) =>
      `<tr><td>${name.slice(0, 2)}<${tag}>${name.slice(2)}</td>`,
    'instead of a space': (name, tag) => `<tr><td>${name.replace(' ', `<${tag}></${tag}>`)}</td>`,
    'with a text after the name': (name, tag) => `<tr><td>${name}<${tag}>AMT</${tag}></td>`,
    'around another cell': (name, tag) => `<tr><td>${name}</td><${tag}><td>AMT</td></${tag}>`,
    'around another row in the row': (name, tag) =>
      `<tr><td>${name}</td><${tag}><tr><td>AMT</td></tr></${tag}>`,
    'around a row before it': (name, tag) =>
      `<${tag}><tr><td>AMT</td></tr></${tag}><tr><td>${name}</td>`,
  };
  const cellsOf = (names: readonly string[]) => names.map((name) => `<td>${name}</td>`).join('');
  const values = `<tr>${cellsOf(COLUMNS.map(() => 'x'))}</tr>`;
  const fieldTable = `<table><tr>${cellsOf(COLUMNS)}</tr>${values}</table>`;

  it.each(Object.entries(PLACES))('%s', (_place, headerOf) => {
    const hidden: string[] = [];
    let accepted = 0;
    for (const tag of TAGS) {
      const [first, ...others] = COLUMNS as [string, ...string[]];
      const events = `<table>${headerOf('List Events', tag)}</tr><tr><td>x</td></tr></table>`;
      const fields = `<table>${headerOf(first, tag)}${cellsOf(others)}</tr>${values}</table>`;
      for (const html of [fieldTable + events, fields]) {
        const { hasFieldTable, eventsCount } = parseTableFields(html, TPBANK_TMS_TEMPLATE.fields);
        const read_ = Number(hasFieldTable) + eventsCount;
        const shown = read(html).blocks.filter(({ kind }) => kind === 'table').length;
        accepted += read_;
        if (shown < read_) {
          hidden.push(tag);
        }
      }
    }
    expect(hidden).toEqual([]);
    // The normal table of fields is always read, so this is not a test of nothing.
    expect(accepted).toBeGreaterThanOrEqual(TAGS.length);
  });

  it('with two columns of the template that differ only by their spaces', () => {
    type Key = keyof typeof TPBANK_TMS_TEMPLATE.fields;
    const keys = Object.keys(TPBANK_TMS_TEMPLATE.fields) as Key[];
    const tableWith = (names: string[]) =>
      `<table><tr>${cellsOf(names)}</tr>${values.replace('x', '500000')}</table>`;
    const wrong: string[] = [];
    let compared = 0;
    for (const [i, kept] of keys.entries()) {
      for (const changed of keys.slice(i + 1)) {
        for (const space of ['  ', '\t', '\u00a0']) {
          const { fields } = structuredClone(TPBANK_TMS_TEMPLATE);
          fields[kept].column = 'TWO WORDS';
          const headerWith = (other: string) =>
            tableWith(keys.map((key) => (key === changed ? other : fields[key].column)));
          const isRead = (html: string) => parseTableFields(html, fields).hasFieldTable;
          const isShownTable = (html: string) =>
            mailBlocks(
              html,
              keys.map((key) => fields[key].column),
            ).blocks.some(({ kind }) => kind === 'table');

          fields[changed].column = `TWO${space}WORD`;
          const unique = headerWith('TWO WORD');
          const isUniqueRead = isRead(unique) && isShownTable(unique);
          fields[changed].column = `TWO${space}WORDS`;
          const strange = headerWith('DENOM');
          if (!isUniqueRead || isRead(strange) || isShownTable(strange)) {
            wrong.push(`${kept}, ${changed}, ${JSON.stringify(space)}`);
          }
          compared += 1;
        }
      }
    }
    expect(compared).toBe(108);
    expect(wrong).toEqual([]);
  });
});

describe('T02-10 limits', () => {
  it('the third argument has the limits', () => {
    expectSafe(
      isDeepStrictEqual(mailBlocks('<p>ABCDE</p>', COLUMNS, { ...LIMITS, chars: 3 }), {
        blocks: [{ kind: 'text', lines: ['ABC'] }],
        truncated: true,
      }),
      'the text is not cut after three characters',
    );
  });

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

  it('the first 200 000 characters of one line', () => {
    const line = markedText(MAX_CHARS + 1);
    expectBlocks(`<p>${line}</p>`, [{ kind: 'text', lines: [line.slice(0, MAX_CHARS)] }], true);
  });

  it('nothing follows the block that was cut', () => {
    const line = markedText(MAX_CHARS);
    expectBlocks(
      `<p>First</p><p>${line}</p><p>Last</p>${MONEY}`,
      [{ kind: 'text', lines: ['First', line.slice(0, MAX_CHARS - 5)] }],
      true,
    );
  });

  it('the cells of a table count as well', () => {
    const [first, second] = [markedText(150_000), markedText(150_000)];
    const kept = MAX_CHARS - FIELD_HEADER.join('').length - first.length;
    expectBlocks(
      `${tableOf(FIELD_HEADER, [first, second, 'c'], ['Last', 'x', 'y'])}<p>Last</p>`,
      [{ kind: 'table', rows: [FIELD_HEADER, [first, second.slice(0, kept), '']] }],
      true,
    );
  });

  describe('exactly the limit of 200 000 characters', () => {
    const line = markedText(MAX_CHARS);
    const text: MailBlock = { kind: 'text', lines: [line] };

    it('are whole when nothing follows', () => {
      expectBlocks(`<p>${line}</p><p> </p><table></table>`, [text]);
    });

    it.each([
      ['a text', '<p>b</p>'],
      ['a table of fields', tableOf(FIELD_HEADER)],
      ['a table without any text', tableOf([''])],
      ['a hidden table', MONEY],
      ['a table nested in one without rows', `<table>${MONEY}</table>`],
    ])('are cut when %s follows', (_name, html) => {
      expectBlocks(`<p>${line}</p>${html}`, [text], true);
    });

    const last = line.slice(FIELD_HEADER.join('').length);
    const table = (...cells: string[]): MailBlock => ({
      kind: 'table',
      rows: [FIELD_HEADER, [last, ...cells]],
    });

    it('in a table are whole when its row ends there', () => {
      expectBlocks(tableOf(FIELD_HEADER, [last, '', '']), [table('', '')]);
    });

    it.each([
      ['another row', tableOf(FIELD_HEADER, [last], ['', ''])],
      ['a nested table', tableOf(FIELD_HEADER, [`${last}${MONEY}`])],
      ['a hidden table', `${tableOf(FIELD_HEADER, [last])}${MONEY}`],
    ])('in a table are cut when %s follows', (_name, html) => {
      expectBlocks(html, [table()], true);
    });
  });

  it('1 000 000 characters of HTML', () => {
    // Eight characters each, so the cut falls between two tags.
    const whole = '<p></p> '.repeat(125_000);
    const resultOf = (html: string) => {
      const { blocks, truncated } = read(html);
      return [blocks.length, truncated];
    };
    expect(resultOf(whole)).toEqual([0, false]);
    expect(resultOf(`${whole}x`)).toEqual([0, true]);
  });

  it('200 levels of nested HTML', () => {
    expect(read(`${'<div>'.repeat(200)}x`).truncated).toBe(false);
    expect(read(`${'<div>'.repeat(201)}x`).truncated).toBe(true);
  });

  it.each([
    ['50 000 nested div', '<div>'.repeat(50_000)],
    ['5 000 nested tables', '<table><tr><td>'.repeat(5_000)],
  ])('%s', (_name, open) => {
    const { blocks, truncated } = read(`<p>First</p>${open}x`);
    expect([blocks[0]?.kind, blocks.length <= 200, truncated]).toEqual(['text', true, true]);
  });

  it('closing tags that match nothing do not take the processor', () => {
    const html = '<b>'.repeat(125_000) + '</i>'.repeat(125_000);
    const start = performance.now();
    const { truncated } = read(html);
    expect(performance.now() - start).toBeLessThan(2_000);
    expect(truncated).toBe(true);
  });

  it('a text, a tag and an entity across two of the pieces that are parsed', () => {
    // The pieces have 16 384 characters; each case puts the cut at another place.
    for (let shift = 0; shift < 20; shift += 1) {
      const before = 'a'.repeat(16_384 - 14 + shift);
      expectBlocks(`${before}b &amp; c<br>d<p>e</p>`, [
        { kind: 'text', lines: [`${before}b & c`, 'd', 'e'] },
      ]);
    }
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

  it('a table in a cell breaks the line at its place', () => {
    expectBlocks(tableOf(FIELD_HEADER, [`0090${MONEY}0001`, 'b', 'c']), [
      { kind: 'table', rows: [FIELD_HEADER, ['0090\n0001', 'b', 'c']] },
      { kind: 'hidden_table', row_count: 2 },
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
    const { blocks, truncated } = textBlocks(' \r\n ');
    expect([blocks.length, truncated]).toEqual([0, false]);
  });

  it('T02-10 keeps the first 200 000 characters', () => {
    const line = markedText(MAX_CHARS + 1);
    const kept = { kind: 'text', lines: [line.slice(0, MAX_CHARS)] };
    expectSafe(
      isDeepStrictEqual(textBlocks(line), { blocks: [kept], truncated: true }),
      'the text is not the start of the mail',
    );
    expect(textBlocks(line.slice(0, MAX_CHARS)).truncated).toBe(false);
  });
});
