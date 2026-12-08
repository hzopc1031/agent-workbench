export function botSchedule(rule, events = [], now = Date.now(), manualSlot) {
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
  if (Number.isFinite(latest)) return { rule: rule.name, at: new Date(latest).toISOString() };
  if (manualSlot?.rule === rule.name && events.some(event => event?.source === 'schedule'
    && event.type === 'run.manual' && /^manual:\d+$/.test(event.id) && event.detail === manualSlot.reason)) {
    const time = Date.parse(manualSlot.at);
    if (Number.isFinite(time) && time <= now && new Date(time).toISOString() === manualSlot.at)
      return { rule: rule.name, at: manualSlot.at, manual: true };
  }
  return { rule: rule.name, at: null };
}
