import { describe, expect, it, vi } from 'vitest';
import { createMockCtx, makeTask } from '@/__tests__/helpers';
import { MemoryPersistenceManager } from '@/__tests__/helpers/memory-persistence';
import { TaskPoolState } from '../task/task-pool-state';
import { validWorkerQuery } from '@wayang-ai/protocol';

function fixture() {
  const persistence = new MemoryPersistenceManager();
  const pool = new TaskPoolState(createMockCtx({persistence}));
  return {pool, disk: persistence.tasks};
}

describe('Worker index', () => {
  it('keeps task ownership across reuse and commits the result with the transition exactly once', () => {
    const {pool, disk} = fixture();
    const write = vi.spyOn(disk, 'write');
    for (const id of ['a','b']) {
      const task = makeTask(id, {status:'running', workerSessionId:'w', multiStage:true});
      pool.start(task, '🐶');
      expect(pool.record('w')?.phase).toBe('running');
      pool.finish({...task, status:'completed'}, {running:[]});
      expect(pool.record('w')?.phase).toBe('idle');
      expect(pool.history('s',{}).rows).toEqual([]);
    }
    expect(write).toHaveBeenCalledTimes(4);
    pool.release('w','a','idle_timeout');
    expect(pool.record('w')?.phase).toBe('idle');
    pool.release('w','b','disposed');
    pool.release('w','b','idle_timeout');
    expect(pool.history('s',{}).rows).toMatchObject([{workerId:'w',latestTaskId:'b',reason:'disposed'}]);
    expect(pool.detail('w')?.taskIds).toEqual(['a','b']);
    expect(disk.read()?.workerIndex?.records.w).not.toHaveProperty('taskIds');
  });

  it('does not publish either projection when persistence fails', () => {
    const {pool,disk} = fixture();
    const task = makeTask('a', {workerSessionId:'w',status:'running'});
    pool.start(task,'');
    const event = vi.fn();
    pool.on('tasks.running',event);
    pool.on('workerHistoryRevision',event);
    vi.spyOn(disk,'write').mockImplementationOnce(() => { throw new Error('disk full'); });
    expect(() => pool.finish({...task,status:'failed'}, {running:[]})).toThrow('disk full');
    expect(event).not.toHaveBeenCalled();
    expect(pool.get('tasks.running')).toEqual([task]);
    expect(pool.detail('w')?.phase).toBe('running');
  });

  it('recovers a pending stop and an orphaned idle stage once', async () => {
    const {pool,disk} = fixture();
    for (const id of ['a','b']) {
      const task = makeTask(id,{status:'running',workerSessionId:id,multiStage:true});
      pool.start(task,'');
      pool.finish({...task,status:id === 'a' ? 'completed' : 'cancelled'}, {running:[]});
    }
    const write = vi.spyOn(disk,'write');
    await pool.restore();
    await pool.restore();
    expect(write).toHaveBeenCalledTimes(1);
    expect(pool.record('a')).toMatchObject({reason:'interrupted',evidence:'recovered'});
    expect(pool.record('b')).toMatchObject({reason:'cancelled',evidence:'recovered'});
  });

  it('resolves legacy aliases without guessing ambiguous links or writing on read', async () => {
    const {pool,disk} = fixture();
    disk.write({pending:[],running:[],history:[
      makeTask('a',{workerTranscriptId:'alias'}),
      makeTask('b',{workerSessionId:'w',workerTranscriptId:'alias'}),
      makeTask('c',{workerSessionId:'x',workerTranscriptId:'shared'}),
      makeTask('d',{workerSessionId:'y',workerTranscriptId:'shared'}),
      makeTask('e',{workerTranscriptId:'shared'}),
      makeTask('f',{workerTranscriptId:'../bad'}),
      makeTask('g'),
    ]});
    const write = vi.spyOn(disk,'write');
    await pool.restore();
    expect(write).not.toHaveBeenCalled();
    expect(pool.detail('w')).toMatchObject({taskIds:['a','b'], reason:'unknown',evidence:'legacy'});
    expect(pool.detail('shared')?.taskIds).toEqual(['e']);
    expect(pool.history('s',{}).rows).toHaveLength(4);
  });

  it('pages ties deterministically and rejects mismatched cursors and versions', async () => {
    const {pool,disk} = fixture();
    disk.write({pending:[],running:[],history:['a','b','c'].map(id => makeTask(id,{workerSessionId:id, completedAt:10}))});
    await pool.restore();
    const first = pool.history('s',{limit:2});
    const cursor = first.nextCursor;
    const second = pool.history('s',{cursor});
    expect([...first.rows,...second.rows].map(r => r.workerId)).toEqual(['c','b','a']);
    expect(() => pool.history('s',{cursor,order:'asc'})).toThrow();
    expect(() => pool.history('s',{cursor,reason:'unknown'})).toThrow();
    expect(() => pool.history('other',{cursor})).toThrow();
    expect(pool.history('s',{reason:'failed'}).rows).toEqual([]);
    expect(validWorkerQuery({limit:101})).toBe(false);
    disk.write({...disk.read()!,workerIndex:{version:2 as 1,records:{}}});
    await expect(pool.restore()).rejects.toThrow('Unsupported');
    expect(disk.read()?.workerIndex?.version).toBe(2);
  });
});
