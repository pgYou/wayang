// @vitest-environment happy-dom
import { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { $getSelection, $getRoot, $isRangeSelection, type LexicalEditor, type LexicalNode } from 'lexical';
import { $toSendText } from '../serialize';
import { PromptEditor } from '../PromptEditor';
import type { PromptEditorValue } from '../EditorCommandsPlugin';
import type { TriggerCategory } from '../trigger';
import { SkillCatalogProvider, type SkillSummary } from '../use-skill-catalog';

/**
 * 编辑器测试的公共工具（issue 128）：从 DOM 上拿到 Lexical 编辑器实例，模拟输入和按键。
 * Lexical 会把实例挂在可编辑区元素上（`__lexicalEditor`），composer 那一层不暴露 ref 也拿得到。
 */

export const SKILLS = [
  { name: 'release-check', description: '发布前检查' },
  { name: 'deploy', description: 'Deploy the release' },
];

/** 按键事件：`key` 和 `code` 都给上，Lexical 靠它们把 DOM 按键映射成命令。 */
export const KEY = {
  enter: { key: 'Enter', code: 'Enter' },
  shiftEnter: { key: 'Enter', code: 'Enter', shiftKey: true },
  escape: { key: 'Escape', code: 'Escape' },
  down: { key: 'ArrowDown', code: 'ArrowDown' },
  up: { key: 'ArrowUp', code: 'ArrowUp' },
  left: { key: 'ArrowLeft', code: 'ArrowLeft' },
  right: { key: 'ArrowRight', code: 'ArrowRight' },
  tab: { key: 'Tab', code: 'Tab' },
  backspace: { key: 'Backspace', code: 'Backspace' },
} as const;

export function contentEditable(container: HTMLElement | Document = document): HTMLElement {
  const element = container.querySelector('[data-testid="prompt-editor"]');
  if (!element) throw new Error(`prompt editor is not mounted; container has ${container.childNodes.length} child node(s), html: ${'innerHTML' in container ? String(container.innerHTML).slice(0, 200) : '(document)'}`);
  return element as HTMLElement;
}

export function editorOf(container: HTMLElement | Document = document): LexicalEditor {
  const element = contentEditable(container);
  const editor = (element as unknown as { __lexicalEditor?: LexicalEditor | null }).__lexicalEditor;
  if (!editor) throw new Error('the prompt editor has no Lexical editor on its root element yet');
  return editor;
}

/** 模拟用户在光标处输入文字。没有光标（编辑器还没被点过）就输入到全文末尾。 */
export function type(editor: LexicalEditor, text: string): void {
  act(() => {
    editor.update(
      () => {
        let selection = $getSelection();
        if (!$isRangeSelection(selection)) selection = $getRoot().selectEnd();
        selection.insertText(text);
      },
      { discrete: true },
    );
  });
}

/** 在光标处插入节点（引用块等）。没有光标就插到全文末尾。 */
export function insert(editor: LexicalEditor, build: () => LexicalNode[]): void {
  act(() => {
    editor.update(
      () => {
        let selection = $getSelection();
        if (!$isRangeSelection(selection)) selection = $getRoot().selectEnd();
        selection.insertNodes(build());
      },
      { discrete: true },
    );
  });
}

/**
 * 在光标处按一个键。Lexical 默认的删除、换行是攒一批再提交的，不是同步落盘，所以按完等
 * 一拍再返回——调用方要 `await`。返回这个按键事件，`defaultPrevented` 说明它有没有被编辑器接管。
 */
export async function press(editor: LexicalEditor, init: KeyboardEventInit): Promise<KeyboardEvent> {
  const element = editor.getRootElement();
  if (!element) throw new Error('the prompt editor has no root element');
  const event = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init });
  await act(async () => {
    element.dispatchEvent(event);
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  return event;
}

/** 编辑器当前的发送文本。 */
export function sendText(editor: LexicalEditor): string {
  return editor.getEditorState().read($toSendText);
}

/** 输入区里全部引用块的名字（按出现顺序）。 */
export function chips(container: HTMLElement): (string | null)[] {
  return [...container.querySelectorAll('.wayang-mention')].map((element) => element.getAttribute('data-mention-skill'));
}

/** Harness 最近一次收到的草稿（编辑器发布出来的那份）。 */
export let latest: PromptEditorValue = { text: '', state: null };
/** 从测试里改草稿（模拟 UI store 被别处改写）。 */
export let setDraft: ((next: PromptEditorValue) => void) | null = null;

/** 重置上面两个句柄：每个用例开始前调一次。 */
export function resetHarness(): void {
  latest = { text: '', state: null };
  setDraft = null;
}

export interface HarnessProps {
  onSubmit: (text: string) => void;
  onCancel: () => void;
  busy?: boolean;
  submitWhileLoading?: boolean;
  disabled?: boolean;
  skills?: readonly SkillSummary[];
  /** 候选面板的类目；不传就是 skill 一类。 */
  categories?: readonly TriggerCategory<SkillSummary>[];
  initialValue?: PromptEditorValue;
}

/** 带草稿状态的编辑器：草稿由 Harness 持有并跟着编辑器发布更新，候选面板挂进 container 里的一个容器。 */
export function Harness({
  onSubmit,
  onCancel,
  busy = false,
  submitWhileLoading = true,
  disabled = false,
  skills = SKILLS,
  categories,
  initialValue = { text: '', state: null },
}: HarnessProps) {
  const [value, update] = useState<PromptEditorValue>(initialValue);
  const [host, setHost] = useState<HTMLDivElement | null>(null);
  setDraft = update;
  return (
    <SkillCatalogProvider initialSkills={skills}>
      <div ref={setHost} data-testid="panel-host" />
      <PromptEditor
        value={value}
        onChange={(next) => {
          latest = next;
          update(next);
        }}
        onSubmit={onSubmit}
        onCancel={onCancel}
        busy={busy}
        submitWhileLoading={submitWhileLoading}
        disabled={disabled}
        placeholder="输入任务"
        panelHost={host}
        categories={categories}
      />
    </SkillCatalogProvider>
  );
}

export type Mounted = { editor: LexicalEditor; container: HTMLElement };

type MountedEditor = Mounted & { unmount: () => void };

/** 挂载一套（创建根节点和容器），返回编辑器；用例结束时调 `unmount`。 */
export function mountEditor(props: HarnessProps): MountedEditor {
  (globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root: Root = createRoot(container);
  act(() => {
    root.render(<Harness {...props} />);
  });
  return {
    editor: editorOf(container),
    container,
    unmount: () => {
      act(() => root.unmount());
      container.remove();
    },
  };
}
