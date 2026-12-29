import { Input } from '@/renderer/shared/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/renderer/shared/components/ui/select';
import { Textarea } from '@/renderer/shared/components/ui/textarea';
import { FormField } from './form-field';
import { PERMISSION_MODE_UNSET, type WorkerFormValues } from './worker-form-values';

/**
 * 各类型 worker 的专属字段：只摆这一类真正会读的键。四类共用的字段（类型、
 * 能力标签、描述）在 worker-form.tsx 的 WorkerBaseFields，这几组接在它后面。
 * 接成两列网格、整行宽，由 WorkerForm 放在公共字段下方。
 */

/** 一组类型专属字段拿到的接口：整份表单值 + 改其中几个字段。 */
export interface WorkerFieldsProps {
  value: WorkerFormValues;
  onChange: (next: WorkerFormValues) => void;
  disabled?: boolean;
}

// 字段之间：横向 16px、纵向 20px——纵向要容得下「标签 + 控件 + 一行提示」再留白。
const FIELDS_GRID = 'grid grid-cols-1 gap-x-4 gap-y-5 sm:col-span-2 sm:grid-cols-2';

/**
 * claude-code：轮数上限、CLI 位置。不提供「指定模型」——用 Claude Code 自己的
 * 默认模型；配置行上已有的 `model` 表单不展示、保存时原样保留（见
 * worker-form-values 的 applyClaudeCode）。
 */
export function ClaudeCodeWorkerFields({ value, onChange, disabled = false }: WorkerFieldsProps) {
  const set = (patch: Partial<WorkerFormValues>): void => onChange({ ...value, ...patch });
  return (
    <div className={FIELDS_GRID}>
      <FormField label="最大轮数" hint="留空不限">
        {(id) => <Input id={id} fieldSize="sm" inputMode="numeric" placeholder="不限" value={value.maxTurns} disabled={disabled} onChange={(e) => set({ maxTurns: e.target.value })} />}
      </FormField>
      <FormField label="CLI 路径" hint="留空自动探测" className="sm:col-span-2">
        {(id) => <Input id={id} allowClear value={value.cliPath} disabled={disabled} onChange={(e) => set({ cliPath: e.target.value })} />}
      </FormField>
    </div>
  );
}

/**
 * ACP 类（acp / codebuddy / opencode）：怎么启动（命令、参数、环境变量）、权限归谁管。
 * 三种类型的字段完全一样，默认行为也一致。
 *
 * 这几项不再让配、一律用默认值：MCP 注入、进度空闲回退、取消后是否保留迟到的
 * 结果、opencode 的权限闸。配置行上已有的这些键（比如来自 CLI 配置）表单不展示、
 * 保存时原样保留，见 worker-form-values 的 applyAcp。
 */
export function AcpWorkerFields({ value, onChange, disabled = false }: WorkerFieldsProps) {
  const set = (patch: Partial<WorkerFormValues>): void => onChange({ ...value, ...patch });
  const generic = value.type === 'acp';
  return (
    <div className={FIELDS_GRID}>
      <FormField label="可执行命令" hint={generic ? undefined : '留空使用内置默认'}>
        {(id) => (
          <Input
            id={id}
            allowClear
            value={value.command}
            disabled={disabled}
            placeholder={generic ? '必填，如 my-agent' : undefined}
            onChange={(e) => set({ command: e.target.value })}
          />
        )}
      </FormField>
      <FormField label="权限模式" help="worker 发出的权限请求由谁审批。">
        {(id) => (
          <Select
            value={value.permissionMode}
            disabled={disabled}
            onValueChange={(permissionMode) => set({ permissionMode: permissionMode as WorkerFormValues['permissionMode'] })}
          >
            <SelectTrigger id={id} fieldSize="md" className="w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={PERMISSION_MODE_UNSET}>默认（由 wayang 审批）</SelectItem>
              <SelectItem value="client">由 wayang 审批</SelectItem>
              <SelectItem value="agent">由 worker 自己管</SelectItem>
            </SelectContent>
          </Select>
        )}
      </FormField>
      <FormField label="启动参数" hint="每行一个；留空用内置默认" className="sm:col-span-2">
        {(id) => <Textarea id={id} value={value.args} disabled={disabled} onChange={(e) => set({ args: e.target.value })} />}
      </FormField>
      <FormField label="环境变量" hint="每行一个，写成 KEY=VALUE" className="sm:col-span-2">
        {(id) => (
          <Textarea id={id} value={value.env} disabled={disabled} placeholder="HTTP_PROXY=http://127.0.0.1:7890" onChange={(e) => set({ env: e.target.value })} />
        )}
      </FormField>
    </div>
  );
}
