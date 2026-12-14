import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { LedgerData } from '../../src/data/source';

export const privateFixture = (filename: string) => join(import.meta.dirname, 'private', filename);

export function readPrivateFixture(filename: string): string {
  return readFileSync(privateFixture(filename), 'utf8');
}

export function readPrivateSeed(): Pick<LedgerData, 'accounts' | 'categories' | 'fixedCosts' | 'fixedCostMonths' | 'rates' | 'settings'> {
  return JSON.parse(readPrivateFixture('seed.json'));
}
