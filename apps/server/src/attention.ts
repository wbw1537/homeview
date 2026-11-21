export const manualHoldMs = 60_000;
const cooldownMs = 5 * 60_000;

export type Attention = { manualUntil: number; mediaSelected: boolean; activeSceneId: string };

export function mediaSelection(group: Attention, fresh: boolean, now: number) {
  if (group.manualUntil > now) return;
  if (fresh && group.activeSceneId !== 'music') return 'music';
  if (!fresh && group.mediaSelected) return 'clock';
}

export function airAttention() {
  let elevated = false;
  let lastAlert = -Infinity;
  return (co2: number | undefined, now: number) => {
    if (co2 === undefined) return false;
    if (co2 <= 950) elevated = false;
    if (co2 < 1100 || elevated) return false;
    elevated = true;
    if (now - lastAlert < cooldownMs) return false;
    lastAlert = now;
    return true;
  };
}
