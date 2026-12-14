import type { DataSource } from './source';

type DevMethod = Exclude<keyof DataSource, 'applyMcp' | 'readDescriptionMemory'>;
export type DevCall = {
  [K in DevMethod]: { method: K; args: Parameters<DataSource[K]> }
}[DevMethod];

export function developmentSource(fallback: DataSource): DataSource {
  if (import.meta.env.DEV) return fallback;

  let available: Promise<boolean> | undefined;
  const call = async <K extends DevMethod>(method: K, fallbackCall: () => Promise<Awaited<ReturnType<DataSource[K]>>>, args: Parameters<DataSource[K]>): Promise<Awaited<ReturnType<DataSource[K]>>> => {
    available ??= fetch('/api/development', { headers: { Accept: 'application/json' } })
      .then((response) => response.ok && response.headers.get('content-type')?.includes('application/json'))
      .then(Boolean).catch(() => false);
    if (!await available) return fallbackCall();
    const response = await fetch('/api/development', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ method, args }),
    });
    const result = await response.json() as { error?: string; value?: unknown };
    if (!response.ok) throw new Error(result.error ?? '本機 Worker 操作失敗');
    return result.value as Awaited<ReturnType<DataSource[K]>>;
  };
  return {
    ...fallback,
    read: () => call('read', fallback.read, []),
    readAudit: () => call('readAudit', fallback.readAudit, []),
    revertMcp: (...args) => call('revertMcp', () => fallback.revertMcp(...args), args),
    commitImport: (...args) => call('commitImport', () => fallback.commitImport(...args), args),
    revertImport: (...args) => call('revertImport', () => fallback.revertImport(...args), args),
    saveFixedCost: (...args) => call('saveFixedCost', () => fallback.saveFixedCost(...args), args),
    initializeFixedCostMonths: (...args) => call('initializeFixedCostMonths', () => fallback.initializeFixedCostMonths(...args), args),
    saveFixedCostMonth: (...args) => call('saveFixedCostMonth', () => fallback.saveFixedCostMonth(...args), args),
    saveSettings: (...args) => call('saveSettings', () => fallback.saveSettings(...args), args),
    saveAccount: (...args) => call('saveAccount', () => fallback.saveAccount(...args), args),
    saveCategory: (...args) => call('saveCategory', () => fallback.saveCategory(...args), args),
    add: (...args) => call('add', () => fallback.add(...args), args),
    undo: (...args) => call('undo', () => fallback.undo(...args), args),
    update: (...args) => call('update', () => fallback.update(...args), args),
    updateMany: (...args) => call('updateMany', () => fallback.updateMany(...args), args),
    split: (...args) => call('split', () => fallback.split(...args), args),
    remove: (...args) => call('remove', () => fallback.remove(...args), args),
  };
}
