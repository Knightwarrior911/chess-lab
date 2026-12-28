// A second solve only demonstrates recall after a day away from the position.
const DAY = 86400000;
const ready = (m, now) => !m.lastTried || now - m.lastTried >= DAY;

export function nextGameRetest(mistakes, games, now = Date.now()) {
  if (!mistakes) return null;
  const archived = new Set(games.map((g) => g.id));
  let best = null;
  for (const m of Object.values(mistakes)) {
    if (!m?.fenBefore || !m.bestUci || !archived.has(m.gameId) || m.fixed >= 2 || !ready(m, now)) continue;
    // Test yesterday's fix before introducing another position. Then prefer costly errors.
    const priority = (m.fixed ? 1000 : 0) + (m.wpLoss || 0);
    if (!best || priority > best.priority || (priority === best.priority && m.gameDate > best.move.gameDate)) {
      best = { priority, move: m };
    }
  }
  return best?.move || null;
}

export function gradeGameRetest(m, clean, now = Date.now()) {
  if (!clean) return { ...m, fixed: 0, lastTried: now };
  if (!ready(m, now) || m.fixed >= 2) return m;
  return { ...m, fixed: (m.fixed || 0) + 1, lastTried: now };
}
