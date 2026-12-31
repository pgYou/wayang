// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { wayang } from '@/renderer/shared/lib/wayang-api';
import { SkillCatalogProvider, useSkillCatalog } from '../use-skill-catalog';

function Names() {
  return <>{useSkillCatalog().skills.map(skill => skill.name).join(',')}</>;
}

it('retains same-workspace skills, retries a failed gap once and ignores stale responses', async () => {
  const container = document.createElement('div');
  const root = createRoot(container);
  const render = (phase: 'ready' | 'reconnecting') => act(async () => {
    root.render(<SkillCatalogProvider phase={phase} sessionKey="s1"><Names /></SkillCatalogProvider>);
  });
  const result = (name: string) => ({ skills: [{ name, description: name }] });
  let late!: (value: ReturnType<typeof result>) => void;
  const request = vi.spyOn(wayang, 'listSkills')
    .mockResolvedValueOnce(result('old'))
    .mockRejectedValueOnce(new Error('no connection'))
    .mockResolvedValueOnce(result('restored'))
    .mockImplementationOnce(() => new Promise(resolve => { late = resolve; }))
    .mockResolvedValueOnce(result('current'));
  try {
    await render('ready');
    await render('reconnecting');
    expect(container.textContent).toBe('old');
    await render('ready');
    expect(container.textContent).toBe('restored');
    expect(request).toHaveBeenCalledTimes(3);
    await render('reconnecting');
    await render('ready');
    await render('reconnecting');
    await render('ready');
    await act(async () => late(result('stale')));
    expect(request).toHaveBeenCalledTimes(5);
    expect(container.textContent).toBe('current');
  } finally {
    await act(async () => root.unmount());
    request.mockRestore();
  }
});
