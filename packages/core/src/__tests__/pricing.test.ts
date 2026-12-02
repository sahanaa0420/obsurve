import fs from 'fs';
import os from 'os';
import path from 'path';
import { DEFAULT_PRICING, loadPricing, priceFor } from '../pricing';

describe('pricing', () => {
  it('picks the longest prefix and handles dated suffixes', () => {
    expect(priceFor('gpt-4o-mini-2024-07-18', DEFAULT_PRICING)).toEqual(DEFAULT_PRICING['gpt-4o-mini']);
    expect(priceFor('claude-haiku-4-5-20251001', DEFAULT_PRICING)).toEqual(DEFAULT_PRICING['claude-haiku-4-5']);
    expect(priceFor('GPT-4o', DEFAULT_PRICING)).toEqual(DEFAULT_PRICING['gpt-4o']);
  });
  it('returns null for unknown models and look-alikes', () => {
    expect(priceFor('my-llama', DEFAULT_PRICING)).toBeNull();
    expect(priceFor('gpt-4.1-nano', DEFAULT_PRICING)).toBeNull();
    expect(priceFor('__proto__', DEFAULT_PRICING)).toBeNull();
    expect(priceFor('constructor', DEFAULT_PRICING)).toBeNull();
  });
  it('loads file overrides, ignores invalid entries, never throws', () => {
    const f = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'pr-')), 'p.json');
    fs.writeFileSync(f, JSON.stringify({ mine: { inputPerM: 1, outputPerM: 2 }, bad: { inputPerM: -1, outputPerM: 2 }, bad2: { inputPerM: 'x' } }));
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    const t = loadPricing(f);
    expect(t['mine']).toEqual({ inputPerM: 1, outputPerM: 2 });
    expect(t['bad']).toBeUndefined();
    expect(warn).toHaveBeenCalledTimes(1);
    expect(loadPricing('/nonexistent/p.json')['gpt-4o']).toBeDefined();
    expect(warn).toHaveBeenCalledTimes(2);
    warn.mockRestore();
  });
});
