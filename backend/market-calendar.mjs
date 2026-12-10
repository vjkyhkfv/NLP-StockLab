// Published equity calendars. Weekends are excluded separately.
const MARKET_HOLIDAYS = {
  CNY: {
    2026: new Set([
      '01-01', '01-02', '02-16', '02-17', '02-18', '02-19', '02-20', '02-23',
      '04-06', '05-01', '05-04', '05-05', '06-19', '09-25',
      '10-01', '10-02', '10-05', '10-06', '10-07',
    ]),
  },
  USD: {
    2026: new Set(['01-01', '01-19', '02-16', '04-03', '05-25', '06-19', '07-03', '09-07', '11-26', '12-25']),
    2027: new Set(['01-01', '01-18', '02-15', '03-26', '05-31', '06-18', '07-05', '09-06', '11-25', '12-24']),
  },
};
const US_EARLY_CLOSES = new Set(['2026-11-27', '2026-12-24', '2027-11-26']);
const MARKET_TIME_ZONES = { CNY: 'Asia/Shanghai', USD: 'America/New_York' };
const MARKET_CLOCKS = Object.fromEntries(Object.entries(MARKET_TIME_ZONES).map(([currency, timeZone]) =>
  [currency, new Intl.DateTimeFormat('sv-SE', {
    timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  })]));
const MARKET_DAY_MS = 86_400_000;

export function marketTimeZone(currency) { return MARKET_TIME_ZONES[currency]; }

export function marketQuoteWindow(currency, timestamp) {
  const local = Object.fromEntries(MARKET_CLOCKS[currency].formatToParts(timestamp).map(({ type, value }) => [type, value]));
  const today = [local.year, local.month, local.day].join('-');
  const settledAt = currency === 'CNY' ? '15:15' : US_EARLY_CLOSES.has(today) ? '13:20' : '16:20';
  const afterClose = local.hour + ':' + local.minute >= settledAt;
  const eligible = Date.parse(today + 'T00:00:00Z') - (afterClose ? 0 : MARKET_DAY_MS);
  for (let day = eligible; ; day -= MARKET_DAY_MS) {
    const candidate = new Date(day);
    const date = candidate.toISOString().slice(0, 10);
    if ([0, 6].includes(candidate.getUTCDay())) continue;
    const holidays = MARKET_HOLIDAYS[currency][date.slice(0, 4)];
    if (!holidays) return { end: date, expectedDate: null };
    if (!holidays.has(date.slice(5))) return { end: date, expectedDate: date };
  }
}

export function marketFreshness(date, { end, expectedDate }) {
  if (expectedDate) return date >= expectedDate ? 'current' : 'delayed';
  // With an unverified calendar, only a gap beyond ordinary holiday closures is called delayed.
  return Date.parse(end) - Date.parse(date) > 10 * MARKET_DAY_MS ? 'delayed' : 'unknown';
}
