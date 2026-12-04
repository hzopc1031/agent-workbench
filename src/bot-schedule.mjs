export function botSchedule(rule, events = [], now = Date.now()) {
  if (!rule) return { rule: undefined, at: null };
  const prefix = rule.name + '@';
  let latest = -Infinity;
  for (const event of events) {
    if (event?.source !== 'schedule' || event.type !== 'schedule.tick' ||
      typeof event.id !== 'string' || !event.id.startsWith(prefix)) continue;
    const at = event.id.slice(prefix.length), time = Date.parse(at);
    if (!Number.isFinite(time) || time > now || new Date(time).toISOString() !== at) continue;
    latest = Math.max(latest, time);
  }
  return { rule: rule.name, at: Number.isFinite(latest) ? new Date(latest).toISOString() : null };
}
