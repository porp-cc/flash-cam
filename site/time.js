const HOUR = 3600000;
// OCR often drops the space before the weekday or misreads it (Fr1, Tri), so any short word may sit there.
const WORD = String.raw`[ T,]*(?:[A-Za-z][A-Za-z0-9]{1,8}[ ,]+)?`;
const TIME = WORD + String.raw`(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(AM|PM)?(?![\d:])`;
// Last resort when noise filtering also removed the separators: digits split only by spaces.
const LOOSE_TIME = WORD + String.raw`(\d{1,2})[: ](\d{2})(?:[: ](\d{2}))?(?![\d:])`;
const patterns = [
  [new RegExp(String.raw`\b(20\d{2})[-/. ](\d{1,2})[-/. ](\d{1,2})` + TIME, 'gi'), 'ymd'],
  [new RegExp(String.raw`\b(\d{1,2})[-/.](\d{1,2})[-/.](20\d{2})` + TIME, 'gi'), 'dmy'],
  [new RegExp(String.raw`\b(\d{1,2})[-/ .]([a-z]{3,9})[-/ .](20\d{2})` + TIME, 'gi'), 'named'],
  [new RegExp(String.raw`\b([a-z]{3,9})[-/ .](\d{1,2}),?[-/ .](20\d{2})` + TIME, 'gi'), 'month-first'],
  [new RegExp(String.raw`\b(20\d{2})[-/. ](\d{1,2})[-/. ](\d{1,2})` + LOOSE_TIME, 'gi'), 'ymd'],
  [new RegExp(String.raw`\b(\d{1,2})[-/. ](\d{1,2})[-/. ](20\d{2})` + LOOSE_TIME, 'gi'), 'dmy']
];
const months = 'jan feb mar apr may jun jul aug sep oct nov dec'.split(' ');

export function parseStamp(text) {
  const clean = text.normalize('NFKC').replace(/[−–—]/g, '-').replace(/(\d)\s*:\s*(?=\d)/g, '$1:').replace(/\s+/g, ' ');
  for (const [pattern, format] of patterns) {
    for (const [, a, b, c, hour, minute, second, meridian] of clean.matchAll(pattern)) {
      let year = Number(c);
      let day = Number(a);
      let month = Number(b);
      if (format === 'ymd') [year, month, day] = [Number(a), Number(b), Number(c)];
      if (format === 'dmy' && month > 12) [month, day] = [day, month];
      if (format === 'named') month = months.indexOf(b.toLowerCase().slice(0, 3)) + 1;
      if (format === 'month-first') [month, day] = [months.indexOf(a.toLowerCase().slice(0, 3)) + 1, Number(b)];
      let h = Number(hour);
      if (meridian && (h < 1 || h > 12)) continue;
      if (meridian) h = h % 12 + (meridian.toUpperCase() === 'PM' ? 12 : 0);
      if (month < 1 || month > 12 || day < 1 || day > 31 || h > 23 || Number(minute) > 59 || Number(second || 0) > 59) continue;
      const local = new Date(Date.UTC(year, month - 1, day, h, Number(minute), Number(second || 0)));
      if (local.getUTCDate() !== day) continue;
      return Number(local) - 8 * HOUR;
    }
  }
  return null;
}

// When the date is garbled but a full hh:mm:ss is legible, that time is taken as today's (Singapore)
// only if it falls within 15 minutes before or 5 minutes after now. A complete clock time landing
// that close to the present is very unlikely to be chance.
export function parseClockNear(text, now = Date.now()) {
  const clean = text.normalize('NFKC').replace(/(\d)\s*:\s*(?=\d)/g, '$1:');
  for (const [, hour, minute, second] of clean.matchAll(/(?<![\d:])([01]\d|2[0-3]):([0-5]\d):([0-5]\d)(?![\d:])/g)) {
    const local = new Date(now + 8 * HOUR);
    let stamp = Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate(), Number(hour), Number(minute), Number(second)) - 8 * HOUR;
    if (stamp - now > 12 * HOUR) stamp -= 24 * HOUR;
    if (now - stamp > 12 * HOUR) stamp += 24 * HOUR;
    if (stamp - now <= 5 * 60000 && now - stamp <= 15 * 60000) return stamp;
  }
  return null;
}

export function freshness(stamp, now = Date.now()) {
  const seconds = (now - stamp) / 1000;
  // Camera clocks drift a little and many show no seconds, so a few minutes ahead is still "now".
  if (seconds < -300) return {label: '时间戳异常', level: ''};
  if (seconds < 60) return {label: '刚刚', level: 'fresh'};
  const minutes = Math.floor(seconds / 60);
  const label = minutes < 60 ? minutes + ' 分钟前' : Math.floor(minutes / 60) + ' 小时 ' + minutes % 60 + ' 分前';
  return {label, level: seconds <= 300 ? 'fresh' : seconds <= 600 ? 'late' : 'old'};
}

export function retryAt(value, now = Date.now()) {
  const header = value?.trim();
  if (!header) return 0;
  return /^\d+$/.test(header) ? now + Number(header) * 1000 : Math.max(now, Date.parse(header) || 0);
}

