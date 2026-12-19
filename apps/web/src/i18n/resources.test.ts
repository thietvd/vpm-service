import { describe, expect, it } from 'vitest';
import { expectSafe } from '../../e2e/helpers-core';
import demoEn from '../mock/ui/en.json';
import photoEn from '../mock/ui/photo.en.json';
import photoVi from '../mock/ui/photo.vi.json';
import demoVi from '../mock/ui/vi.json';

const viModules = import.meta.glob<{ default: unknown }>('./vi/*.json', { eager: true });
const enModules = import.meta.glob<{ default: unknown }>('./en/*.json', { eager: true });

const INTERPOLATION_RE = /\{\{\s*([^}]+?)\s*\}\}/g;

function extractNamespaceMap(modules: Record<string, { default: unknown }>): Map<string, unknown> {
  const out = new Map<string, unknown>();
  for (const [filePath, mod] of Object.entries(modules)) {
    const match = /\/([^/]+)\.json$/.exec(filePath);
    const ns = match?.[1];
    if (ns) {
      out.set(ns, mod.default);
    }
  }
  return out;
}

function extractPlaceholders(value: string): string[] {
  const matches: string[] = [];
  for (const m of value.matchAll(INTERPOLATION_RE)) {
    const raw = m[1];
    if (raw) {
      matches.push(raw.trim().replace(/\s*,\s*/g, ', '));
    }
  }
  return matches.sort();
}

function flattenJson(obj: unknown, prefix = ''): Map<string, string> {
  const out = new Map<string, string>();
  if (typeof obj !== 'object' || obj === null || Array.isArray(obj)) {
    throw new Error(`Expected plain object at "${prefix || '<root>'}"`);
  }
  for (const [key, val] of Object.entries(obj)) {
    const fullKey = prefix ? `${prefix}.${key}` : key;
    if (typeof val === 'string') {
      out.set(fullKey, val);
    } else if (typeof val === 'object' && val !== null && !Array.isArray(val)) {
      for (const [k, v] of flattenJson(val, fullKey)) {
        out.set(k, v);
      }
    } else {
      throw new Error(`Unsupported value type at "${fullKey}"`);
    }
  }
  return out;
}

function compareLocaleObjects(
  label: string,
  viObj: unknown,
  enObj: unknown,
): { viMap: Map<string, string>; enMap: Map<string, string> } {
  const viMap = flattenJson(viObj);
  const enMap = flattenJson(enObj);

  const viKeys = [...viMap.keys()].sort();
  const enKeys = [...enMap.keys()].sort();
  expectSafe(
    enKeys.length === viKeys.length && enKeys.every((key, i) => key === viKeys[i]),
    `${label}: EN keys must match VI keys exactly`,
  );

  for (const key of viKeys) {
    const viVal = viMap.get(key) ?? '';
    const enVal = enMap.get(key) ?? '';
    expect(viVal.trim().length, `${label} [vi] "${key}" must be non-empty`).toBeGreaterThan(0);
    expect(enVal.trim().length, `${label} [en] "${key}" must be non-empty`).toBeGreaterThan(0);

    const viVars = extractPlaceholders(viVal);
    const enVars = extractPlaceholders(enVal);
    expectSafe(
      enVars.length === viVars.length && enVars.every((v, i) => v === viVars[i]),
      `${label} "${key}" interpolation variables mismatch`,
    );
  }

  return { viMap, enMap };
}

describe('i18n JSON resources parity (vi vs en)', () => {
  const viMap = extractNamespaceMap(viModules);
  const enMap = extractNamespaceMap(enModules);

  it('has matching namespace files between i18n/vi and i18n/en', () => {
    const viNamespaces = [...viMap.keys()].sort();
    const enNamespaces = [...enMap.keys()].sort();

    expect(viNamespaces.length).toBeGreaterThan(0);
    expect(enNamespaces).toEqual(viNamespaces);
  });

  it('matches key tree, non-empty strings, and interpolation variables for every namespace', () => {
    for (const [ns, viJson] of viMap.entries()) {
      expect(enMap.has(ns), `Missing EN namespace "${ns}"`).toBe(true);
      compareLocaleObjects(`i18n/${ns}.json`, viJson, enMap.get(ns));
    }
  });

  it('matches key tree, non-empty strings, and interpolation variables for mock/ui demo files', () => {
    compareLocaleObjects('mock/ui/demo', demoVi, demoEn);
    compareLocaleObjects('mock/ui/photo', photoVi, photoEn);
  });

  it('catches missing key or renamed interpolation variable in parity check', () => {
    const sampleVi = { greeting: 'Xin chào {{name}}', count: 'Tổng {{total}}' };
    const missingKeyEn = { greeting: 'Hello {{name}}' };
    expect(() => compareLocaleObjects('missing-key', sampleVi, missingKeyEn)).toThrow();

    const wrongVarEn = { greeting: 'Hello {{user}}', count: 'Total {{total}}' };
    expect(() => compareLocaleObjects('wrong-var', sampleVi, wrongVarEn)).toThrow();

    const dottedVi = { info: '{{user.name}} ({{user.name}})' };
    const dottedWrongCountEn = { info: '{{user.name}}' };
    expect(() => compareLocaleObjects('dotted-count', dottedVi, dottedWrongCountEn)).toThrow();

    const dottedWrongNameEn = { info: '{{user.id}} ({{user.id}})' };
    expect(() => compareLocaleObjects('dotted-name', dottedVi, dottedWrongNameEn)).toThrow();

    const formattedVi = { price: '{{amount, number}} VND' };
    const formattedSameEn = { price: '{{amount, number}} VND' };
    expect(() =>
      compareLocaleObjects('formatted-same', formattedVi, formattedSameEn),
    ).not.toThrow();

    const formattedWrongVarEn = { price: '{{total, number}} VND' };
    expect(() => compareLocaleObjects('formatted-var', formattedVi, formattedWrongVarEn)).toThrow();

    const formattedWrongFmtEn = { price: '{{amount, currency}} VND' };
    expect(() => compareLocaleObjects('formatted-fmt', formattedVi, formattedWrongFmtEn)).toThrow();
  });

  it('does not include demo account usernames in regular i18n JSON files', () => {
    const forbidden = ['dieuphoi.mb', 'nganhang.a', 'ktv.mb1', 'ktv.mb2'];
    for (const [label, map] of [
      ['vi', viMap],
      ['en', enMap],
    ] as const) {
      for (const [ns, json] of map.entries()) {
        const raw = JSON.stringify(json);
        for (const token of forbidden) {
          expectSafe(
            !raw.includes(token),
            `${label}/${ns}.json must not contain forbidden demo username`,
          );
        }
      }
    }
  });
});
