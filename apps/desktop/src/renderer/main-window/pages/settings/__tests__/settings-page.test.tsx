// @vitest-environment happy-dom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createRoot, type Root } from 'react-dom/client';
import type { ReactNode } from 'react';
import { act } from 'react';
import type { WayangConfig } from '@wayang-ai/protocol';
import { renameModel, renameProvider } from '@/renderer/shared/lib/config-draft';
import { saveRoleModelMemory } from '@/renderer/shared/lib/role-model-memory';

/**
 * 设置页挂载/切组回归：进入设置页与在六个分组间切换都不能自激更新
 * （"Maximum update depth exceeded" 曾由 useDraftSection 的对象字面量
 * committed 触发，见 components/settings/__tests__/draft-section.test.tsx）。
 *
 * radix 系原语与 lucide 由 vitest externalize 后可能解析到仓库根的 react 18
 * （双 React major 提升），这里按 session-menu 测试的惯例做 UI shim，测试
 * 只钉页面装配与分组切换。
 */

const hoisted = vi.hoisted(() => ({
  readConfig: vi.fn(),
  saveConfig: vi.fn(),
  restartServer: vi.fn(),
  getAppInfo: vi.fn(),
}));

vi.mock('@/renderer/shared/lib/wayang-api', () => ({
  wayang: {
    readConfig: hoisted.readConfig,
    saveConfig: hoisted.saveConfig,
    chooseDirectory: vi.fn(),
    restartServer: hoisted.restartServer,
    getAppInfo: hoisted.getAppInfo,
    onWindowState: () => () => undefined,
  },
}));

// 保存反馈是 toast：这里只断言「调了什么」，不挂 Toaster。
const toast = vi.hoisted(() => {
  const base = vi.fn();
  return Object.assign(base, { success: vi.fn(), error: vi.fn(), loading: vi.fn(), dismiss: vi.fn(), getHistory: vi.fn() });
});
vi.mock('sonner', () => ({ toast }));

vi.mock('@/renderer/shared/components/shared/app-header', () => ({
  AppHeader: ({ left }: { left?: ReactNode }) => <header>{left}</header>,
}));

// Label / Select 的 shim 是「能用」的（真 htmlFor、带 option 的原生 select）：
// 新增的断言要按标签找控件、改值。
vi.mock('@/renderer/shared/components/ui/select', async () => {
  const React = await import('react');
  const SelectTrigger = (_props: { id?: string }): null => null;
  const SelectValue = (): null => null;
  const SelectContent = (_props: { children?: ReactNode }): null => null;
  const SelectItem = (_props: { value: string; children?: ReactNode }): null => null;
  const Select = ({ value, onValueChange, children }: { value?: string; onValueChange: (value: string) => void; children?: ReactNode }) => {
    const options: { value: string; label: ReactNode }[] = [];
    let id: string | undefined;
    const walk = (nodes: ReactNode): void => {
      React.Children.forEach(nodes, (child) => {
        if (!React.isValidElement<{ id?: string; value?: string; children?: ReactNode }>(child)) return;
        if (child.type === SelectItem) options.push({ value: child.props.value ?? '', label: child.props.children });
        else {
          if (child.type === SelectTrigger) id = child.props.id;
          walk(child.props.children);
        }
      });
    };
    walk(children);
    return (
      <select id={id} value={value ?? ''} onChange={(e) => onValueChange(e.target.value)}>
        <option value="" />
        {options.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>
    );
  };
  return { Select, SelectTrigger, SelectValue, SelectContent, SelectItem };
});

// Dialog 的 shim：开着才渲染，并且像真的一样 portal 到 body——所以下面的
// 查找都从 document.body 出发（弹窗里的控件不在 container 里）。
vi.mock('@/renderer/shared/components/ui/dialog', async () => {
  const { createPortal } = await import('react-dom');
  const pass = ({ children }: { children?: ReactNode }) => <>{children}</>;
  return {
    Dialog: ({ open, children }: { open: boolean; children?: ReactNode }) => (open ? createPortal(<div role="dialog">{children}</div>, document.body) : null),
    DialogContent: ({ children, ...rest }: { children?: ReactNode }) => <div {...rest}>{children}</div>,
    DialogHeader: pass,
    DialogTitle: ({ children, ...rest }: { children?: ReactNode }) => <h2 {...rest}>{children}</h2>,
    DialogDescription: pass,
    DialogFooter: pass,
  };
});

vi.mock('@/renderer/shared/components/ui/label', () => ({
  Label: ({ children, ...rest }: React.LabelHTMLAttributes<HTMLLabelElement>) => <label {...rest}>{children}</label>,
}));

// asChild 时真 Button 是把样式并到子元素上、不另出 <button>（「关于」的仓库链接是
// 一个 <a>）；shim 照此只渲染子元素——否则 asChild 会落到 DOM 上，React 会告警。
vi.mock('@/renderer/shared/components/ui/button', () => ({
  Button: ({ children, asChild, ...props }: React.ButtonHTMLAttributes<HTMLButtonElement> & { asChild?: boolean }) =>
    asChild ? children : (
      <button type="button" {...props}>
        {children}
      </button>
    ),
}));

vi.mock('@/renderer/shared/components/ui/badge', () => ({
  Badge: ({ children }: { children: ReactNode }) => <span>{children}</span>,
}));

vi.mock('lucide-react', () => {
  const Icon = () => <span aria-hidden />;
  return {
    ArrowLeftIcon: Icon,
    BotIcon: Icon,
    CpuIcon: Icon,
    FolderIcon: Icon,
    SlidersHorizontalIcon: Icon,
    ChevronRightIcon: Icon,
    XIcon: Icon,
    EyeIcon: Icon,
    EyeOffIcon: Icon,
    PencilIcon: Icon,
    Trash2Icon: Icon,
    PlusIcon: Icon,
    LoaderIcon: Icon,
    RotateCcwIcon: Icon,
    FolderOpenIcon: Icon,
    InfoIcon: Icon,
    ExternalLinkIcon: Icon,
    Maximize2Icon: Icon,
    CircleHelpIcon: Icon,
  };
});

import { allByTestId, byTestId, queryByTestId, rowAction } from '@/renderer/shared/lib/__tests__/anchors';
import { PROMPT_MAX_BYTES } from '@/renderer/main-window/components/settings';
import { SettingsPage } from '../settings-page';

const config: WayangConfig = {
  providers: { main: { type: 'openai-compatible', baseURL: 'https://api.example.com/v1', apiKey: 'k' } },
  models: { fast: { provider: 'main', name: 'gpt-fast' } },
  controller: { model: 'fast' },
  worker: { model: 'fast', maxConcurrency: 3, toolChoice: 'auto', maxTurns: 12 },
  workers: { 'claude-code': { type: 'claude-code', description: '第三方编码 agent' } },
  tavilyApiKey: 'tvly',
  skillsDirs: ['/Users/me/skills'],
  idleTimeoutMs: 1800000,
  signalWindowSize: 2000,
  permission: { globalAllowedDirs: ['/Users/me/projects'], sensitiveMode: 'ask', approvalMemory: 'task' },
  logging: { maxFileSizeBytes: 10485760, maxFiles: 3 },
};

let root: Root | null = null;
let container: HTMLElement | null = null;

beforeEach(() => {
  (globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  // 每个用例从干净的调用记录开始（「没保存过」的断言不能被上一个用例污染）。
  hoisted.readConfig.mockReset().mockResolvedValue({ config, desktop: { defaultWorkerWorkspace: '/Users/me/work' } });
  hoisted.saveConfig.mockReset().mockResolvedValue({ applied: [], restartRequired: [], booted: false });
  hoisted.restartServer.mockReset().mockResolvedValue({ sessionId: 'preview' });
  hoisted.getAppInfo.mockReset().mockResolvedValue({
    version: '1.0.0',
    workspace: { controllerWorkspace: '/home/me', defaultWorkerWorkspace: '/home/me/.agents/wayang-workspace', home: '/home/me' },
  });
  toast.mockReset();
  toast.success.mockReset();
  toast.error.mockReset();
  toast.loading.mockReset();
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  // 按型号的记忆是模块级的：每个用例从「什么都没记」开始。
  saveRoleModelMemory({});
});

afterEach(() => {
  act(() => root?.unmount());
  container?.remove();
  root = null;
  container = null;
});

// 找元素一律用 data-testid（见 lib/__tests__/anchors），不按可见文案或 aria-label 找：
// 那些是给用户看的，改一次测试就得跟着改。输入框靠 label[for] 关联找——那是无障碍契约。
const button = (id: string): HTMLButtonElement => byTestId(id) as HTMLButtonElement;
/** 某一行（provider / 模型 / worker）上的动作按钮。 */
const rowButton = (id: string, rowId: string): HTMLButtonElement => rowAction(id, rowId) as HTMLButtonElement;
type Group = 'models' | 'agent' | 'workspace' | 'advanced' | 'about';
const navButton = (group: Group): HTMLButtonElement => button(`nav-${group}`);

/** 按标签找控件。只认带 for 的表单标签——卡片里的只读字段也有同名标签，但没有关联控件。 */
const controlFor = (label: string): HTMLElement => {
  const htmlFor = Array.from(document.body.querySelectorAll('label')).find((el) => el.textContent === label && el.hasAttribute('for'))?.getAttribute('for');
  const control = htmlFor ? document.getElementById(htmlFor) : null;
  if (!control) throw new Error(`control not found for label: ${label}`);
  return control;
};
const inputFor = (label: string): HTMLInputElement => {
  const control = controlFor(label);
  if (!(control instanceof HTMLInputElement)) throw new Error(`input not found for label: ${label}`);
  return control;
};
const selectFor = (label: string): HTMLSelectElement => {
  const control = controlFor(label);
  if (!(control instanceof HTMLSelectElement)) throw new Error(`select not found for label: ${label}`);
  return control;
};
/** 一行（DraftRow，按 testId 找）里的第一个输入框：行标签没有 for，走不了 controlFor。 */
const inputIn = (row: Element): HTMLInputElement => {
  const input = row.querySelector('input');
  if (!(input instanceof HTMLInputElement)) throw new Error('input not found in row');
  return input;
};
/** 页面里文字以 `title` 开头的分区标题（h3）。 */
const sectionTitle = (title: string): HTMLElement => {
  const heading = Array.from(document.body.querySelectorAll('h3')).find((el) => el.textContent?.startsWith(title));
  if (!heading) throw new Error(`section title not found: ${title}`);
  return heading;
};

const typeInto = (input: HTMLInputElement, value: string): void => {
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
};

const typeIntoTextarea = (textarea: HTMLTextAreaElement, value: string): void => {
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(textarea, value);
    textarea.dispatchEvent(new Event('input', { bubbles: true }));
  });
};

/** 设置页里一个角色的提示词文本域（Agent 分组两张卡各一行）。 */
const promptArea = (role: 'controller' | 'puppet'): HTMLTextAreaElement => byTestId(`prompt-${role}`, container!) as HTMLTextAreaElement;

const click = (el: Element): void => {
  act(() => el.dispatchEvent(new MouseEvent('click', { bubbles: true })));
};

/** 当前打开的弹窗（没有则 null）。 */
const openDialog = (): HTMLElement | null => document.body.querySelector('[role="dialog"]') as HTMLElement | null;

/** 提交弹窗里的表单（回车 / 点主按钮走的是同一条路）。 */
const submitDialog = (): void => {
  const form = openDialog()?.querySelector('form');
  if (!form) throw new Error('no form in the open dialog');
  act(() => form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })));
};

/** 等异步的保存 / 报错落定（useAutoSaveAction 的 catch/finally 在 promise 之后）。 */
const settle = (): Promise<void> => act(async () => undefined);

/** 最近一次提交给后端的配置。 */
const lastSaved = async (): Promise<WayangConfig> => {
  await settle();
  const call = hoisted.saveConfig.mock.calls.at(-1);
  if (!call) throw new Error('saveConfig was not called');
  return call[0] as WayangConfig;
};

describe('SettingsPage', () => {
  it('mounts and switches through every group without an update loop', async () => {
    await act(async () => {
      root!.render(<SettingsPage onClose={() => undefined} />);
    });
    // 首屏：模型分组（默认）——只有 provider 与模型，模型绑定在 Agent 分组。
    expect(queryByTestId('models-group', container!)).not.toBeNull();
    expect(queryByTestId('agent-controller', container!)).toBeNull();

    for (const group of ['agent', 'workspace', 'advanced', 'about', 'models'] as const) {
      act(() => navButton(group).click());
    }
    expect(queryByTestId('agent-controller', container!)).toBeNull();

    act(() => navButton('agent').click());
    expect(queryByTestId('agent-controller', container!)).not.toBeNull();
    expect(hoisted.saveConfig).not.toHaveBeenCalled();
  });

  it('the About group shows the version from the main process and the repository link — config or no config', async () => {
    // 「关于」不读配置：配置读失败了它照常显示。
    hoisted.readConfig.mockRejectedValue(new Error('envelope unreadable'));
    await act(async () => {
      root!.render(<SettingsPage onClose={() => undefined} />);
    });
    act(() => navButton('about').click());
    await settle();
    expect(hoisted.getAppInfo).toHaveBeenCalledTimes(1);
    expect(byTestId('about-version', container!).textContent).toBe('版本 1.0.0');
    expect(queryByTestId('settings-about', container!)!.querySelector('[data-slot="wayang-mark"]')).not.toBeNull();
    // 仓库地址是一个普通链接：外链由 SecurityGuard 的 will-navigate 交给系统浏览器。
    // 不能走 target=_blank（window.open 在这个应用里一律被拒）。
    const repo = byTestId('about-repo', container!) as HTMLAnchorElement;
    expect(repo.getAttribute('href')).toBe('https://github.com/pgYou/wayang');
    expect(repo.hasAttribute('target')).toBe(false);
  });

  it('renders the loaded config values, not placeholders', async () => {
    await act(async () => {
      root!.render(<SettingsPage onClose={() => undefined} />);
    });
    act(() => navButton('agent').click());
    // Puppet 默认参数是只读的两行（不是输入框）：值是后端给的配置值。Puppet 卡里
    // 另外两行——模型下拉、提示词文本域——是可以改的。最大并发不在这张卡上（issue #163）。
    expect(byTestId('agent-puppet', container!)!.querySelector('label[for]')!.textContent).toBe('Worker 模型');
    for (const row of ['puppet-max-turns', 'puppet-tool-choice']) {
      expect(queryByTestId(row, container!)!.querySelector('input, textarea, select')).toBeNull();
    }
    expect(queryByTestId('puppet-max-concurrency', container!)).toBeNull();
    expect(queryByTestId('puppet-max-turns', container!)!.textContent).toMatch(/12/);
    // 工具选择显示人话，不把配置值 auto 摆给用户（issue #163）。
    const toolChoice = queryByTestId('puppet-tool-choice', container!)!.textContent ?? '';
    expect(toolChoice).toContain('模型自行决定');
    expect(toolChoice).not.toMatch(/\bauto\b/);
  });

  it('puppet defaults are read-only on the page; editing happens in a dialog', async () => {
    await act(async () => {
      root!.render(<SettingsPage onClose={() => undefined} />);
    });
    act(() => navButton('agent').click());
    // 这两项在页面里是只读的（卡里的模型下拉、提示词文本域，以及第三方 worker 卡片里的
    // 输入框，都是另一回事）。
    for (const row of ['puppet-max-turns', 'puppet-tool-choice']) {
      expect(queryByTestId(row, container!)!.querySelector('input, textarea, select')).toBeNull();
    }
    // 默认参数的「编辑」在 Puppet 卡的标题行上。
    expect(queryByTestId('agent-puppet', container!)!.contains(button('puppet-defaults-edit'))).toBe(true);

    click(button('puppet-defaults-edit'));
    expect(queryByTestId('puppet-defaults-dialog')).not.toBeNull();
    // 弹窗里的第一个输入框就是「最大轮数」（第三个字段是下拉，不是 input）。不能按 label
    // 全局找：Agent 页上第三方 worker 卡片也有一个带 for 的「最大轮数」。
    const maxTurns = () => queryByTestId('puppet-defaults-dialog')!.querySelector('input') as HTMLInputElement;
    expect(maxTurns().value).toBe('12');
    expect(button('dialog-submit').disabled).toBe(true);
    // 小数不合法：原因就近显示，保存不点亮。
    typeInto(maxTurns(), '2.5');
    expect(queryByTestId('puppet-defaults-dialog')!.textContent).toContain('最大轮数需为正整数，留空表示不限');
    expect(button('dialog-submit').disabled).toBe(true);

    typeInto(maxTurns(), '20');
    submitDialog();
    // 表单只管轮数与工具选择：最大并发原样留在配置里。
    expect(await lastSaved()).toEqual({ ...config, worker: { ...config.worker, maxTurns: 20 } });
    expect(openDialog()).toBeNull();
  });

  it('groups models under a collapsible provider card; the model bindings live on the Agent page', async () => {
    await act(async () => {
      root!.render(<SettingsPage onClose={() => undefined} />);
    });
    // provider 卡片内直接列出其模型；模型绑定不在这页。
    expect(container!.querySelector('[data-testid="model-card"][data-id="fast"]')).not.toBeNull();
    expect(queryByTestId('agent-controller', container!)).toBeNull();
    const toggle = container!.querySelector('[data-testid="provider-toggle"][data-id="main"]') as HTMLButtonElement;
    // 卡片默认展开：点一下收起，再点开。
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    act(() => toggle.click());
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    act(() => toggle.click());
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    // Agent 分组从上到下：Controller 卡、Puppet 卡、第三方 worker（issue 120）。
    act(() => navButton('agent').click());
    const position = (id: string): number => Array.from(container!.querySelectorAll('[data-testid]')).indexOf(byTestId(id, container!));
    expect(position('agent-controller')).toBeGreaterThanOrEqual(0);
    expect(position('agent-controller')).toBeLessThan(position('agent-puppet'));
    expect(position('agent-puppet')).toBeLessThan(position('agent-workers'));
  });

  it('the Agent page is two cards — Controller and Puppet — each with its model and its prompt row', async () => {
    await act(async () => {
      root!.render(<SettingsPage onClose={() => undefined} />);
    });
    act(() => navButton('agent').click());
    // 每张卡：模型下拉在上，提示词行在下。旧的「模型绑定」「Puppet 默认参数」两张卡不再有。
    const controller = byTestId('agent-controller', container!)!;
    const puppet = byTestId('agent-puppet', container!)!;
    expect(controller.contains(selectFor('Controller 模型'))).toBe(true);
    expect(controller.contains(promptArea('controller'))).toBe(true);
    expect(puppet.contains(selectFor('Worker 模型'))).toBe(true);
    expect(puppet.contains(byTestId('puppet-max-turns', container!))).toBe(true);
    expect(puppet.contains(promptArea('puppet'))).toBe(true);
    expect(queryByTestId('agent-bindings', container!)).toBeNull();
    expect(queryByTestId('agent-puppet-defaults', container!)).toBeNull();
    // 提示词需重启生效：行标签带重启徽标。没改动时没有保存 / 取消。
    expect(byTestId('agent-prompt-controller', container!).textContent).toContain('重启生效');
    expect(allByTestId('save-bar-save')).toHaveLength(0);
  });

  it('a prompt is appended: typing shows the save bar, saving writes controller.prompt verbatim (trailing newline kept), clearing removes it', async () => {
    await act(async () => {
      root!.render(<SettingsPage onClose={() => undefined} />);
    });
    act(() => navButton('agent').click());
    typeIntoTextarea(promptArea('controller'), '汇报先给结论。\n');
    expect(allByTestId('save-bar-save')).toHaveLength(1);
    // 字节数跟着草稿走，按 UTF-8 计（一个汉字三个字节；末尾换行也算，保存时原样写入）。
    expect(byTestId('prompt-controller-bytes', container!).textContent).toBe('22 / 8192 字节');
    click(button('save-bar-save'));
    // 所见即所存（issue #161）：末尾换行留在 controller.prompt 里；同一节里的其他字段不动。
    expect(await lastSaved()).toEqual({ ...config, controller: { ...config.controller, prompt: '汇报先给结论。\n' } });
    // 草稿与已提交值严格相等，保存条收起。
    expect(promptArea('controller').value).toBe('汇报先给结论。\n');
    expect(allByTestId('save-bar-save')).toHaveLength(0);

    // 清空后保存 = 恢复默认：这个键删掉。
    typeIntoTextarea(promptArea('controller'), '');
    click(button('save-bar-save'));
    expect(await lastSaved()).toEqual(config);
  });

  it('a whitespace-only prompt (a lone newline, or spaces) saves as "cleared": the key is removed', async () => {
    await act(async () => {
      root!.render(<SettingsPage onClose={() => undefined} />);
    });
    act(() => navButton('agent').click());
    for (const blank of ['\n', '   ']) {
      typeIntoTextarea(promptArea('controller'), blank);
      expect(allByTestId('save-bar-save')).toHaveLength(1);
      click(button('save-bar-save'));
      expect(await lastSaved()).toEqual(config);
      expect(allByTestId('save-bar-save')).toHaveLength(0);
    }
  });

  it('额外请求参数 sits on both cards right under 思考强度; saving writes the role\'s requestParams, clearing removes it', async () => {
    await act(async () => {
      root!.render(<SettingsPage onClose={() => undefined} />);
    });
    act(() => navButton('agent').click());
    const controller = byTestId('agent-controller', container!)!;
    const puppet = byTestId('agent-puppet', container!)!;
    const controllerRow = byTestId('agent-request-params-controller', container!)!;
    const puppetRow = byTestId('agent-request-params-puppet', container!)!;
    expect(controller.contains(controllerRow)).toBe(true);
    expect(puppet.contains(puppetRow)).toBe(true);
    // 紧跟思考强度：模型 → 思考强度 → 额外请求参数 → 提示词。
    const position = (id: string): number => Array.from(container!.querySelectorAll('[data-testid]')).indexOf(byTestId(id, container!));
    expect(position('agent-reasoning-effort-controller')).toBeLessThan(position('agent-request-params-controller'));
    expect(position('agent-request-params-controller')).toBeLessThan(position('agent-prompt-controller'));

    const area = byTestId('agent-request-params-controller-input', container!) as HTMLTextAreaElement;
    typeIntoTextarea(area, '{"enable_thinking": false}');
    expect(allByTestId('save-bar-save')).toHaveLength(1);
    click(button('save-bar-save'));
    expect(await lastSaved()).toEqual({ ...config, controller: { ...config.controller, requestParams: { enable_thinking: false } } });
    expect(area.value).toBe('{\n  "enable_thinking": false\n}');
    expect(allByTestId('save-bar-save')).toHaveLength(0);

    // 清空后保存：这个键删掉。
    typeIntoTextarea(area, '');
    click(button('save-bar-save'));
    expect(await lastSaved()).toEqual(config);
    expect(allByTestId('save-bar-save')).toHaveLength(0);
  });

  it('switching a role\'s model swaps its effort and extra params per model — no dialog, restored on the way back', async () => {
    const two: WayangConfig = {
      ...config,
      models: { ...config.models, other: { provider: 'main', name: 'gpt-other' } },
      controller: { model: 'fast', reasoningEffort: 'high', requestParams: { enable_thinking: false } },
    };
    hoisted.readConfig.mockResolvedValue({ config: two, desktop: { defaultWorkerWorkspace: '/Users/me/work' } });
    await act(async () => {
      root!.render(<SettingsPage onClose={() => undefined} />);
    });
    act(() => navButton('agent').click());
    const switchTo = (value: string) => act(async () => {
      const select = selectFor('Controller 模型');
      select.value = value;
      select.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await switchTo('other');
    // 设置按型号记着，不会丢：不弹确认框，卡片上紧挨着的两行直接显示结果。
    expect(openDialog()).toBeNull();
    expect(await lastSaved()).toEqual({ ...two, controller: { model: 'other' } });
    expect(selectFor('思考强度').value).toBe(' ');
    expect((byTestId('agent-request-params-controller-input', container!) as HTMLTextAreaElement).value).toBe('');

    await switchTo('fast');
    expect(await lastSaved()).toEqual(two);
    // gpt-fast 不在内置型号表里：还原出来的 high 失效，提示重新选择。
    expect(selectFor('思考强度').value).toBe('');
    expect((byTestId('agent-request-params-controller-input', container!) as HTMLTextAreaElement).value).toBe('{\n  "enable_thinking": false\n}');
  });

  it('Enter at the end of the prompt row inserts a newline that stays — nothing aligns the draft back (issue #161)', async () => {
    await act(async () => {
      root!.render(<SettingsPage onClose={() => undefined} />);
    });
    act(() => navButton('agent').click());
    typeIntoTextarea(promptArea('controller'), '汇报先给结论。');
    click(button('save-bar-save'));
    expect(await lastSaved()).toEqual({ ...config, controller: { ...config.controller, prompt: '汇报先给结论。' } });
    expect(allByTestId('save-bar-save')).toHaveLength(0);

    // 光标在末尾按 Enter：草稿变成「已提交值 + 换行」。改前这一步会被对齐 effect 当场撤掉。
    typeIntoTextarea(promptArea('controller'), '汇报先给结论。\n');
    expect(promptArea('controller').value).toBe('汇报先给结论。\n');
    expect(allByTestId('save-bar-save')).toHaveLength(1);
    // 再按一次也一样留得住。
    typeIntoTextarea(promptArea('controller'), '汇报先给结论。\n\n');
    expect(promptArea('controller').value).toBe('汇报先给结论。\n\n');
    expect(allByTestId('save-bar-save')).toHaveLength(1);

    // 空框里直接按 Enter 同理。
    typeIntoTextarea(promptArea('puppet'), '\n');
    expect(promptArea('puppet').value).toBe('\n');
  });

  it('a failed save keeps the save bar, shows the reason, and drops neither the text nor its trailing newline', async () => {
    await act(async () => {
      root!.render(<SettingsPage onClose={() => undefined} />);
    });
    act(() => navButton('agent').click());
    hoisted.saveConfig.mockRejectedValueOnce(new Error('磁盘已满'));
    typeIntoTextarea(promptArea('controller'), '汇报先给结论。\n');
    click(button('save-bar-save'));
    await settle();
    await settle();
    expect(await lastSaved()).toEqual({ ...config, controller: { ...config.controller, prompt: '汇报先给结论。\n' } });
    expect(allByTestId('save-bar-save')).toHaveLength(1);
    expect(byTestId('save-bar-error', container!).textContent).toContain('磁盘已满');
    expect(promptArea('controller').value).toBe('汇报先给结论。\n');
  });

  it('the zoom dialog shares the draft with the row: closing (关闭) keeps the text in the row; 保存 submits and closes on success', async () => {
    await act(async () => {
      root!.render(<SettingsPage onClose={() => undefined} />);
    });
    act(() => navButton('agent').click());
    // 关闭：放大弹窗里改了又关，文字留在页内文本域，什么都不提交；保存条随之出现。
    click(byTestId('prompt-puppet-zoom', container!));
    typeIntoTextarea(byTestId('prompt-puppet-zoom-text') as HTMLTextAreaElement, '草稿\n');
    expect(promptArea('puppet').value).toBe('草稿\n');
    expect(button('dialog-cancel').textContent).toBe('关闭');
    click(button('dialog-cancel'));
    expect(openDialog()).toBeNull();
    expect(promptArea('puppet').value).toBe('草稿\n');
    expect(allByTestId('save-bar-save')).toHaveLength(1);
    expect(hoisted.saveConfig).not.toHaveBeenCalled();

    // 保存：提交这一行，原样写入（末尾换行保留），成功后弹窗自己关。
    click(byTestId('prompt-puppet-zoom', container!));
    click(button('dialog-submit'));
    expect(await lastSaved()).toEqual({ ...config, worker: { ...config.worker, prompt: '草稿\n' } });
    expect(openDialog()).toBeNull();
    expect(allByTestId('save-bar-save')).toHaveLength(0);
    expect(promptArea('puppet').value).toBe('草稿\n');
  });

  it('over the byte limit a prompt cannot be saved, and the reason is shown next to it', async () => {
    await act(async () => {
      root!.render(<SettingsPage onClose={() => undefined} />);
    });
    act(() => navButton('agent').click());
    typeIntoTextarea(promptArea('controller'), 'x'.repeat(PROMPT_MAX_BYTES + 1));
    expect(byTestId('save-bar-error').textContent).toBe(`提示词 ${PROMPT_MAX_BYTES + 1} 字节，超过 ${PROMPT_MAX_BYTES} 字节的上限`);
    expect(button('save-bar-save').disabled).toBe(true);
    expect(byTestId('prompt-controller-bytes', container!).textContent).toBe(`${PROMPT_MAX_BYTES + 1} / ${PROMPT_MAX_BYTES} 字节`);
  });

  it('a third-party worker has its own prompt in its form; a collapsed card says so', async () => {
    const tuned: WayangConfig = {
      ...config,
      workers: { 'claude-code': { type: 'claude-code', description: '第三方编码 agent', prompt: '提交前先跑 lint。' } },
    };
    hoisted.readConfig.mockResolvedValue({ config: tuned, desktop: {} });
    await act(async () => {
      root!.render(<SettingsPage onClose={() => undefined} />);
    });
    act(() => navButton('agent').click());
    // 卡片收起时标一下「含提示词」（徽标在折叠按钮里）；展开后表单里的值就是配置行上的 prompt。
    const toggle = byTestId('worker-toggle', container!);
    expect(toggle.textContent).not.toContain('含提示词');
    click(toggle);
    expect(toggle.textContent).toContain('含提示词');
    click(toggle);
    const prompt = byTestId('worker-prompt', container!) as HTMLTextAreaElement;
    expect(prompt.value).toBe('提交前先跑 lint。');
    // 随卡片自己的保存条一起提交。
    typeIntoTextarea(prompt, '提交前先跑 lint。不要提交。');
    click(button('save-bar-save'));
    expect(await lastSaved()).toEqual({
      ...tuned,
      workers: { 'claude-code': { type: 'claude-code', description: '第三方编码 agent', prompt: '提交前先跑 lint。不要提交。' } },
    });
  });

  it('renaming a bound model carries the bindings over to the new name', async () => {
    await act(async () => {
      root!.render(<SettingsPage onClose={() => undefined} />);
    });
    click(rowButton('model-edit', 'fast'));
    expect(queryByTestId('model-edit-dialog')).not.toBeNull();
    expect(inputFor('显示名称').value).toBe('fast');
    // 改条目名 = 重命名。编辑已有模型不强制填上下文窗口（留空按 256K）：
    // 只改名称就能保存，controller / worker 的绑定跟着指向新名字。
    typeInto(inputFor('显示名称'), 'sonnet');
    expect(button('dialog-submit').disabled).toBe(false);
    submitDialog();
    expect(await lastSaved()).toEqual(renameModel(config, 'fast', 'sonnet'));
    // 保存成功后弹窗自己关上。
    expect(openDialog()).toBeNull();
  });

  it('protects a provider with models and flags deleted role bindings', async () => {
    await act(async () => {
      root!.render(<SettingsPage onClose={() => undefined} />);
    });
    click(rowButton('provider-delete', 'main'));
    await settle();
    expect(byTestId('provider-delete-error', container!).textContent).toContain('该 provider 下还有模型（fast）');
    expect(hoisted.saveConfig).not.toHaveBeenCalled();

    click(rowButton('model-delete', 'fast'));
    expect(await lastSaved()).toMatchObject({
      controller: { model: { removedModelKey: 'fast' } },
      worker: { model: { removedModelKey: 'fast' } },
    });
    act(() => navButton('agent').click());
    expect(selectFor('Controller 模型').value).toBe('');
    expect(byTestId('agent-controller', container!).textContent).toContain('模型「fast」已删除');
  });

  it('editing a provider opens a dialog — the card itself stays read-only', async () => {
    await act(async () => {
      root!.render(<SettingsPage onClose={() => undefined} />);
    });
    expect(container!.querySelector('input')).toBeNull();
    click(rowButton('provider-edit', 'main'));
    expect(queryByTestId('provider-edit-dialog')).not.toBeNull();
    // 卡片里没有冒出输入框：表单只在弹窗里。
    expect(container!.querySelector('input')).toBeNull();
    // 名称、Base URL、API Key——名称也能改（改名即重命名，引用它的地方一起改）。
    expect(queryByTestId('provider-edit-dialog')!.querySelectorAll('input')).toHaveLength(3);
    const key = inputFor('API Key');
    expect(key.type).toBe('password');
    // 页面的只读卡片上也有一个显隐开关：点的是弹窗里的这一个。
    click(byTestId('secret-reveal', queryByTestId('provider-edit-dialog')!));
    expect(key.type).toBe('text');
    // 没改动时保存不点亮。
    expect(button('dialog-submit').disabled).toBe(true);

    typeInto(inputFor('API Key'), 'k-rotated');
    submitDialog();
    expect(await lastSaved()).toEqual({ ...config, providers: { main: { ...config.providers.main, apiKey: 'k-rotated' } } });
    expect(openDialog()).toBeNull();
  });

  it('renaming a provider carries its models and every reference over to the new name', async () => {
    await act(async () => {
      root!.render(<SettingsPage onClose={() => undefined} />);
    });
    click(rowButton('provider-edit', 'main'));
    expect(inputFor('名称').value).toBe('main');
    typeInto(inputFor('名称'), 'hub');
    submitDialog();
    // 夹具里 controller 与 worker 都绑着 main 名下的 fast：改名后原样可用。
    const expected = renameProvider(config, 'main', 'hub');
    expect(expected.models?.fast.provider).toBe('hub');
    expect(expected.controller.model).toBe('fast');
    expect(await lastSaved()).toEqual(expected);
    expect(openDialog()).toBeNull();
  });

  it('adding a provider opens a dialog; cancel closes it without saving anything', async () => {
    await act(async () => {
      root!.render(<SettingsPage onClose={() => undefined} />);
    });
    click(button('provider-add'));
    expect(queryByTestId('provider-add-dialog')).not.toBeNull();
    // 名称、Base URL、API Key 三个字段。
    expect(queryByTestId('provider-add-dialog')!.querySelectorAll('label[for]')).toHaveLength(3);
    expect(button('dialog-submit').disabled).toBe(true);

    // 名称和已有的重复：原因就近显示，仍然不能提交。
    typeInto(inputFor('名称'), 'main');
    typeInto(inputFor('Base URL'), 'https://hub.example/v1');
    typeInto(inputFor('API Key'), 'sk-hub');
    expect(queryByTestId('provider-add-dialog')!.textContent).toContain('provider 名称「main」已存在');
    expect(button('dialog-submit').disabled).toBe(true);
    click(button('dialog-cancel'));
    expect(openDialog()).toBeNull();
    expect(hoisted.saveConfig).not.toHaveBeenCalled();

    click(button('provider-add'));
    typeInto(inputFor('名称'), 'hub');
    typeInto(inputFor('Base URL'), 'https://hub.example/v1');
    typeInto(inputFor('API Key'), 'sk-hub');
    submitDialog();
    expect(await lastSaved()).toEqual({
      ...config,
      providers: { ...config.providers, hub: { type: 'openai-compatible', baseURL: 'https://hub.example/v1', apiKey: 'sk-hub' } },
    });
    expect(openDialog()).toBeNull();
  });

  it('the add-model dialog exposes the request params', async () => {
    await act(async () => {
      root!.render(<SettingsPage onClose={() => undefined} />);
    });
    click(button('model-add'));
    expect(queryByTestId('model-add-dialog')).not.toBeNull();
    // 弹窗里摆着这五个字段（靠 label 关联找控件）。
    for (const label of ['显示名称', '模型 ID', '上下文窗口（tokens）', '最大输出 tokens', '温度']) {
      expect(controlFor(label).tagName).toBe('INPUT');
    }
    click(button('dialog-cancel'));
    expect(openDialog()).toBeNull();
  });

  // 高级配置（issue #153 续篇）：走真实的模型弹窗——勾档位、写映射、保存——再确认小卡和角色卡的下拉跟着变。
  it('高级配置: a model added with hand-written reasoning levels and map becomes selectable on the role card', async () => {
    await act(async () => {
      root!.render(<SettingsPage onClose={() => undefined} />);
    });
    click(button('model-add'));
    typeInto(inputFor('显示名称'), 'toggle');
    typeInto(inputFor('模型 ID'), 'my-model');
    act(() => { inputFor('模型 ID').dispatchEvent(new FocusEvent('focusout', { bubbles: true })); });
    // 默认收起；这个模型 ID 没有内置推荐，点开后什么都没勾。
    expect(queryByTestId('model-reasoning-body')).toBeNull();
    click(byTestId('model-reasoning-toggle'));
    expect(byTestId('model-reasoning-levels-source').textContent).toMatch(/^未设置/);
    for (const level of ['disabled', 'enabled']) {
      const field = byTestId('model-reasoning-add') as HTMLInputElement;
      typeInto(field, level);
      act(() => { field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); });
    }
    typeIntoTextarea(
      controlFor('推理参数映射') as HTMLTextAreaElement,
      '{"disabled": {"enable_thinking": false}, "enabled": {"enable_thinking": true}}',
    );
    submitDialog();
    const map = { disabled: { enable_thinking: false }, enabled: { enable_thinking: true } };
    expect(await lastSaved()).toMatchObject({
      models: { toggle: { provider: 'main', name: 'my-model', contextWindowTokens: 128 * 1024, reasoning: { levels: ['disabled', 'enabled'], map } } },
    });
    expect(openDialog()).toBeNull();
    // 小卡上能看到合并后的档位，手改过会注明。
    expect(document.body.querySelector('[data-testid="model-card"][data-id="toggle"]')?.textContent).toContain('disabled / enabled（手动）');

    // Controller 绑到它：思考强度下拉列出的是这个模型的档位。
    act(() => navButton('agent').click());
    await act(async () => {
      const select = selectFor('Controller 模型');
      select.value = 'toggle';
      select.dispatchEvent(new Event('change', { bubbles: true }));
    });
    expect([...selectFor('思考强度').options].map((o) => o.textContent)).toEqual(['', '模型厂商默认', 'disabled', 'enabled']);
  });

  it('高级配置: a registered model starts from the built-in recommendation and saves nothing unless something is touched', async () => {
    await act(async () => {
      root!.render(<SettingsPage onClose={() => undefined} />);
    });
    click(rowButton('model-edit', 'fast'));
    click(byTestId('model-reasoning-toggle'));
    // gpt-x 没有内置推荐：没有档位、没有映射，两项都显示为未设置。
    expect(byTestId('model-reasoning-levels-source').textContent).toMatch(/^未设置/);
    expect((controlFor('推理参数映射') as HTMLTextAreaElement).value).toBe('');
    typeInto(inputFor('模型 ID'), 'hy3');
    expect(allByTestId('model-reasoning-level-none')).toHaveLength(0);
    act(() => { inputFor('模型 ID').dispatchEvent(new FocusEvent('focusout', { bubbles: true })); });
    expect(allByTestId('model-reasoning-level-none')).toHaveLength(1);
    expect(byTestId('model-reasoning-levels-source').textContent).toBe('来自内置推荐');
    expect(JSON.parse((controlFor('推理参数映射') as HTMLTextAreaElement).placeholder)).toEqual({
      none: { reasoning_effort: 'no_think' },
      low: { reasoning_effort: 'low' },
      high: { reasoning_effort: 'high' },
    });
    submitDialog();
    // 只改了 ID：条目里不出现 reasoning，推荐照常生效。
    const saved = await lastSaved();
    expect(saved.models!.fast).not.toHaveProperty('reasoning');
    expect(saved.models!.fast.name).toBe('hy3');
  });

  it('restores the custom model profile on blur after saving another model ID', async () => {
    const custom = { levels: ['custom'], map: { custom: { budget: 900 } } };
    const initial = { ...config, models: { fast: { ...config.models!.fast, name: 'custom-a', reasoning: custom } } };
    hoisted.readConfig.mockResolvedValue({ config: initial, desktop: { defaultWorkerWorkspace: '/Users/me/work' } });
    await act(async () => { root!.render(<SettingsPage onClose={() => undefined} />); });
    const blurName = () => act(() => { inputFor('模型 ID').dispatchEvent(new FocusEvent('focusout', { bubbles: true })); });
    click(rowButton('model-edit', 'fast'));
    typeInto(inputFor('模型 ID'), 'hy3');
    expect(queryByTestId('model-reasoning-level-custom')).not.toBeNull();
    blurName();
    expect(queryByTestId('model-reasoning-level-custom')).toBeNull();
    submitDialog();
    expect((await lastSaved()).models!.fast.name).toBe('hy3');
    click(rowButton('model-edit', 'fast'));
    typeInto(inputFor('模型 ID'), 'custom-a');
    blurName();
    submitDialog();
    expect((await lastSaved()).models!.fast.reasoning).toEqual(custom);
  });

  it('save feedback goes through toasts: a short one when it hot-applied, a sticky one with a restart button otherwise', async () => {
    await act(async () => {
      root!.render(<SettingsPage onClose={() => undefined} />);
    });
    // 热更生效（改绑定是即时提交；模型绑定在 Agent 分组）。
    act(() => navButton('agent').click());
    hoisted.saveConfig.mockResolvedValueOnce({ applied: ['update_controller_model'], restartRequired: [], booted: false });
    const binding = selectFor('Controller 模型');
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')!.set!.call(binding, 'fast');
      binding.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await settle();
    // 反馈走 toast，按 toast 的 id 认是哪一条；文案是给用户看的，不在这里钉。
    expect(toast.success).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ id: 'config-applied' }));

    // 有需要重启才生效的项：常驻提示说清是哪个设置、要点重启，带「重启」按钮。
    hoisted.saveConfig.mockResolvedValueOnce({ applied: [], restartRequired: ['worker.maxTurns（需重启生效）'], booted: false });
    act(() => {
      binding.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await settle();
    expect(toast).toHaveBeenCalledWith(
      '「最大轮数」修改已保存，需要重启应用内核生效。',
      expect.objectContaining({ id: 'config-restart-required', description: '配置项：worker.maxTurns', duration: Infinity }),
    );
    const call = toast.mock.calls.at(-1) as unknown as [string, { action: { onClick: (event: { preventDefault: () => void }) => void } }];
    // 点「重启」：拦下 sonner「点完自动关闭」的默认行为——这条提示要原地变成
    // 「正在重启…」，再变成结果，不能跟着消失；重启期间按钮不再显示（防连点）。
    const event = { preventDefault: vi.fn() };
    call[1].action.onClick(event);
    expect(event.preventDefault).toHaveBeenCalledTimes(1);
    expect(hoisted.restartServer).toHaveBeenCalledTimes(1);
    // 重启过程里不出现「server」：用户看到的是「应用内核」。
    expect(toast.loading).toHaveBeenLastCalledWith('正在重启…', expect.objectContaining({ id: 'config-restart-required', description: '应用内核正在以新配置启动', action: null }));
    await settle();
    expect(toast.success).toHaveBeenLastCalledWith('应用内核已重启', expect.objectContaining({ id: 'config-restart-required' }));
  });

  it('a third-party worker is renamed by editing the name in its card; the save bar only shows once something changed', async () => {
    await act(async () => {
      root!.render(<SettingsPage onClose={() => undefined} />);
    });
    act(() => navButton('agent').click());
    // 卡片展开着，但没有改动：没有保存 / 取消。
    expect(allByTestId('save-bar-save')).toHaveLength(0);
    const name = inputFor('名称');
    expect(name.value).toBe('claude-code');
    typeInto(name, 'claude');
    expect(allByTestId('save-bar-save')).toHaveLength(1);
    // 名称清空不合法：原因就近显示，保存不亮。
    typeInto(name, '');
    expect(byTestId('save-bar-error').textContent).toBe('请填写名称');
    expect(button('save-bar-save').disabled).toBe(true);
    typeInto(name, 'claude');
    click(button('save-bar-save'));
    expect(await lastSaved()).toEqual({ ...config, workers: { claude: config.workers!['claude-code'] } });
  });

  it('lets a third-party worker be edited, not only toggled', async () => {
    await act(async () => {
      root!.render(<SettingsPage onClose={() => undefined} />);
    });
    act(() => navButton('agent').click());
    // 描述是一段给 controller 看的自然语言：文本域，不是单行输入框。
    const description = queryByTestId('worker-card', container!)!.querySelector('textarea');
    expect((description as HTMLTextAreaElement | null)?.value).toBe('第三方编码 agent');
    expect(button('worker-enabled').getAttribute('role')).toBe('switch');
    expect(queryByTestId('worker-add', container!)).not.toBeNull();
  });

  it('a disabled worker row that does not validate says so and cannot be switched on; a valid one can', async () => {
    // 像「导入 CLI 配置」时被置为停用的行：停用的行不参与校验，所以它可以不合法。
    const broken = { ...config, workers: { codex: { type: 'acp', description: 'no command', enable: false } } };
    hoisted.readConfig.mockResolvedValue({ config: broken, desktop: {} });
    await act(async () => {
      root!.render(<SettingsPage onClose={() => undefined} />);
    });
    act(() => navButton('agent').click());
    const switchOf = (): HTMLElement => rowButton('worker-enabled', 'codex');
    // 卡片上先写明它为什么不合法。
    expect(byTestId('worker-disabled-problem', container!).textContent).toContain('workers.codex.command is required');
    // 打开开关 = 启用前校验这一行：不合法就拦下，什么都不提交，开关仍是关的。
    click(switchOf());
    await settle();
    expect(hoisted.saveConfig).not.toHaveBeenCalled();
    expect(switchOf().getAttribute('aria-checked')).toBe('false');
    expect(byTestId('worker-toggle-error', container!).textContent).toContain('workers.codex.command is required');

    // 合法的停用行可以直接启用（重新挂载页面才会重新读配置）。
    const off = { ...config, workers: { codex: { type: 'claude-code', description: 'fine', enable: false } } };
    hoisted.readConfig.mockResolvedValue({ config: off, desktop: {} });
    act(() => root!.unmount());
    root = createRoot(container!);
    await act(async () => {
      root!.render(<SettingsPage onClose={() => undefined} />);
    });
    act(() => navButton('agent').click());
    expect(queryByTestId('worker-disabled-problem', container!)).toBeNull();
    click(rowButton('worker-enabled', 'codex'));
    expect(await lastSaved()).toEqual({ ...off, workers: { codex: { type: 'claude-code', description: 'fine', enable: true } } });
  });

  // --- 切换分组与离开 ---

  it('switching groups takes the shared scroller back to the top', async () => {
    await act(async () => {
      root!.render(<SettingsPage onClose={() => undefined} />);
    });
    // 整页共用一个滚动容器：上一个分组滚到中间，下一个分组不能从那个位置开始。
    const scroller = container!.querySelector<HTMLElement>('.overflow-y-auto')!;
    scroller.scrollTop = 320;
    act(() => navButton('agent').click());
    expect(scroller.scrollTop).toBe(0);
    scroller.scrollTop = 320;
    act(() => navButton('workspace').click());
    expect(scroller.scrollTop).toBe(0);
  });

  it('back with an unsaved prompt asks first: staying keeps the draft, leaving drops it', async () => {
    const onClose = vi.fn();
    await act(async () => {
      root!.render(<SettingsPage onClose={onClose} />);
    });
    act(() => navButton('agent').click());
    typeIntoTextarea(promptArea('controller'), '还没保存的提示词');
    act(() => button('nav-back').click());
    // 没保存就返回会直接丢，所以先问一句；页面还在，什么都没提交。
    expect(onClose).not.toHaveBeenCalled();
    expect(byTestId('settings-leave-dialog').textContent).toContain('有未保存的修改');
    expect(hoisted.saveConfig).not.toHaveBeenCalled();

    click(button('settings-leave-cancel'));
    expect(openDialog()).toBeNull();
    expect(promptArea('controller').value).toBe('还没保存的提示词');

    act(() => button('nav-back').click());
    click(button('settings-leave-confirm'));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(hoisted.saveConfig).not.toHaveBeenCalled();
  });

  it('back with nothing unsaved closes right away — saved, or cancelled back to the committed value', async () => {
    const onClose = vi.fn();
    await act(async () => {
      root!.render(<SettingsPage onClose={onClose} />);
    });
    act(() => navButton('agent').click());
    typeIntoTextarea(promptArea('puppet'), '改了又不要了');
    click(button('save-bar-cancel'));
    act(() => button('nav-back').click());
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(openDialog()).toBeNull();

    typeIntoTextarea(promptArea('puppet'), '保存下来的');
    click(button('save-bar-save'));
    await settle();
    act(() => button('nav-back').click());
    expect(openDialog()).toBeNull();
  });

  // --- 工作区分组 ---

  it('the Workspace group says what the default workspace is for, without saying 默认 twice', async () => {
    hoisted.readConfig.mockResolvedValue({ config, desktop: {} });
    await act(async () => {
      root!.render(<SettingsPage onClose={() => undefined} />);
    });
    act(() => navButton('workspace').click());
    const text = container!.textContent ?? '';
    expect(text).toContain('~/.agents/wayang-workspace');
    // 它是干什么的放在「默认工作区」标签旁的 circleHelp 里（维护者定的原文），不再另起一行说明。
    const label = Array.from(container!.querySelectorAll('label')).find((el) => el.textContent === '默认工作区')!;
    expect(label.parentElement!.querySelector('[data-slot="help-hint"]')).not.toBeNull();
    expect(text).not.toContain('任务没有指定目录时');
    // 用的是默认值：路径本身已经说明，不再包一层「默认（…）」、也不贴「默认」徽标。
    expect(text).not.toContain('默认（');
    expect(text).not.toContain('已自定义');
  });

  it('Skills directories live on the Workspace group and save as a draft; Advanced keeps only the Tavily key', async () => {
    await act(async () => {
      root!.render(<SettingsPage onClose={() => undefined} />);
    });
    act(() => navButton('workspace').click());
    expect(container!.textContent).toContain('Skills 目录');
    const skills = container!.querySelector<HTMLTextAreaElement>('textarea[aria-label="Skills 目录"]')!;
    expect(skills.value).toBe('/Users/me/skills');
    typeIntoTextarea(skills, '/Users/me/skills\n/Users/me/more');
    click(button('save-bar-save'));
    expect((await lastSaved()).skillsDirs).toEqual(['/Users/me/skills', '/Users/me/more']);

    act(() => navButton('advanced').click());
    expect(container!.textContent).not.toContain('Skills 目录');
    expect(container!.textContent).toContain('网页搜索 API Key');
    expect(inputIn(byTestId('advanced-tavily', container!)).placeholder).toBe('请输入 Tavily API Key');
  });

  // --- 用词 ---

  it('the Models group is titled 模型服务; the puppet rows read 最大轮数 / 工具选择', async () => {
    await act(async () => {
      root!.render(<SettingsPage onClose={() => undefined} />);
    });
    expect(byTestId('models-group', container!).textContent).toContain('模型服务');
    expect(byTestId('models-group', container!).textContent).not.toContain('Providers');
    act(() => navButton('agent').click());
    expect(byTestId('puppet-max-turns', container!).textContent).toContain('最大轮数');
    expect(byTestId('puppet-tool-choice', container!).textContent).toContain('工具选择');
    expect(byTestId('agent-puppet', container!).textContent).not.toContain('Max turns');
    expect(byTestId('agent-puppet', container!).textContent).not.toContain('Tool choice');
  });

  // --- 高级页 · 运行参数（issue #163） ---

  it('Advanced: 最大并发 lives under 运行参数, hot-applies on save, and is validated in place', async () => {
    await act(async () => {
      root!.render(<SettingsPage onClose={() => undefined} />);
    });
    act(() => navButton('advanced').click());
    const maxConcurrency = byTestId('advanced-max-concurrency', container!);
    expect(inputIn(maxConcurrency).value).toBe('3');
    // 最大并发热生效：这一行没有重启徽标，保存后是「已保存并生效」的短提示。
    expect(maxConcurrency.textContent).not.toContain('重启生效');
    // 真实 server 会把热更成功的字段列在 applied 里；mock 默认是空的，这里给上。
    hoisted.saveConfig.mockResolvedValueOnce({ applied: ['worker.maxConcurrency'], restartRequired: [], booted: false });
    typeInto(inputIn(maxConcurrency), '5');
    click(button('save-bar-save'));
    expect((await lastSaved()).worker.maxConcurrency).toBe(5);
    await settle();
    expect(toast.success).toHaveBeenLastCalledWith('已保存并生效', expect.objectContaining({ id: 'config-applied' }));

    // 必填：清空不合法，原因就近显示，保存不点亮——取消照常可用，一键还原成已提交的值。
    typeInto(inputIn(maxConcurrency), '');
    expect(maxConcurrency.textContent).toContain('最大并发需为正整数');
    expect(button('save-bar-save').disabled).toBe(true);
    expect(button('save-bar-cancel').disabled).toBe(false);
    click(button('save-bar-cancel'));
    expect(inputIn(maxConcurrency).value).toBe('5');
    expect(queryByTestId('save-bar-save')).toBeNull();
  });

  it('Advanced: 运行参数 is a mixed section — the restart badge sits on the two restart-only rows, not on the title', async () => {
    await act(async () => {
      root!.render(<SettingsPage onClose={() => undefined} />);
    });
    act(() => navButton('advanced').click());
    // 运行参数：标题行只有标题（分区标题不加说明入口，维护者定）；空闲超时 / 信号窗口两行各自带徽标。
    expect(sectionTitle('运行参数').textContent).toBe('运行参数');
    expect(sectionTitle('运行参数').querySelector('[data-slot="help-hint"]')).toBeNull();
    expect(byTestId('advanced-idle-timeout', container!).textContent).toContain('重启生效');
    expect(byTestId('advanced-signal-window', container!).textContent).toContain('重启生效');
    // 任何分区标题旁都没有问号：说明只给字段。
    for (const title of ['集成', '运行参数', '日志滚动']) expect(sectionTitle(title).querySelector('[data-slot="help-hint"]')).toBeNull();
    // 集成 / 日志滚动整区重启生效：徽标留在标题行。
    expect(sectionTitle('集成').textContent).toContain('重启生效');
    expect(sectionTitle('日志滚动').textContent).toContain('重启生效');
  });

  it('Advanced: labels carry no code field names, and a help icon explains the field on hover', async () => {
    await act(async () => {
      root!.render(<SettingsPage onClose={() => undefined} />);
    });
    act(() => navButton('advanced').click());
    const text = container!.textContent ?? '';
    for (const code of ['（idleTimeoutMs', '（signalWindowSize', '（maxFileSizeBytes', '（maxFiles']) expect(text).not.toContain(code);
    for (const label of ['最大并发', '空闲超时', '信号窗口大小', '单文件上限', '保留文件数']) expect(text).toContain(label);

    // 悬停「空闲超时」旁的问号：浮层挂在 body 上（不被卡片裁切），说出默认值；Esc 关掉。
    const hint = byTestId('advanced-idle-timeout', container!).querySelector('[data-slot="help-hint"]')!;
    act(() => hint.dispatchEvent(new Event('pointerover', { bubbles: true })));
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 250));
    });
    const tip = document.querySelector<HTMLElement>('[role="tooltip"]');
    expect(tip).not.toBeNull();
    expect(container!.contains(tip)).toBe(false);
    expect(tip!.textContent).toContain('默认 30 分钟');
    act(() => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
    expect(document.querySelector('[role="tooltip"]')).toBeNull();
  });

  it('Advanced: help copy is terse — one line on what it means, one on how it takes effect', async () => {
    await act(async () => {
      root!.render(<SettingsPage onClose={() => undefined} />);
    });
    act(() => navButton('advanced').click());
    const tipFor = async (row: string): Promise<string> => {
      act(() => byTestId(row, container!).querySelector('[data-slot="help-hint"]')!.dispatchEvent(new Event('pointerover', { bubbles: true })));
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 250));
      });
      const text = document.querySelector<HTMLElement>('[role="tooltip"]')!.textContent ?? '';
      act(() => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
      return text;
    };
    // 最大并发：维护者给的句式。
    const maxConcurrency = await tipFor('advanced-max-concurrency');
    expect(maxConcurrency).toContain('同一时刻并发的 worker 数，包括所有种类和等待中的 worker。');
    expect(maxConcurrency).toContain('保存后立即生效，运行中的 worker 不受影响。');
    // 每条说明不超过两行、控制在两句话以内：不写成一段。
    for (const row of ['advanced-idle-timeout', 'advanced-signal-window', 'advanced-logging']) {
      const text = await tipFor(row);
      expect(text.length).toBeLessThan(80);
      expect(text).not.toMatch(/[；：].*[；：]/);
    }
  });

  it('Workspace page carries the former 权限 page: 工作区 / 目录 sections, labels without code names, help only where it is needed', async () => {
    await act(async () => {
      root!.render(<SettingsPage onClose={() => undefined} />);
    });
    act(() => navButton('workspace').click());
    // 原权限页整个并进了工作区页（维护者定）：导航里没有「权限」了。
    expect(queryByTestId('nav-permission', container!)).toBeNull();
    const text = container!.textContent ?? '';
    for (const code of ['globalAllowedDirs', 'autoAllowRoots', 'sensitiveDirs', 'extraWorkspaceRoots', 'skillsDirs', '（ask）', '（deny）']) {
      expect(text).not.toContain(code);
    }
    // 「共享访问目录」是全局授权合并后的一行（issue #163：allowedDirs / autoAllowRoots 在 core 里是同一条
    // 规则，合成 globalAllowedDirs 一个字段）；旧的两个标签不再出现。
    expect(text).not.toContain('始终允许');
    expect(text).not.toContain('自动允许根目录');
    // 「工作区」一节：默认工作区 + 额外可用工作区；「目录」一节从上到下：共享访问目录 / 敏感目录 /
    // 敏感目录策略 / Skills 目录（原独立的 Skills 目录一节并了进来）。
    const rowsOf = (title: string): (string | null)[] =>
      [...sectionTitle(title).closest('section')!.querySelectorAll('label')].map((el) => el.textContent);
    expect(rowsOf('工作区')).toEqual(['默认工作区', '额外可用工作区']);
    expect(rowsOf('目录')).toEqual(['共享访问目录', '敏感目录', '敏感目录策略', 'Skills 目录']);
    // 下拉项是人话。这两个下拉没挂 for（FieldLabel 的既有做法），按标签找到所在行。
    const optionsBeside = (label: string): (string | null)[] =>
      [...Array.from(container!.querySelectorAll('label')).find((el) => el.textContent === label)!.parentElement!.parentElement!.querySelectorAll('option')].map(
        (o) => o.textContent,
      );
    expect(optionsBeside('敏感目录策略')).toEqual(['', '询问', '直接拒绝']);
    expect(text).not.toContain('访问敏感目录时');
    // 带说明入口的只有默认工作区 / 额外可用工作区 / 共享访问目录——三条文案都是维护者亲自定的原文
    // （2026-12-29），钉住不被改写；敏感目录和它的策略挨着就自解释，不带。
    const labelled = [...container!.querySelectorAll('[data-slot="help-hint"]')].map((el) => el.parentElement!.querySelector('label')!.textContent);
    expect(labelled).toEqual(['默认工作区', '额外可用工作区', '共享访问目录']);
    for (const title of ['工作区', '目录']) expect(sectionTitle(title).querySelector('[data-slot="help-hint"]')).toBeNull();
    const hoverHint = async (index: number): Promise<string> => {
      act(() => [...container!.querySelectorAll('[data-slot="help-hint"]')][index].dispatchEvent(new Event('pointerover', { bubbles: true })));
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 250));
      });
      const tip = document.querySelector<HTMLElement>('[role="tooltip"]')!.textContent ?? '';
      act(() => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
      return tip;
    };
    expect(await hoverHint(0)).toBe('无明确工作区任务的默认工作目录。');
    expect(await hoverHint(1)).toBe('Controller 和 Worker默认只能在用户目录以及子目录下工作。');
    expect(await hoverHint(2)).toBe('所有worker在工作区外，额外可以读写的目录（读写触发自动审计）。');
    // 默认工作区的说明只在 circleHelp 里，不再另起一行。
    expect(text).not.toContain('任务没有指定目录时');
    // 每行的占位示例按用途给。
    const placeholders = [...container!.querySelectorAll('textarea')].map((el) => (el as HTMLTextAreaElement).placeholder);
    expect(placeholders).toEqual(['/codev\n/Volumes/data/code', '/Users/me/projects\n/Users/me/work', '/Users/me/src/myapp/secrets', '一行一个：\n/Users/me/skills']);
    // Skills 目录仍在（目录一节里），保存写 skillsDirs；共享访问目录保存写的是合并后的字段，不再碰旧的任何一个键。
    const textareas = [...container!.querySelectorAll('textarea')] as HTMLTextAreaElement[];
    expect(textareas[3].value).toBe('/Users/me/skills');
    expect(textareas[1].value).toBe('/Users/me/projects');
    typeIntoTextarea(textareas[1], '/Users/me/projects\n/Users/me/shared');
    click(button('save-bar-save'));
    expect((await lastSaved()).permission).toEqual({
      globalAllowedDirs: ['/Users/me/projects', '/Users/me/shared'],
      sensitiveMode: 'ask',
      approvalMemory: 'task',
    });
  });

  it('Advanced page: the 策略 section (审批记忆) lives here now, at the very top, with a help icon and no code names', async () => {
    await act(async () => {
      root!.render(<SettingsPage onClose={() => undefined} />);
    });
    act(() => navButton('advanced').click());
    const text = container!.textContent ?? '';
    expect(text).not.toContain('（task）');
    expect(text).not.toContain('（off）');
    const strategy = sectionTitle('策略').closest('section')!;
    expect([...strategy.querySelectorAll('label')].map((el) => el.textContent)).toEqual(['审批记忆']);
    expect(sectionTitle('策略').querySelector('[data-slot="help-hint"]')).toBeNull();
    expect([...strategy.querySelectorAll('option')].map((o) => o.textContent)).toEqual(['', '同任务内记住', '每次都问']);
    // 整节重启生效，排在最前（集成之前）。
    expect(sectionTitle('策略').textContent).toContain('重启生效');
    expect([...container!.querySelectorAll('h3')][0].textContent).toContain('策略');
  });


  it('Agent: the fields you cannot read off the label carry a help icon; model rows and titles do not', async () => {
    await act(async () => {
      root!.render(<SettingsPage onClose={() => undefined} />);
    });
    act(() => navButton('agent').click());
    // 一张卡里带说明入口的字段，按出现顺序（取标签文字，不带徽标）。
    const labelledHints = (el: Element): (string | undefined)[] =>
      [...el.querySelectorAll('[data-slot="help-hint"]')].map((hint) => hint.parentElement!.querySelector('label')?.textContent);
    expect(labelledHints(byTestId('agent-controller', container!))).toEqual(['额外请求参数']);
    expect(labelledHints(byTestId('agent-puppet', container!))).toEqual(['额外请求参数', '最大轮数', '工具选择']);
    // 第三方 worker（claude-code）展开的表单：只有能力标签带说明。
    expect(labelledHints(byTestId('agent-workers', container!))).toEqual(['能力标签']);
    // 「提示词」不加：文本域的 placeholder 已经说清了。
    for (const role of ['controller', 'puppet']) expect(labelledHints(byTestId(`agent-prompt-${role}`, container!))).toEqual([]);
    for (const title of ['Controller', 'Puppet', '第三方 Worker']) expect(sectionTitle(title).querySelector('[data-slot="help-hint"]')).toBeNull();

    // 悬停 Puppet「最大轮数」旁的问号：说出留空的含义。
    act(() => byTestId('puppet-max-turns', container!).querySelector('[data-slot="help-hint"]')!.dispatchEvent(new Event('pointerover', { bubbles: true })));
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 250));
    });
    expect(document.querySelector<HTMLElement>('[role="tooltip"]')!.textContent).toContain('单个任务最多跑多少轮，留空不限。');
  });

  it('a restart-only change is named in the toast; several are counted; the restart never says server', async () => {
    await act(async () => {
      root!.render(<SettingsPage onClose={() => undefined} />);
    });
    act(() => navButton('advanced').click());
    const idleTimeout = () => inputIn(byTestId('advanced-idle-timeout', container!));

    hoisted.saveConfig.mockResolvedValueOnce({ applied: [], restartRequired: ['idleTimeoutMs（需重启生效）'], booted: false });
    typeInto(idleTimeout(), '600000');
    click(button('save-bar-save'));
    await settle();
    expect(toast).toHaveBeenLastCalledWith(
      '「空闲超时」修改已保存，需要重启应用内核生效。',
      expect.objectContaining({ id: 'config-restart-required', description: '配置项：idleTimeoutMs', duration: Infinity }),
    );

    // 两项：标题报数量，description 按「设置名（字段路径）」列出；查不到设置名的直接给字段路径。
    hoisted.saveConfig.mockResolvedValueOnce({
      applied: [],
      restartRequired: ['idleTimeoutMs（需重启生效）', 'logging（日志配置）', 'models.fast.name 被清空（热更通道只能改不能删，需重启生效）'],
      booted: false,
    });
    typeInto(idleTimeout(), '900000');
    click(button('save-bar-save'));
    await settle();
    const [title, options] = toast.mock.calls.at(-1) as [string, { description: string }];
    expect(title).toBe('3 项设置修改已保存，需要重启应用内核生效。');
    expect(options.description).toContain('空闲超时（idleTimeoutMs）');
    expect(options.description).toContain('日志滚动（logging）');
    expect(options.description).toContain('models.fast.name');

    // 整条重启流程（提示 → 正在重启 → 已重启）里没有「server」字样。
    const call = toast.mock.calls.at(-1) as unknown as [string, { action: { onClick: (event: { preventDefault: () => void }) => void } }];
    call[1].action.onClick({ preventDefault: vi.fn() });
    await settle();
    const said = JSON.stringify([toast.mock.calls, toast.loading.mock.calls, toast.success.mock.calls, toast.error.mock.calls]);
    expect(said).not.toContain('server');
  });
});
