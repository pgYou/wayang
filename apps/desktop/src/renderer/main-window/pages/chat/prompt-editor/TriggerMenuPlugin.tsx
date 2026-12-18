import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  $createTextNode,
  $getNodeByKey,
  $getSelection,
  $isRangeSelection,
  $isTextNode,
  COMMAND_PRIORITY_CRITICAL,
  KEY_ARROW_DOWN_COMMAND,
  KEY_ARROW_LEFT_COMMAND,
  KEY_ARROW_RIGHT_COMMAND,
  KEY_ARROW_UP_COMMAND,
  KEY_ENTER_COMMAND,
  KEY_ESCAPE_COMMAND,
  KEY_TAB_COMMAND,
  mergeRegister,
} from 'lexical';
import { useLexicalComposerContext } from '@lexical/react/LexicalComposerContext';
import { $createSkillMentionNode, $isSkillMentionNode } from './SkillMentionNode';
import { TRIGGER, filterSkills, findActiveTrigger, stepCategory, type TriggerCategory } from './trigger';
import { isComposing, watchComposition } from './composition';
import { TriggerMenu } from './TriggerMenu';
import type { SkillCatalogStatus, SkillSummary } from './use-skill-catalog';

/** 面板开着时的状态：触发词在哪个文本节点的哪一段、当前类目、过滤出哪些候选、高亮第几个。 */
interface OpenMenu {
  nodeKey: string;
  start: number;
  end: number;
  query: string;
  /** 当前类目在 `categories` 里的下标。 */
  category: number;
  candidates: SkillSummary[];
  index: number;
}

export interface TriggerMenuPluginProps {
  /** 面板挂到哪；composer 还没挂上浮层时是 null，这时不打开面板。 */
  container: HTMLElement | null;
  skills: readonly SkillSummary[];
  status: SkillCatalogStatus;
  /** 面板的类目，引用要稳定；不传就是 skill 一类。 */
  categories?: readonly TriggerCategory<SkillSummary>[];
}

/**
 * `/` 候选面板（issue 128 2.3）。编辑器每次更新后看光标处是不是一个「触发符 + 过滤词」，
 * 是就开着面板并列出候选。面板开着时，方向键、Enter、Tab、Esc 在这里就被消费掉
 * （CRITICAL），到不了「Enter 发送」「Esc 停止」那一层。
 */
export function TriggerMenuPlugin({ container, skills, status, categories }: TriggerMenuPluginProps) {
  const [editor] = useLexicalComposerContext();
  const [open, setOpen] = useState<OpenMenu | null>(null);
  // 命令处理器只注册一次，读的是 ref 里的最新状态。
  const openRef = useRef<OpenMenu | null>(null);
  const defaultCategories = useMemo<readonly TriggerCategory<SkillSummary>[]>(() => [{ id: 'skill', label: 'Skill', items: skills }], [skills]);
  const categoryList = categories ?? defaultCategories;
  const categoriesRef = useRef(categoryList);
  // Esc 关掉的那个触发词（「触发符 + 过滤词」）：同一个词不再自动弹回来。
  const dismissedRef = useRef<string | null>(null);
  categoriesRef.current = categoryList;

  const close = useCallback((): void => {
    openRef.current = null;
    setOpen(null);
  }, []);
  const update = useCallback((next: OpenMenu): void => {
    openRef.current = next;
    setOpen(next);
  }, []);

  /** 某个类目按过滤词筛出来的候选。 */
  const candidatesOf = useCallback((category: number, query: string): SkillSummary[] => {
    return filterSkills(categoriesRef.current[category]?.items ?? [], query);
  }, []);

  /** 换到第 `category` 个类目：过滤词照旧作用在新类目上，高亮回到第一项。键盘和点 tab 都走这里。 */
  const switchTo = useCallback(
    (category: number): void => {
      const state = openRef.current;
      if (state === null || category === state.category || categoriesRef.current[category] === undefined) return;
      update({ ...state, category, candidates: candidatesOf(category, state.query), index: 0 });
    },
    [candidatesOf, update],
  );

  /** 选中一个 skill：删掉触发词，插入引用块和一个空格，光标落在空格后面。键盘和鼠标都走这里。 */
  const commit = useCallback(
    (skill: SkillSummary): void => {
      const state = openRef.current;
      if (state === null) return;
      editor.update(
        () => {
          const node = $getNodeByKey(state.nodeKey);
          if (!node || !$isTextNode(node) || node.getTextContent().length < state.end) return;
          const selection = $getSelection();
          if (!$isRangeSelection(selection)) return;
          selection.setTextNodeRange(node, state.start, node, state.end);
          const space = $createTextNode(' ');
          selection.insertNodes([$createSkillMentionNode(skill.name, skill.description), space]);
          space.selectEnd();
        },
        { discrete: true },
      );
      close();
      requestAnimationFrame(() => editor.focus());
    },
    [editor, close],
  );

  useEffect(() => {
    const recompute = (): void => {
      const previous = openRef.current;
      if (container === null) {
        close();
        return;
      }
      const selection = $getSelection();
      if (!$isRangeSelection(selection) || !selection.isCollapsed() || selection.anchor.type !== 'text') {
        close();
        return;
      }
      const node = selection.anchor.getNode();
      // 光标落在引用块里，或它前面的文本不以触发词结尾：面板关着。
      if (!$isTextNode(node) || $isSkillMentionNode(node)) {
        close();
        return;
      }
      const trigger = findActiveTrigger(node.getTextContent().slice(0, selection.anchor.offset));
      if (!trigger) {
        dismissedRef.current = null;
        close();
        return;
      }
      if (dismissedRef.current === `${TRIGGER}${trigger.query}`) {
        close();
        return;
      }
      // 同一个触发词里切过的类目保留；换了触发词回到第一类。
      const sameWord = previous !== null && previous.nodeKey === node.getKey() && previous.start === trigger.start;
      const category = sameWord ? Math.min(previous.category, categoriesRef.current.length - 1) : 0;
      const candidates = candidatesOf(category, trigger.query);
      // 过滤词没变时保留高亮位置，只在候选变少时收回范围内。
      const index =
        sameWord && previous.query === trigger.query ? Math.min(previous.index, Math.max(candidates.length - 1, 0)) : 0;
      update({
        nodeKey: node.getKey(),
        start: trigger.start,
        end: trigger.end,
        query: trigger.query,
        category,
        candidates,
        index,
      });
    };
    return mergeRegister(
      watchComposition(editor),
      editor.registerUpdateListener(() => {
        if (isComposing(editor)) return;
        editor.read(recompute);
      }),
    );
  }, [editor, container, close, update, candidatesOf]);

  // 类目的候选在面板开着的时候到了（读取完成、换会话后重取）：按当前的过滤词重算一遍。
  useEffect(() => {
    if (openRef.current === null) return;
    const state = openRef.current;
    const candidates = candidatesOf(state.category, state.query);
    update({ ...state, candidates, index: Math.min(state.index, Math.max(candidates.length - 1, 0)) });
  }, [editor, categoryList, status, update, candidatesOf]);

  useEffect(() => {
    const move = (delta: number): void => {
      const state = openRef.current;
      if (state === null || state.candidates.length === 0) return;
      const count = state.candidates.length;
      update({ ...state, index: (state.index + delta + count) % count });
    };
    const selectHighlighted = (): void => {
      const state = openRef.current;
      const skill = state?.candidates[state.index];
      if (state && skill) commit(skill);
    };
    const whenOpen = (event: KeyboardEvent | null | undefined, action: () => void): boolean => {
      if (openRef.current === null) return false;
      event?.preventDefault();
      action();
      return true;
    };
    // ← → 换类目，光标不动。只有一个类目时没什么可换的：不接管，交还给编辑器。
    const step = (event: KeyboardEvent | null | undefined, delta: -1 | 1): boolean => {
      const state = openRef.current;
      const next = state === null ? null : stepCategory(state.category, categoriesRef.current.length, delta);
      if (next === null) return false;
      event?.preventDefault();
      switchTo(next);
      return true;
    };
    return mergeRegister(
      editor.registerCommand(KEY_ARROW_DOWN_COMMAND, (event) => whenOpen(event, () => move(1)), COMMAND_PRIORITY_CRITICAL),
      editor.registerCommand(KEY_ARROW_UP_COMMAND, (event) => whenOpen(event, () => move(-1)), COMMAND_PRIORITY_CRITICAL),
      editor.registerCommand(KEY_ARROW_LEFT_COMMAND, (event) => step(event, -1), COMMAND_PRIORITY_CRITICAL),
      editor.registerCommand(KEY_ARROW_RIGHT_COMMAND, (event) => step(event, 1), COMMAND_PRIORITY_CRITICAL),
      editor.registerCommand(KEY_ENTER_COMMAND, (event) => whenOpen(event, selectHighlighted), COMMAND_PRIORITY_CRITICAL),
      editor.registerCommand(KEY_TAB_COMMAND, (event) => whenOpen(event, selectHighlighted), COMMAND_PRIORITY_CRITICAL),
      editor.registerCommand(
        KEY_ESCAPE_COMMAND,
        (event) =>
          whenOpen(event, () => {
            dismissedRef.current = `${TRIGGER}${openRef.current?.query ?? ''}`;
            // Esc 不改动编辑器，更新监听不会再跑一次，面板要在这里显式关掉。
            close();
          }),
        COMMAND_PRIORITY_CRITICAL,
      ),
    );
  }, [editor, commit, update, close, switchTo]);

  if (open === null || container === null) return null;
  return (
    <TriggerMenu
      container={container}
      categories={categoryList.map(({ id, label }) => ({ id, label }))}
      active={open.category}
      skills={open.candidates}
      loading={status === 'loading' && skills.length === 0}
      failed={status === 'error' && skills.length === 0}
      highlighted={open.index}
      onSelectCategory={switchTo}
      onHighlight={(index) => update({ ...open, index })}
      onSelect={commit}
    />
  );
}
