// Display view models and conversions (persisted entries / live signals)
// live in @wayang-ai/shared — the rendering rules are maintained exactly
// once for both hosts. This module re-exports them so existing imports
// (`@/tui/types/display-item`) stay stable.
export type { DisplayItem, DisplaySection } from '@wayang-ai/shared/display';
export { entryToDisplayItem, signalToDisplayItem } from '@wayang-ai/shared/display';
