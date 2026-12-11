import { useEffect, useState } from 'react';
import type { AppInfo } from '@/shared/ipc-contract';
import { wayang } from './wayang-api';

/** 主进程给 renderer 的工作区锚点（AppInfo.workspace，issue #130 §3.1）。 */
export type WorkspaceAnchors = AppInfo['workspace'];

/** 模块级缓存：锚点在应用启动时确定、运行期不变，一次页面加载只取一次。 */
let cached: WorkspaceAnchors | undefined;
let request: Promise<WorkspaceAnchors | undefined> | undefined;

function loadAnchors(): Promise<WorkspaceAnchors | undefined> {
  // getAppInfo 是现成的只读通道，服务起来之前就能应答；桥不可用或调用失败
  // 都收敛成 undefined（失败也记在这个共享 promise 里，不会反复重试）。
  request ??= Promise.resolve()
    .then(() => wayang.getAppInfo())
    .then((info) => {
      cached = info.workspace;
      return cached;
    })
    .catch(() => undefined);
  return request;
}

/**
 * 拿工作区锚点：controller 会话根、默认 worker 工作区与 home。锚点取回前返回
 * undefined（调用方各自按「还没有根」处理），失败同样返回 undefined，不抛。
 */
export function useWorkspaceAnchors(): WorkspaceAnchors | undefined {
  const [anchors, setAnchors] = useState<WorkspaceAnchors | undefined>(() => cached);
  useEffect(() => {
    let active = true;
    void loadAnchors().then((value) => {
      if (active) setAnchors(value);
    });
    return () => {
      active = false;
    };
  }, []);
  return anchors;
}
