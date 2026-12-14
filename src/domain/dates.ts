const tokyoDate = new Intl.DateTimeFormat('en', {
  timeZone: 'Asia/Tokyo', year: 'numeric', month: '2-digit', day: '2-digit',
});

export function todayTokyo(now = new Date()): string {
  const parts = tokyoDate.formatToParts(now);
  return ['year', 'month', 'day'].map((key) => parts.find(({ type }) => type === key)!.value).join('-');
}

export function shiftMonth(month: string, offset: number): string {
  const date = new Date(`${month.slice(0, 7)}-01T00:00:00Z`);
  date.setUTCMonth(date.getUTCMonth() + offset);
  return date.toISOString().slice(0, 7);
}

export function daysInMonth(month: string): number {
  const date = new Date(`${shiftMonth(month, 1)}-01T00:00:00Z`);
  date.setUTCDate(0);
  return date.getUTCDate();
}

export function validDate(date: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return false;
  const days = Number(date.slice(8));
  const parsed = new Date(`${date}T00:00:00Z`);
  return days > 0 && !Number.isNaN(parsed.valueOf()) && parsed.toISOString().slice(0, 10) === date;
}
