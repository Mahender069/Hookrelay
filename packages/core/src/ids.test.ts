import { describe, it, expect } from 'vitest';
import { newPublicId } from './ids.js';

describe('newPublicId', () => {
  it('generates prefixed 26-char Crockford ULIDs', () => {
    const evtId = newPublicId('evt', 1_700_000_000_000);
    const dlvId = newPublicId('dlv', 1_700_000_000_000);

    expect(evtId).toMatch(/^evt_[0-9A-HJKMNP-TV-Z]{26}$/);
    expect(dlvId).toMatch(/^dlv_[0-9A-HJKMNP-TV-Z]{26}$/);
  });

  it('produces lexicographically sortable IDs across timestamps', () => {
    const older = newPublicId('evt', 1_700_000_000_000);
    const newer = newPublicId('evt', 1_700_000_001_000);
    expect(older < newer).toBe(true);
  });
});
