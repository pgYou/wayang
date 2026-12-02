import { ExternalLinkIcon } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Button } from '@/renderer/shared/components/ui/button';
import { WayangMark } from '@/renderer/shared/components/shared/wayang-mark';
import { wayang } from '@/renderer/shared/lib/wayang-api';
import { SettingsRow, SettingsSection } from '@/renderer/main-window/components/settings/settings-section';

/** The project's repository — the one place its address is written down. */
export const REPO_URL = 'https://github.com/pgYou/wayang';

/**
 * 「关于」分组：标、当前版本、仓库地址，从上到下居中一列。不依赖配置——配置
 * 还在读、或者读失败了，这里照常显示（设置页把它放在配置就绪的门槛之外）。
 * - 版本问主进程（IPC `getAppInfo` → `app.getVersion()`），renderer 自己不知道
 *   版本；回来之前那一行留空但占着高度，卡片不跳。
 * - 仓库地址是普通链接：点下去的导航由 SecurityGuard 的 will-navigate 拦下、
 *   交给系统浏览器打开。不能加 `target="_blank"`——这个应用里 window.open 一律被拒。
 */
export function AboutGroup() {
  const [version, setVersion] = useState('');
  useEffect(() => {
    let alive = true;
    wayang
      .getAppInfo()
      .then((info) => {
        if (alive) setVersion(info.version);
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, []);

  return (
    <SettingsSection title="关于" testId="settings-about">
      <SettingsRow className="items-center gap-4 py-8">
        <WayangMark size={96} />
        <p className="h-6 text-sm/6 text-muted-foreground" data-testid="about-version">
          {version && `版本 ${version}`}
        </p>
        {/* 链接色跟会话里的链接同一个 token（sky）：Button 的 link 形态默认是主色，在这里不像链接。 */}
        <Button variant="link" size="sm" asChild className="font-normal text-sky hover:text-sky">
          <a href={REPO_URL} data-testid="about-repo">
            {REPO_URL.replace(/^https?:\/\//, '')}
            <ExternalLinkIcon />
          </a>
        </Button>
      </SettingsRow>
    </SettingsSection>
  );
}
