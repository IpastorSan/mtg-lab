/**
 * A run's `stoppedBecause` in a few words. The field is whatever error ended the
 * run — often a provider's message nested three deep — so the Quests panel says
 * what happened and keeps the full text for its tooltip.
 */
export function stopReasonText(raw: string): string {
  if (/daily free allocation|quota|\b4006\b/i.test(raw)) return "the model's daily quota ran out";
  if (/\b429\b|rate.?limit/i.test(raw)) return 'the model provider rate-limited it';
  if (/max(imum)?[ -]?cost|budget|--max-cost/i.test(raw)) return 'it reached its cost cap';
  const first = raw.split(/:\s/)[0]?.trim() ?? raw;
  return first.length > 80 ? `${first.slice(0, 79)}…` : first;
}
