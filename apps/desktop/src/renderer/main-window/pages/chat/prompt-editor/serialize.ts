import { $getRoot, $isElementNode, $isLineBreakNode, $isTextNode, type LexicalNode } from 'lexical';
import { $isSkillMentionNode } from './SkillMentionNode';
import { formatSkillToken } from './skill-token';

/**
 * 编辑器 → 发送的文本（issue 128）：引用块发成 `@skill 名字`，其余取文字；Shift+Enter 插入的
 * 换行节点记作 `\n`，块级节点之间也换行。
 * 只能在 `editor.read()` / `editor.update()` 里调用。
 */
export function $toSendText(node: LexicalNode = $getRoot()): string {
  if ($isSkillMentionNode(node)) return formatSkillToken(node.getName());
  if ($isLineBreakNode(node)) return '\n';
  if ($isTextNode(node)) return node.getTextContent();
  if (!$isElementNode(node)) return '';
  const children = node.getChildren();
  return children
    .map((child, index) => $toSendText(child) + (index < children.length - 1 && !child.isInline() ? '\n' : ''))
    .join('');
}
