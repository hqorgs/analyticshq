import type { DesktopUpdateStatus } from './desktop-sync'

/** The optional native bridge capabilities used by AnalyticsHQ screens. */
export interface NativeCraft {
  storage?: { getSync?: (key: string) => unknown, get?: (key: string) => unknown, setSync?: (key: string, value: string) => unknown, set?: (key: string, value: string) => unknown }
  clipboard?: { setString?: (text: string) => unknown, writeText?: (text: string) => unknown }
  browser?: { open?: (url: string) => unknown }
  shell?: { openExternal?: (url: string) => unknown }
  haptics?: { selection?: () => void, notification?: (kind: string) => void }
  desktop?: {
    post?: (payload: Record<string, unknown>) => unknown
    openWindow?: (options: Record<string, unknown>) => unknown
    onCommand?: (handler: (id: string) => void) => (() => void) | void
    onMessage?: (handler: (message: unknown, from: string) => void) => (() => void) | void
    getLaunchAtLogin?: () => Promise<boolean | { enabled?: boolean }>
    setLaunchAtLogin?: (enabled: boolean) => Promise<boolean | { enabled?: boolean }>
    setMenus?: (menus: unknown[]) => unknown
  }
  updater?: {
    status?: () => Promise<DesktopUpdateStatus>
    check?: () => Promise<DesktopUpdateStatus>
    install?: () => Promise<DesktopUpdateStatus>
    relaunch?: () => unknown
    onChange?: (handler: (status: unknown) => void) => (() => void) | void
  }
}
