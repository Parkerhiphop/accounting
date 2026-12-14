import { validDate } from './dates';
import { money, paidByOther } from './entry';
import { dailyTotal } from './totals';
import { currencies, type Account, type Currency, type DraftTransaction, type FixedCost } from './model';

export interface ParseContext {
  month: string;
  accounts: readonly Account[];
  yearsByLine?: Record<number, string>;
  fixedCosts?: readonly FixedCost[];
}

export interface ParseIssue {
  line: number;
  raw: string;
  kind: 'account' | 'amount' | 'indent' | 'paid_by_other' | 'fixed_cost' | 'date' | 'daily_total';
  suggestion: string;
}
export interface ParseResult {
  drafts: DraftTransaction[];
  issues: ParseIssue[];
  draftLines?: number[];
}
export interface ImportParser {
  id: 'obsidian' | 'card_csv' | 'suica_csv' | 'paypay_csv';
  parse(input: string, ctx: ParseContext): ParseResult;
}

const currencyPrefix = /^(NTD|TWD|JPY|USD)\s+/i;
const accountTag = /^#([^\s]+)\s*/;
const leadingAmount = /^([+-]?[\d,.]+)/;
const trailingAmount = /(?:^|\s)([+-]?[\d,.]+)$/;
const code = (text: string) => (text.toUpperCase() === 'NTD' ? 'TWD' : text.toUpperCase()) as Currency;
const dayPattern = /^(\d{1,2})\/(\d{1,2})(?:\s+(.*))?$|^(\d{2})(\d{2})$/;
const headerAmounts = /(NT\$|¥|\$)\s*([\d,.]+)/g;
const headerCurrencies = { 'NT$': 'TWD', '¥': 'JPY', '$': 'USD' } as const;

export const obsidianParser = {
  id: 'obsidian',
  parse(input, ctx) {
    const drafts: DraftTransaction[] = [];
    const draftLines: number[] = [];
    const issues: ParseIssue[] = [];
    const headers: { date: string; line: number; raw: string; totals: Partial<Record<Currency, string>> }[] = [];
    const lines = input.split(/\r?\n/);
    const journal = lines.findIndex((line) => /^#{1,6}\s+流水帳\s*$/.test(line));
    const selectedMonth = Number(ctx.month.slice(5, 7));
    const year = ctx.month.slice(0, 4);
    let date: string | null = null;
    let tag: string | null = null;
    let contextCurrency: Currency | undefined;
    let group: { label: string; indent: number } | null = null;
    let previousIndent: number | null = null;

    function findAccount(label: string, currency?: Currency) {
      const matching = ctx.accounts.filter((account) =>
        account.legacy_tags.some((candidate) => candidate.toLowerCase() === label.toLowerCase()));
      if (matching.length === 1) return currency && matching[0].currency !== currency ? undefined : matching[0];
      return matching.find((account) => account.currency === (currency ?? 'JPY'));
    }

    for (let i = journal + 1; i < lines.length; i++) {
      const raw = lines[i];
      let body = raw.trim();
      const issue = (kind: ParseIssue['kind'], suggestion: string) => issues.push({ line: i + 1, raw, kind, suggestion });
      if (!body || /^(>|\[\[)/.test(body)) continue;
      if (/^#{1,6}\s/.test(body)) break;
      const day = body.match(dayPattern);
      if (day) {
        const month = (day[1] ?? day[4]).padStart(2, '0');
        const dateString = `${ctx.yearsByLine?.[i + 1] ?? year}-${month}-${(day[2] ?? day[5]).padStart(2, '0')}`;
        tag = null;
        contextCurrency = undefined;
        group = null;
        previousIndent = null;
        if (!validDate(dateString) || (!ctx.yearsByLine?.[i + 1] && Math.abs(Number(month) - selectedMonth) > 6)) {
          issue('date', '請確認日期或跨年的年份');
          date = null;
          continue;
        }
        date = dateString;
        const totals = Object.fromEntries([...((day[3] ?? '').matchAll(headerAmounts))].map(
          ([, symbol, value]) => [headerCurrencies[symbol as keyof typeof headerCurrencies], value.replaceAll(',', '')],
        ));
        if (Object.keys(totals).length) headers.push({ date, line: i + 1, raw, totals });
        continue;
      }
      if (!date) continue;
      const indent = raw.match(/^\s*/)?.[0].replaceAll('\t', '    ').length ?? 0;
      const bullet = /^-\s+/.test(body);
      if (bullet) body = body.replace(/^-\s+/, '');
      if (group && indent <= group.indent) group = null;
      const rowTag = body.match(accountTag);
      if (rowTag) {
        body = body.slice(rowTag[0].length);
        const tagCode = rowTag[1].toUpperCase();
        group = null;
        previousIndent = indent;
        if (['JPY', 'TWD', 'NTD', 'USD'].includes(tagCode)) {
          contextCurrency = code(tagCode);
          tag = null;
        } else {
          tag = rowTag[1];
        }
        if (!body) continue;
      }
      if (!bullet && !rowTag) continue;
      const prefix = body.match(currencyPrefix);
      if (prefix) body = body.slice(prefix[0].length);
      const explicitCurrency = prefix ? code(prefix[1]) : undefined;
      const transfer = body.match(/\s+(?:To\s+)?#(?:(JPY|TWD|NTD|USD)\s+#)?([^\s]+)(?:\s+(.*))?$/i);
      const sourceText = transfer ? body.slice(0, transfer.index).trim() : body;
      const found = sourceText.match(leadingAmount) ?? sourceText.match(trailingAmount);
      const paid = found ? null : paidByOther(body);
      if (!found && !paid) {
        let nextIndex = i + 1;
        while (nextIndex < lines.length && !lines[nextIndex].trim()) nextIndex++;
        const next = lines[nextIndex];
        const nextIndent = next?.match(/^\s*/)?.[0].replaceAll('\t', '    ').length ?? 0;
        if (next?.trim().startsWith('- ') && nextIndent > indent) {
          group = { label: body, indent };
          previousIndent = indent;
          continue;
        }
      }
      if (transfer && !group && previousIndent !== null && indent > previousIndent && !rowTag) {
        issue('indent', '轉帳縮排在一般項目底下，已當成同層');
      } else {
        previousIndent = indent;
      }
      // Currency headings can describe the destination of an old transfer.
      const account = tag && findAccount(tag, explicitCurrency ?? (tag.toLowerCase() === 'cash' ? contextCurrency : undefined));
      if (!account) {
        issue('account', `請確認帳戶標籤 ${tag ? `#${tag}` : '與幣別'}`);
        continue;
      }
      const draft: DraftTransaction = {
        date, account_id: account.id, amount: null, type: 'expense', description: body,
        group_label: group?.label ?? null, category_source: 'import', source: 'import',
      };
      if (paid) {
        drafts.push({ ...draft, ...paid, type: 'paid_by_other' });
        draftLines.push(i + 1);
        issue('paid_by_other', '別人付、無金額，請確認付款人');
        continue;
      }
      const amount = found && money(found[1]);
      if (!found || !amount) {
        issue('amount', '請補上有效金額或略過此行');
        continue;
      }
      const sourceDescription = (sourceText.slice(0, found.index) + sourceText.slice(found.index! + found[0].length)).trim();
      draft.amount = amount;
      draft.description = sourceDescription;
      if (found[1].startsWith('+')) draft.type = 'income';

      if (transfer) {
        let targetText = transfer[3]?.trim() ?? '';
        const targetPrefix = targetText.match(currencyPrefix);
        if (targetPrefix) targetText = targetText.slice(targetPrefix[0].length);
        const preferredCurrency = targetPrefix ? code(targetPrefix[1]) : transfer[1] ? code(transfer[1])
          : transfer[2].toLowerCase() === 'cash' ? account.currency : undefined;
        const target = findAccount(transfer[2], preferredCurrency);
        if (!target || target.id === account.id) {
          issue('account', `請確認轉入帳戶 #${transfer[2]}`);
          continue;
        }
        const targetMatch = target.currency !== account.currency ? targetText.match(leadingAmount) : null;
        const received = targetMatch ? money(targetMatch[1]) : null;
        if (target.currency !== account.currency && !received) {
          issue('amount', '跨幣別轉帳缺少轉入金額');
          continue;
        }
        if (targetMatch) targetText = targetText.slice(targetMatch[0].length).trim().replace(/^(?:NTD|TWD|JPY|USD)\s*(?=[（(]|\s|$)/i, '');
        Object.assign(draft, {
          type: 'transfer', to_account_id: target.id, to_amount: received,
          description: [sourceDescription, targetText.trim()].filter(Boolean).join(' '),
        });
      } else if (draft.type === 'expense') {
        const fixed = ctx.fixedCosts?.find(({ name }) =>
          draft.description.toLowerCase().startsWith(name.toLowerCase()) &&
          (draft.description.includes('[[固定開銷]]') || /手動繳費/.test(draft.description)));
        if (fixed) {
          draft.fixed_cost_id = fixed.id;
          issue('fixed_cost', `疑似固定開銷，建議連到「${fixed.name}」，請確認`);
        }
      }
      drafts.push(draft);
      draftLines.push(i + 1);
    }

    const byDay = new Map<string, DraftTransaction[]>();
    for (const draft of drafts) {
      const rows = byDay.get(draft.date) ?? [];
      rows.push(draft);
      byDay.set(draft.date, rows);
    }
    for (const header of headers) {
      const { value } = dailyTotal(byDay.get(header.date) ?? [], ctx.accounts);
      const differences = currencies.filter((currency) => !value[currency].eq(header.totals[currency] ?? '0'));
      if (differences.length) {
        issues.push({
          line: header.line, raw: header.raw, kind: 'daily_total',
          suggestion: differences.map((currency) =>
            `${currency} 原文 ${header.totals[currency] ?? '—'}，重算 ${value[currency].toFixed()}`).join('；'),
        });
      }
    }
    return { drafts, issues, draftLines };
  },
} satisfies ImportParser;
