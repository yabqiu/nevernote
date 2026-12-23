const short = new Intl.DateTimeFormat('en-US', {month:'short', day:'numeric'});
const full = new Intl.DateTimeFormat('en-US', {month:'short', day:'numeric', year:'numeric'});
const clock = new Intl.DateTimeFormat('en-US', {hour:'2-digit', minute:'2-digit', hourCycle:'h23'});

// Use local calendar boundaries, including days with a daylight-saving change.
let today, yesterday, tomorrow, year;
export function noteDate(value, withTime = false) {
  if (!Number.isFinite(value)) return 'Unknown';
  const now = Date.now();
  if (!today || now >= tomorrow || now < today) {
    const day = new Date(now);
    year = day.getFullYear();
    today = day.setHours(0,0,0,0);
    yesterday = day.setDate(day.getDate() - 1);
    tomorrow = day.setDate(day.getDate() + 2);
  }
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return 'Unknown';
  const label = value >= today && value < tomorrow ? 'Today'
    : value >= yesterday && value < today ? 'Yesterday'
    : (date.getFullYear() === year ? short : full).format(date);
  return withTime ? label + ' at ' + clock.format(date) : label;
}
