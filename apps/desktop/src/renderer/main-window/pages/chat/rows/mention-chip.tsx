/**
 * 用户气泡里的 skill 引用块（issue 128 2.11）。和 composer 里的块用同一组类名、同一份样式
 * （prompt-editor.scss 的 `.wayang-mention`），两边看起来一样；这里的只是不可编辑。
 * 气泡的底色比输入框深（sky-soft / grey-2），所以用白底的变体。
 */
export function MentionChip({ name }: { name: string }) {
  return (
    <span className="wayang-mention wayang-mention--on-bubble" data-mention-skill={name} data-testid="mention-chip" data-id={name}>
      {name}
    </span>
  );
}
