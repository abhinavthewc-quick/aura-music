/* Boot hand-off. There is no intro screen: the Home shell is painted straight
   from the document. `markAppReady()` simply records that the first meaningful
   screen (home rails, or the welcome screen for guests) is now populated. */
export function markAppReady(reason: 'welcome' | 'cached' | 'catalog' | 'catalog-error'): void {
  const root = document.documentElement;
  if (root.dataset.auraReady === '1') return;
  root.dataset.auraReady = '1';
  root.dataset.auraReadyReason = reason;
  try { document.dispatchEvent(new Event('aura:ready')); } catch { /* old browsers */ }
}