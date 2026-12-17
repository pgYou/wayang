// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import {
  $createLineBreakNode,
  $createParagraphNode,
  $createTextNode,
  $getRoot,
  $isElementNode,
  ParagraphNode,
  createEditor,
  type EditorConfig,
  type LexicalEditor,
} from 'lexical';
import { $createSkillMentionNode, $isSkillMentionNode, SkillMentionNode } from '../SkillMentionNode';
import { $toSendText } from '../serialize';

/**
 * 引用块节点与发送文本（issue 128 2.2、2.4）。无头编辑器：不挂 DOM，只验证节点行为与序列化。
 */
const EDITOR_NODES = [SkillMentionNode, ParagraphNode];

function headlessEditor(): LexicalEditor {
  return createEditor({ namespace: 'skill-mention-test', nodes: EDITOR_NODES, onError: (error) => { throw error; } });
}

// 无头编辑器的 `update` 默认是异步的（攒到微任务里执行）；测试里一律用 discrete 同步落盘，
// 紧接着的 `read` 才看得到改动。

/** 「按 [release-check] 检查」：文字、引用块、文字。 */
function $seed(): void {
  $getRoot().clear().append(
    $createParagraphNode().append(
      $createTextNode('按 '),
      $createSkillMentionNode('release-check', '发布前检查'),
      $createTextNode(' 检查'),
    ),
  );
}

/** 种子内容里的那个引用块（按类型找，不按位置：往旁边插过文字后位置会变）。 */
function $chip(): SkillMentionNode {
  let found: SkillMentionNode | undefined;
  for (const block of $getRoot().getChildren()) {
    if (!$isElementNode(block)) continue;
    for (const child of block.getChildren()) {
      if ($isSkillMentionNode(child)) found = child;
    }
  }
  if (!found) throw new Error('seed has no chip');
  return found;
}

describe('SkillMentionNode', () => {
  it('is a token text node whose text is the skill name, atomic at both ends', () => {
    const editor = headlessEditor();
    editor.update(() => {
      $seed();
      const chip = $chip();
      expect(chip.getTextContent()).toBe('release-check');
      expect(chip.getMode()).toBe('token');
      expect(chip.isTextEntity()).toBe(true);
      expect(chip.canInsertTextBefore()).toBe(false);
      expect(chip.canInsertTextAfter()).toBe(false);
      expect(chip.getName()).toBe('release-check');
    }, { discrete: true });
  });

  it('renders as one span whose first child is the label text, with the name as a data attribute', () => {
    const editor = headlessEditor();
    let dom: HTMLElement | undefined;
    editor.update(() => {
      $seed();
      dom = $chip().createDOM({ namespace: 't', theme: {} } as EditorConfig);
    }, { discrete: true });
    expect(dom?.tagName).toBe('SPAN');
    expect(dom?.className).toBe('wayang-mention');
    expect(dom?.getAttribute('data-mention-skill')).toBe('release-check');
    expect(dom?.getAttribute('spellcheck')).toBe('false');
    expect(dom?.textContent).toBe('release-check');
    // 图标只能走 CSS：第一个子节点必须是文字，光标位置才不会错。
    expect(dom?.firstChild?.nodeType).toBe(Node.TEXT_NODE);
  });

  it('round-trips through editor-state JSON — the draft restores its chips', () => {
    const editor = headlessEditor();
    editor.update(() => $seed(), { discrete: true });
    const json = JSON.stringify(editor.getEditorState().toJSON());
    expect(json).toContain('"skill-mention"');
    expect(json).toContain('"description":"发布前检查"');
    editor.setEditorState(editor.parseEditorState(json));
    editor.getEditorState().read(() => {
      expect($toSendText()).toBe('按 @skill release-check 检查');
      expect($chip().getName()).toBe('release-check');
    });
  });
});

describe('$toSendText', () => {
  it('sends a chip as "@skill 名字" and everything else as plain text', () => {
    const editor = headlessEditor();
    editor.update(() => $seed(), { discrete: true });
    editor.getEditorState().read(() => {
      expect($toSendText()).toBe('按 @skill release-check 检查');
    });
  });

  it('separates block nodes with a newline', () => {
    const editor = headlessEditor();
    editor.update(() => {
      $getRoot().clear().append(
        $createParagraphNode().append($createTextNode('第一行')),
        $createParagraphNode().append($createSkillMentionNode('deploy'), $createTextNode(' 一下')),
      );
    }, { discrete: true });
    editor.getEditorState().read(() => {
      expect($toSendText()).toBe('第一行\n@skill deploy 一下');
    });
  });

  it('turns a line-break node (Shift+Enter) into a newline', () => {
    const editor = headlessEditor();
    editor.update(
      () => {
        $getRoot().clear().append(
          $createParagraphNode().append($createTextNode('第一行'), $createLineBreakNode(), $createTextNode('第二行')),
        );
      },
      { discrete: true },
    );
    editor.getEditorState().read(() => {
      expect($toSendText()).toBe('第一行\n第二行');
    });
  });

  it('is the empty string for an empty editor', () => {
    const editor = headlessEditor();
    editor.getEditorState().read(() => {
      expect($toSendText()).toBe('');
    });
  });

  it('keeps a chip whole when text is inserted next to it', () => {
    const editor = headlessEditor();
    editor.update(() => {
      $seed();
      $chip().insertBefore($createTextNode('先'));
      $chip().insertAfter($createTextNode('后'));
    }, { discrete: true });
    editor.getEditorState().read(() => {
      expect($chip().getTextContent()).toBe('release-check');
      expect($toSendText()).toBe('按 先@skill release-check后 检查');
    });
  });
});
