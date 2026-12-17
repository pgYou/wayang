import { useEffect, useRef } from 'react';
import {
  $createParagraphNode,
  $createTextNode,
  $getSelection,
  $getRoot,
  $isRangeSelection,
  $isTextNode,
  COMMAND_PRIORITY_HIGH,
  KEY_BACKSPACE_COMMAND,
  KEY_ENTER_COMMAND,
  KEY_ESCAPE_COMMAND,
  mergeRegister,
} from 'lexical';
import { useLexicalComposerContext } from '@lexical/react/LexicalComposerContext';
import { $isSkillMentionNode } from './SkillMentionNode';
import { $toSendText } from './serialize';
import { decideEnter, decideEscape } from './key-handling';
import { isComposing, watchComposition } from './composition';

/** 一份草稿：发送文本，和能原样恢复（含引用块）的编辑器状态；没有内容时 `state` 为 null。 */
export interface PromptEditorValue {
  text: string;
  state: string | null;
}

export interface EditorCommandsPluginProps {
  /** 外面的草稿（UI store 里的那份）。编辑器跟着它恢复或清空。 */
  value: PromptEditorValue;
  onChange: (next: PromptEditorValue) => void;
  onSubmit: (text: string) => void;
  onCancel: () => void;
  busy: boolean;
  /** 忙碌时 Enter 仍然发送（消息排进待处理区）。 */
  submitWhileLoading: boolean;
  disabled: boolean;
}

/**
 * 编辑器自己的按键与草稿同步（issue 128 2.8、2.9）。候选面板的按键在 TriggerMenuPlugin
 * 里以更高的优先级先消费，走到这里的 Enter、Esc 一定是在面板关着的时候按下的。
 */
export function EditorCommandsPlugin({ value, onChange, onSubmit, onCancel, busy, submitWhileLoading, disabled }: EditorCommandsPluginProps) {
  const [editor] = useLexicalComposerContext();
  // 命令处理器只注册一次，回调读 ref 里的最新值。
  const onChangeRef = useRef(onChange);
  const onSubmitRef = useRef(onSubmit);
  const onCancelRef = useRef(onCancel);
  const busyRef = useRef(busy);
  const queueRef = useRef(submitWhileLoading);
  const disabledRef = useRef(disabled);
  onChangeRef.current = onChange;
  onSubmitRef.current = onSubmit;
  onCancelRef.current = onCancel;
  busyRef.current = busy;
  queueRef.current = submitWhileLoading;
  disabledRef.current = disabled;

  // 最近一次对外生效的草稿；外面传回来的和它一样，说明是自己的回声，不用恢复。
  const publishedRef = useRef<PromptEditorValue | undefined>(undefined);
  // 恢复草稿那一次更新不是用户输入，不发布。
  const skipNextPublishRef = useRef(false);
  // 组合期间压下的发布。
  const pendingPublishRef = useRef(false);

  useEffect(() => {
    const publish = (): void => {
      pendingPublishRef.current = false;
      const state = editor.getEditorState();
      const text = state.read($toSendText);
      const next: PromptEditorValue = { text, state: text.trim().length > 0 ? JSON.stringify(state.toJSON()) : null };
      publishedRef.current = next;
      onChangeRef.current(next);
    };
    return mergeRegister(
      watchComposition(editor, () => {
        // Safari 上 compositionend 之后才提交最后一个字，推一帧再读。
        pendingPublishRef.current = true;
        requestAnimationFrame(publish);
      }),
      editor.registerUpdateListener(({ dirtyElements, dirtyLeaves }) => {
        if (skipNextPublishRef.current) {
          skipNextPublishRef.current = false;
          return;
        }
        if (isComposing(editor)) {
          pendingPublishRef.current = true;
          return;
        }
        // 只是光标移动：内容没变，不用发布。
        if (dirtyElements.size === 0 && dirtyLeaves.size === 0) return;
        publish();
      }),
      editor.registerCommand(
        KEY_ENTER_COMMAND,
        (event) => {
          const decision = decideEnter({
            panelOpen: false,
            shiftKey: event?.shiftKey ?? false,
            isComposing: isComposing(editor) || event?.isComposing === true,
            canSubmit: !disabledRef.current && editor.getEditorState().read($toSendText).trim().length > 0,
            busy: busyRef.current,
            submitWhileLoading: queueRef.current,
          });
          // 换行交给编辑器默认行为。
          if (decision === 'newline') return false;
          // 发送，或吞掉（没有可发的文本、忙碌且不允许排队）：都不插段落。
          event?.preventDefault();
          if (decision === 'submit') onSubmitRef.current(editor.getEditorState().read($toSendText).trim());
          return true;
        },
        COMMAND_PRIORITY_HIGH,
      ),
      editor.registerCommand(
        KEY_ESCAPE_COMMAND,
        () => {
          if (decideEscape({ panelOpen: false, busy: busyRef.current }) !== 'cancel') return false;
          onCancelRef.current();
          return true;
        },
        COMMAND_PRIORITY_HIGH,
      ),
      editor.registerCommand(
        KEY_BACKSPACE_COMMAND,
        (event) => {
          let handled = false;
          editor.update(
            () => {
              const selection = $getSelection();
              if (!$isRangeSelection(selection) || !selection.isCollapsed() || selection.anchor.type !== 'text') return;
              const node = selection.anchor.getNode();
              // 光标紧跟在「引用块 + 空格」的后面：一次退格把空格和块一起删掉。
              if (!$isTextNode(node) || $isSkillMentionNode(node)) return;
              if (node.getTextContent() !== ' ' || selection.anchor.offset !== 1) return;
              const chip = node.getPreviousSibling();
              if (!$isSkillMentionNode(chip)) return;
              chip.remove();
              node.remove();
              // 删完段落可能空了（Lexical 会另起一个空段落）：把光标放到全文的末尾。
              const last = $getRoot().getLastChild();
              if (last) last.selectEnd();
              else $getRoot().append($createParagraphNode().append($createTextNode(''))).selectEnd();
              handled = true;
            },
            { discrete: true },
          );
          if (!handled) return false;
          event?.preventDefault();
          return true;
        },
        COMMAND_PRIORITY_HIGH,
      ),
    );
  }, [editor]);

  // 草稿跟着外面走：换会话被清空、重挂载时恢复（引用块随编辑器状态原样回来）。
  // 面板插件也可能在恢复之后立刻跑一次更新监听，所以「跳过一次发布」只认紧接着的那一次。
  useEffect(() => {
    const published = publishedRef.current;
    if (published !== undefined && published.state === value.state && published.text === value.text) return;
    const incoming = value.state;
    publishedRef.current = { text: value.text, state: value.state };
    skipNextPublishRef.current = true;
    const applyEmpty = (): void => {
      editor.update(
        () => {
          const root = $getRoot();
          root.clear();
          // 没有编辑器状态却有文本（旧版本留下的草稿）：按纯文字放回去。
          root.append($createParagraphNode().append($createTextNode(incoming === null ? value.text : '')));
        },
        { discrete: true },
      );
    };
    if (incoming === null) {
      applyEmpty();
      return;
    }
    try {
      editor.setEditorState(editor.parseEditorState(incoming));
    } catch {
      // 状态坏了（旧版本、被改过的 JSON）：当空草稿处理。
      applyEmpty();
    }
  }, [editor, value.state, value.text]);

  useEffect(() => {
    editor.setEditable(!disabled);
  }, [editor, disabled]);

  return null;
}
