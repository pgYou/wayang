// 展示视图模型与条目 / 实时信号转换在 @wayang-ai/shared —— 两端唯一的展示
// 规则实现；本模块只做 re-export，桌面引用方（@/renderer/shared/lib/display）
// 的 import 不变。
export type { DisplayItem, DisplaySection } from '@wayang-ai/shared/display';
export {
  attachCompactionSummaries,
  entriesToDisplayItems,
  entryToDisplayItem,
  signalToDisplayItem,
} from '@wayang-ai/shared/display';
