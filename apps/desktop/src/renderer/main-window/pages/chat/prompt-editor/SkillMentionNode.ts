import {
  $applyNodeReplacement,
  TextNode,
  type EditorConfig,
  type LexicalNode,
  type NodeKey,
  type SerializedTextNode,
  type Spread,
} from 'lexical';

/**
 * 输入框里的一个 skill 引用块（issue 128）。继承文本节点并设成 token 模式：光标和选区把
 * 它当一个字，整体选中，两头都不能往里打字。
 *
 * 节点自己的文字是 skill 的名字，也就是气泡里显示的文字；发送时的写法在 serialize.ts。
 * DOM 里只有名字：skill 没有自己的图标，不硬凑一个；文本节点的第一个子节点也必须是文字，
 * 否则光标位置会错（ZCode 的 PromptMentionNode 踩过）。
 */

export type SerializedSkillMentionNode = Spread<
  { name: string; description: string; type: 'skill-mention'; version: 1 },
  SerializedTextNode
>;

export class SkillMentionNode extends TextNode {
  __name: string;
  __description: string;

  constructor(name: string, description = '', key?: NodeKey) {
    super(name, key);
    this.__name = name;
    this.__description = description;
  }

  static getType(): string {
    return 'skill-mention';
  }

  static clone(node: SkillMentionNode): SkillMentionNode {
    return new SkillMentionNode(node.__name, node.__description, node.__key);
  }

  static importJSON(json: SerializedSkillMentionNode): SkillMentionNode {
    return $createSkillMentionNode(json.name, json.description);
  }

  createDOM(config: EditorConfig): HTMLElement {
    const dom = super.createDOM(config);
    dom.className = 'wayang-mention';
    dom.setAttribute('data-mention-skill', this.__name);
    dom.setAttribute('spellcheck', 'false');
    return dom;
  }

  updateDOM(prevNode: this, dom: HTMLElement, config: EditorConfig): boolean {
    const updated = super.updateDOM(prevNode, dom, config);
    if (prevNode.__name !== this.__name) dom.setAttribute('data-mention-skill', this.__name);
    return updated;
  }

  exportJSON(): SerializedSkillMentionNode {
    return {
      ...super.exportJSON(),
      type: 'skill-mention',
      version: 1,
      name: this.__name,
      description: this.__description,
    };
  }

  getName(): string {
    return this.getLatest().__name;
  }

  isTextEntity(): true {
    return true;
  }

  canInsertTextBefore(): false {
    return false;
  }

  canInsertTextAfter(): false {
    return false;
  }
}

export function $createSkillMentionNode(name: string, description = ''): SkillMentionNode {
  const node = new SkillMentionNode(name, description);
  node.setMode('token');
  return $applyNodeReplacement(node);
}

export function $isSkillMentionNode(node: LexicalNode | null | undefined): node is SkillMentionNode {
  return node instanceof SkillMentionNode;
}
