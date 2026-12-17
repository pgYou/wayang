import type { LexicalEditor } from 'lexical';

/**
 * 「正在用输入法组合」这个标记（issue 128 2.9）。Lexical 0.54 在组合期间不派发按键命令，
 * 但内容变化的通知照发：发布草稿、重算候选面板的插件要自己看这个标记，组合期间先不动。
 */
const composing = new WeakMap<LexicalEditor, boolean>();

export function isComposing(editor: LexicalEditor): boolean {
  return composing.get(editor) === true;
}

/**
 * 监听编辑器根元素的 compositionstart / compositionend，维护上面的标记；返回取消监听的函数。
 * `onEnd` 在组合结束时被调用：组合期间压下的那次发布要在这里补上。
 */
export function watchComposition(editor: LexicalEditor, onEnd?: () => void): () => void {
  const start = (): void => {
    composing.set(editor, true);
  };
  const end = (): void => {
    composing.set(editor, false);
    onEnd?.();
  };
  return editor.registerRootListener((root, previousRoot) => {
    if (previousRoot !== null) {
      previousRoot.removeEventListener('compositionstart', start);
      previousRoot.removeEventListener('compositionend', end);
    }
    if (root !== null) {
      root.addEventListener('compositionstart', start);
      root.addEventListener('compositionend', end);
    }
  });
}
