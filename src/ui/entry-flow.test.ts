// @vitest-environment happy-dom

import { assert, expect, it, vi } from 'vitest';

vi.mock('../data/supabase', () => ({ supabase: null, supabaseSource: vi.fn() }));

function element<T = HTMLElement>(selector: string, root: Pick<ParentNode, 'querySelector'> = document): T {
  const found = root.querySelector(selector);
  assert(found, `找不到 ${selector}`);
  return found as T;
}

function button(label: string, root: Pick<ParentNode, 'querySelectorAll'> = document): HTMLButtonElement {
  const found = [...root.querySelectorAll('button')].find(
    (item) => item.textContent.trim() === label || item.getAttribute('aria-label') === label,
  );
  assert(found, `找不到「${label}」按鈕`);
  return found;
}

function row(description: string) {
  return [...document.querySelectorAll<HTMLButtonElement>('.transaction-button')]
    .find((item) => item.querySelector('strong')?.textContent === description);
}

function fill(input: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement, value: string) {
  // Skip React's assignment tracker so the event behaves like a user's edit.
  const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input), 'value')?.set;
  assert(setter, '找不到表單欄位的 value setter');
  setter.call(input, value);
  input.dispatchEvent(new Event(input instanceof HTMLSelectElement ? 'change' : 'input', { bubbles: true }));
}

it('記帳送出兩行後開啟編輯、拆帳，再整批復原', async () => {
  document.body.innerHTML = '<div id="root"></div>';
  await import('../main');

  const input = await vi.waitFor(() => element<HTMLTextAreaElement>('#entries'));
  const account = element<HTMLSelectElement>('#entry-account');
  const destination = element<HTMLSelectElement>('#entry-destination');
  const cash = [...account.options].find((option) => option.textContent === '現金JPY');
  assert(cash, '帳戶選單應提供現金JPY');
  expect(cash.parentElement?.getAttribute('label')).toBe('JPY');
  expect(destination.value).toBe('expense');
  expect([...destination.options].some((option) => option.value === account.value)).toBe(false);
  expect([...destination.options].find((option) => option.value === cash.value)?.parentElement?.getAttribute('label'))
    .toBe('轉到帳戶 · JPY');
  fill(destination, cash.value);
  await vi.waitFor(() => expect(destination.classList.contains('is-alt')).toBe(true));
  fill(account, cash.value);
  await vi.waitFor(() => {
    expect(destination.value).toBe('expense');
    expect(destination.classList.contains('is-alt')).toBe(false);
    expect([...destination.options].some((option) => option.value === cash.value)).toBe(false);
  });
  const dinner = '整合測試晚餐';
  const coffee = '整合測試咖啡';
  fill(input, `${dinner} 3000\n${coffee} 300`);
  (await vi.waitFor(() => button('送出 2 筆'))).click();

  await vi.waitFor(() => {
    expect(row(dinner)?.textContent).toContain('¥3,000');
    expect(row(coffee)?.textContent).toContain('¥300');
    expect(element('[role="status"]').textContent).toContain('已記 2 筆');
    expect(document.querySelector('dialog[open]')).toBeNull();
  });

  row(dinner)!.click();
  const sheet = await vi.waitFor(() => element<HTMLDialogElement>('dialog[open]'));
  button('拆帳', sheet).click();
  const recovered = await vi.waitFor(() => element<HTMLInputElement>('.subfields input', sheet));
  const receiving = element<HTMLSelectElement>('.subfields select', sheet);
  const suica = [...receiving.options].find((option) => option.textContent === 'Suica');
  assert(suica, '收款帳戶選單應提供 Suica');
  fill(recovered, '2000');
  fill(receiving, suica.value);
  button('儲存拆帳', sheet).click();

  const transfer = `代墊收回・${dinner}`;
  await vi.waitFor(() => {
    expect(row(dinner)?.textContent).toContain('¥1,000');
    expect(row(transfer)?.textContent).toContain('¥2,000');
    expect(row(transfer)?.closest('.transfer')).not.toBeNull();
    expect(document.querySelector('dialog[open]')).toBeNull();
  });

  button('復原').click();
  await vi.waitFor(() => {
    expect(row(dinner)).toBeUndefined();
    expect(row(coffee)).toBeUndefined();
    expect(row(transfer)).toBeUndefined();
  });
});
