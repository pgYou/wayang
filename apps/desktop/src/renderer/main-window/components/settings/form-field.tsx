import { useId, type ReactNode } from 'react';
import { Label } from '@/renderer/shared/components/ui/label';
import { cn } from '@/renderer/shared/lib/cn';
import { HelpHint } from './field-controls';

/**
 * 表单字段的最小外壳：标签（+ 可选说明入口）+ 控件（+ 一行说明）。原子设置
 * 组件都用它排字段；标签与控件靠自动生成的 id 关联（点标签聚焦、读屏可读）——
 * children 写成渲染函数时拿到这个 id，传给控件。
 */
export interface FormFieldProps {
  label: string;
  /** 标签旁的说明入口（问号图标，悬停出解释，issue 163）。 */
  help?: ReactNode;
  /** 控件下方的一行说明。 */
  hint?: string;
  className?: string;
  children: ReactNode | ((id: string) => ReactNode);
}

export function FormField({ label, help, hint, className, children }: FormFieldProps) {
  const id = useId();
  return (
    <div className={cn('flex min-w-0 flex-col gap-1', className)}>
      <div className="flex items-center gap-2">
        <Label htmlFor={id}>{label}</Label>
        {help !== undefined && <HelpHint content={help} />}
      </div>
      {typeof children === 'function' ? children(id) : children}
      {hint && <p className="text-xs text-muted-foreground">{hint}</p>}
    </div>
  );
}
