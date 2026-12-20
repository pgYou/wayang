import { forwardRef, useEffect, useImperativeHandle, useState } from 'react';
import { ParagraphNode, type LexicalEditor } from 'lexical';
import { LexicalComposer, type InitialConfigType } from '@lexical/react/LexicalComposer';
import { PlainTextPlugin } from '@lexical/react/LexicalPlainTextPlugin';
import { ContentEditable } from '@lexical/react/LexicalContentEditable';
import { HistoryPlugin } from '@lexical/react/LexicalHistoryPlugin';
import { LexicalErrorBoundary } from '@lexical/react/LexicalErrorBoundary';
import { useLexicalComposerContext } from '@lexical/react/LexicalComposerContext';
import { SkillMentionNode } from './SkillMentionNode';
import { EditorCommandsPlugin, type PromptEditorValue } from './EditorCommandsPlugin';
import { TriggerMenuPlugin } from './TriggerMenuPlugin';
import type { TriggerCategory } from './trigger';
import { useSkillCatalog, type SkillSummary } from './use-skill-catalog';
import './prompt-editor.scss';

export const PROMPT_EDITOR_TEST_ID = 'prompt-editor';

export interface PromptEditorHandle {
  /** 编辑器实例；挂载完成前是 null。 */
  editor: LexicalEditor | null;
  focus: () => void;
}

export interface PromptEditorProps {
  /** 草稿（UI store 里的那份），编辑器跟着它恢复或清空。 */
  value: PromptEditorValue;
  onChange: (next: PromptEditorValue) => void;
  onSubmit: (text: string) => void;
  /** 面板关着时 Esc 且忙碌：停止 controller。 */
  onCancel: () => void;
  busy: boolean;
  /** 忙碌时 Enter 仍然发送（消息排进待处理区）。 */
  submitWhileLoading: boolean;
  disabled?: boolean;
  placeholder: string;
  /** 候选面板挂到哪（composer 的 overlayTop 容器）；null 时面板不打开。 */
  panelHost: HTMLElement | null;
  /** 候选面板的类目；不传就是 skill 一类。 */
  categories?: readonly TriggerCategory<SkillSummary>[];
}

const INITIAL_CONFIG: InitialConfigType = {
  namespace: 'wayang-prompt-editor',
  // 纯文本模式：段落、文字、换行由 Lexical 自带，这里只多注册一个引用块节点。
  nodes: [SkillMentionNode, ParagraphNode],
  theme: { paragraph: 'wayang-prompt-editor-paragraph' },
  onError(error) {
    // 协调出错不能把异常抛进 React 的渲染树：记下来，编辑器保持可用。
    console.error('[prompt-editor]', error);
  },
};

/**
 * composer 的输入区（issue 128 2.1）：Lexical 纯文本模式 + 一个引用块节点，纯文本和引用块
 * 混排。Enter / Esc / 退格与草稿同步在 EditorCommandsPlugin，`/` 候选面板在 TriggerMenuPlugin。
 */
export const PromptEditor = forwardRef<PromptEditorHandle, PromptEditorProps>(function PromptEditor(
  { value, onChange, onSubmit, onCancel, busy, submitWhileLoading, disabled = false, placeholder, panelHost, categories },
  ref,
) {
  const { skills, status } = useSkillCatalog();
  const [editor, setEditor] = useState<LexicalEditor | null>(null);
  useImperativeHandle(ref, () => ({ editor, focus: () => editor?.focus() }), [editor]);

  return (
    <LexicalComposer initialConfig={INITIAL_CONFIG}>
      <EditorBridge onEditor={setEditor} />
      <EditorCommandsPlugin
        value={value}
        onChange={onChange}
        onSubmit={onSubmit}
        onCancel={onCancel}
        busy={busy}
        submitWhileLoading={submitWhileLoading}
        disabled={disabled}
      />
      <TriggerMenuPlugin container={panelHost} skills={skills} status={status} categories={categories} />
      <HistoryPlugin />
      {/* 占位文字是可编辑区的兄弟节点（Lexical 0.54 的做法），靠外层的相对定位叠在文字的位置上。 */}
      <div className="relative">
        <PlainTextPlugin
          contentEditable={
            <ContentEditable
              data-testid={PROMPT_EDITOR_TEST_ID}
              aria-placeholder={placeholder}
              aria-label={placeholder}
              placeholder={<div className="wayang-prompt-editor-placeholder">{placeholder}</div>}
              className="wayang-prompt-editor"
              spellCheck={false}
            />
          }
          ErrorBoundary={LexicalErrorBoundary}
        />
      </div>
    </LexicalComposer>
  );
});

/** 把编辑器实例交给外层（聚焦、测试里驱动输入）。 */
function EditorBridge({ onEditor }: { onEditor: (editor: LexicalEditor) => void }) {
  const [editor] = useLexicalComposerContext();
  useEffect(() => {
    onEditor(editor);
  }, [editor, onEditor]);
  return null;
}
