import type { Account, Category, FixedCost, FixedCostMonth, Rates, Settings } from '../domain/model';
import seed from './seed.json';

export const seedAccounts = seed.accounts as Account[];
export const seedCategories: Category[] = seed.categories;
export const seedFixedCosts = seed.fixedCosts as FixedCost[];
export const seedRates: Rates[] = seed.rates;
export const seedSettings: Settings = seed.settings;

export const seedFixedCostMonths: FixedCostMonth[] = seed.fixedCostMonths;
