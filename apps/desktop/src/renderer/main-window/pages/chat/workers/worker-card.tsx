import { useEffect, useState } from 'react';
import { cn } from '@/renderer/shared/lib/cn';
import { formatProgressTime, type WorkerProgress } from './worker-progress';
import './worker-card.scss';

export interface WorkerCardProps {
  title: string;
  /** 第二行：emoji + worker 类型 + 已运行时长（调用方拼好）。 */
  meta: string;
  /** 第三行的最新进展；还没有上报过就是 undefined。 */
  progress: WorkerProgress | undefined;
  onClick: () => void;
  testId?: string;
}

interface Line {
  text: string;
  at: number;
  key: number;
}

/**
 * 最新进展行：时间 + 文案。换了进展，旧行向上推出视窗、新行从下沿推进来（溢出隐藏）。
 * 第一次出现不动画。
 */
function ProgressLine({ progress }: { progress: WorkerProgress }) {
  const [current, setCurrent] = useState<Line>(() => ({ text: progress.text, at: progress.at, key: 0 }));
  const [leaving, setLeaving] = useState<Line | null>(null);

  useEffect(() => {
    setCurrent((prev) => {
      if (prev.text === progress.text && prev.at === progress.at) return prev;
      setLeaving(prev);
      return { text: progress.text, at: progress.at, key: prev.key + 1 };
    });
  }, [progress]);

  return (
    <span className="wayang-worker-progress" data-testid="worker-progress">
      {leaving && (
        <span
          key={`out-${leaving.key}`}
          className="wayang-worker-progress__line wayang-worker-progress__line--out"
          onAnimationEnd={() => setLeaving((prev) => (prev?.key === leaving.key ? null : prev))}
        >
          <span className="wayang-worker-progress__time">{formatProgressTime(leaving.at)}</span>
          <span className="wayang-worker-progress__text">{leaving.text}</span>
        </span>
      )}
      <span
        key={`in-${current.key}`}
        className={cn('wayang-worker-progress__line', current.key > 0 && 'wayang-worker-progress__line--in')}
        data-testid="worker-progress-current"
      >
        <span className="wayang-worker-progress__time">{formatProgressTime(current.at)}</span>
        <span className="wayang-worker-progress__text">{current.text}</span>
      </span>
    </span>
  );
}

/**
 * worker 卡片：三行单行文字，左对齐、不套头像格、不加状态点——任务名 / emoji 类型 · 已运行时长 /
 * 更新时间 + 最新进展。点击打开该 worker 的会话。
 */
export function WorkerCard({ title, meta, progress, onClick, testId }: WorkerCardProps) {
  return (
    <button type="button" className="wayang-worker-card" onClick={onClick} data-testid={testId}>
      <span className="wayang-worker-card__title">{title}</span>
      <span className="wayang-worker-card__meta">{meta}</span>
      {progress ? (
        <ProgressLine progress={progress} />
      ) : (
        <span className="wayang-worker-progress wayang-worker-progress--empty" data-testid="worker-progress">
          尚无进展上报
        </span>
      )}
    </button>
  );
}
