export interface LocalDiscoveryProfile {
  id: string
  name: string
  url: string
  readKey: string
  project?: string
  source?: 'saved' | 'stacks' | 'env'
  localPath?: string
  envFile?: string
  updatedAt?: string
  createdAt?: string
}

export interface LocalDiscoverySnapshot {
  profiles: LocalDiscoveryProfile[]
  activeProfileId: string
  scanRoots: string[]
  autoScan: boolean
  refreshIntervalSec: number
  stacksRegistryPath: string
  stacksRegistryExists: boolean
  scannedAt: string
  agentAvailable: boolean
}

export interface NativeMenuItem {
  id?: string
  label?: string
  shortcut?: string
  icon?: string
  separator?: boolean
  disabled?: boolean
  checked?: boolean
}

/**
 * CraftMacApplication.swift:869 reads `label` (not `title`) on top-level menus.
 */
export interface NativeMenuDefinition {
  label: string
  items: NativeMenuItem[]
}

export interface DesktopUpdateStatus {
  currentVersion: string
  state: 'unavailable' | 'idle' | 'checking' | 'current' | 'available' | 'downloading' | 'installing' | 'installed' | 'error'
  selfUpdating: boolean
  reason?: string
  version?: string
  notes?: string
  publishedAt?: string
  progress?: number
  error?: string
  lastCheckedAt?: string
}

export interface CraftStatusItemOptions {
  id?: string
  title?: string
  symbol?: string
  tooltip?: string
  monospacedDigits?: boolean
  popover?: {
    route: string
    width?: number
    height?: number
  }
}

export interface DesktopModifiers {
  command: boolean
  shift: boolean
  option: boolean
  control: boolean
}

export interface CraftBridgeHandle {
  appearance?: {
    colorScheme?: () => string
    onChange?: (handler: (scheme: string) => void) => (() => void) | void
  }
  storage?: {
    getSync?: (key: string) => unknown
    get?: (key: string) => unknown
    setSync?: (key: string, value: string) => void
    set?: (key: string, value: string) => void
    remove?: (key: string) => void
  }
  secureStorage?: {
    get?: (key: string) => Promise<string | null> | string | null
    set?: (key: string, value: string) => Promise<void> | void
    delete?: (key: string) => Promise<void> | void
    remove?: (key: string) => Promise<void> | void
  }
  snapshots?: {
    save?: (key: string, value: unknown) => Promise<void> | void
    load?: (key: string) => Promise<unknown> | unknown
  }
  notifications?: {
    schedule?: (options: { id?: string, title?: string, body?: string, subtitle?: string }) => Promise<boolean | void> | void
  }
  liveActivities?: {
    start?: (attributes: Record<string, unknown>, state: Record<string, unknown>) => Promise<string | { id?: string } | null>
    update?: (id: string, state: Record<string, unknown>) => Promise<boolean | void>
    end?: (id: string, state?: Record<string, unknown>) => Promise<boolean | void>
  }
  desktop?: {
    post?: (payload: Record<string, unknown>) => Promise<void> | void
    openWindow?: (options: Record<string, unknown>) => Promise<void> | void
    preloadWindow?: (options: Record<string, unknown>) => Promise<unknown> | unknown
    focus?: (name?: string) => Promise<void> | void
    show?: (name?: string) => Promise<void> | void
    onCommand?: (handler: (id: string) => void) => (() => void) | void
    onModifiers?: (handler: (modifiers: DesktopModifiers) => void) => (() => void) | void
    onMessage?: (handler: (msg: unknown, from: string) => void) => (() => void) | void
    onOpenURL?: (handler: (url: string) => void) => (() => void) | void
    appearance?: {
      get?: () => Promise<string | null>
      set?: (mode: 'system' | 'light' | 'dark') => Promise<string | null>
    }
    launchAtLogin?: {
      get?: () => Promise<boolean | { enabled?: boolean }>
      set?: (enabled: boolean) => Promise<boolean | { enabled?: boolean }>
    }
    getLaunchAtLogin?: () => Promise<boolean | { enabled?: boolean }>
    setLaunchAtLogin?: (enabled: boolean) => Promise<boolean | { enabled?: boolean }>
    setMenus?: (menus: NativeMenuDefinition[]) => Promise<void> | void
    statusItem?: {
      create?: (options: CraftStatusItemOptions) => Promise<void> | void
      update?: (options: CraftStatusItemOptions) => Promise<void> | void
      remove?: (id?: string) => Promise<void> | void
    }
    exportFile?: (options: { filename: string, content: string, mimeType?: string }) => Promise<boolean | void>
    contextMenu?: (items: NativeMenuItem[]) => Promise<string | null> | void
    qrCode?: (text: string) => Promise<string | null>
    setBadge?: (count: number) => Promise<boolean | void>
  }
  navigation?: {
    onAppear?: (handler: () => void) => (() => void) | void
    navigate?: (route: string) => void
  }
  qrScanner?: {
    scan?: () => Promise<string | { data?: string, value?: string } | null>
  }
  share?: {
    share?: (payload: { title?: string, text?: string, url?: string }) => Promise<void> | void
  }
  haptics?: {
    selection?: () => void
    notification?: (kind: 'success' | 'warning' | 'error') => void
  }
  browser?: {
    open?: (url: string) => void
  }
  shell?: {
    openExternal?: (url: string) => void
  }
  clipboard?: {
    write?: (text: string) => Promise<void> | void
    setString?: (text: string) => Promise<void> | void
    writeText?: (text: string) => Promise<void> | void
  }
  updater?: {
    status?: () => Promise<unknown>
    check?: () => Promise<unknown>
    install?: () => Promise<unknown>
    relaunch?: () => Promise<void>
    onChange?: (handler: (status: unknown) => void) => (() => void) | void
  }
}

interface NativeBridgeInfo {
  appURL?: string
  appVersion?: string
  appBuild?: string
}

const REFRESH_KEY = 'hq.native.refreshIntervalSec.v1'
const MENUBAR_ENABLED_KEY = 'hq.native.menubar.enabled.v1'

export function craftHandle(): CraftBridgeHandle | null {
  const g = globalThis as unknown as { craft?: CraftBridgeHandle }
  return g.craft ?? null
}

function nativeBridge(): NativeBridgeInfo | null {
  const g = globalThis as unknown as { __stxNativeBridge?: NativeBridgeInfo }
  return g.__stxNativeBridge ?? null
}

export function readCraftStorage(key: string): string | null {
  try {
    const craft = craftHandle()
    if (typeof craft?.storage?.getSync === 'function') {
      const val = craft.storage.getSync(key)
      if (typeof val === 'string' && val.length > 0)
        return val
      if (val && typeof val === 'object')
        return JSON.stringify(val)
    }
    if (typeof craft?.storage?.get === 'function') {
      const val = craft.storage.get(key)
      if (typeof val === 'string' && val.length > 0)
        return val
    }
    if (typeof localStorage !== 'undefined')
      return localStorage.getItem(key)
  }
  catch {}
  return null
}

export function writeCraftStorage(key: string, value: string): void {
  try {
    const craft = craftHandle()
    if (typeof craft?.storage?.setSync === 'function') {
      craft.storage.setSync(key, value)
    }
    else if (typeof craft?.storage?.set === 'function') {
      craft.storage.set(key, value)
    }
    if (typeof localStorage !== 'undefined')
      localStorage.setItem(key, value)
  }
  catch {}
}

export async function readSecureSecret(key: string): Promise<string | null> {
  try {
    const sec = craftHandle()?.secureStorage
    if (typeof sec?.get === 'function') {
      const val = await sec.get(key)
      if (typeof val === 'string' && val.length > 0)
        return val
    }
  }
  catch {}
  return readCraftStorage(`sec:${key}`)
}

export async function writeSecureSecret(key: string, value: string): Promise<void> {
  try {
    const sec = craftHandle()?.secureStorage
    if (typeof sec?.set === 'function') {
      await sec.set(key, value)
      return
    }
  }
  catch {}
  writeCraftStorage(`sec:${key}`, value)
}

export async function deleteSecureSecret(key: string): Promise<void> {
  try {
    const sec = craftHandle()?.secureStorage
    if (typeof sec?.delete === 'function') {
      await sec.delete(key)
      return
    }
    if (typeof sec?.remove === 'function') {
      await sec.remove(key)
      return
    }
  }
  catch {}
  try {
    if (typeof localStorage !== 'undefined')
      localStorage.removeItem(`sec:${key}`)
  }
  catch {}
}

export function hasSecureStorage(): boolean {
  const sec = craftHandle()?.secureStorage
  return Boolean(sec && typeof sec.set === 'function' && typeof sec.get === 'function')
}

export function isLocalDesktopAgentAvailable(): boolean {
  const appUrl = String(nativeBridge()?.appURL ?? '')
  return /^https?:\/\/(?:127\.0\.0\.1|localhost)(?::\d+)?\b/i.test(appUrl)
}

export function getAppVersionLabel(): string {
  const bridge = nativeBridge()
  const ver = String(bridge?.appVersion ?? '').trim()
  const build = String(bridge?.appBuild ?? '').trim()
  if (ver && build)
    return `${ver} (${build})`
  return ver || '1.0.0'
}

export function getInitialWindowParam(key: string): string {
  try {
    const g = globalThis as unknown as { __stxNativeParams?: Record<string, unknown> }
    const params = g.__stxNativeParams
    if (params && typeof params === 'object' && params[key] != null)
      return String(params[key])
  }
  catch {}
  return ''
}

export function getRefreshIntervalSec(): number {
  const raw = readCraftStorage(REFRESH_KEY)
  if (raw == null)
    return 60
  const parsed = Number(raw)
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : 60
}

export function setRefreshIntervalSec(sec: number): void {
  writeCraftStorage(REFRESH_KEY, String(Math.max(0, Math.round(sec))))
}

export function getMenuBarEnabled(): boolean {
  const raw = readCraftStorage(MENUBAR_ENABLED_KEY)
  return raw !== '0'
}

export function setMenuBarEnabled(enabled: boolean): void {
  writeCraftStorage(MENUBAR_ENABLED_KEY, enabled ? '1' : '0')
  notifyOtherWindows({ type: 'hq:menubar', enabled })
}

export function updateMenuBarStatusItem(opts: { enabled: boolean, title: string, tooltip?: string }): void {
  try {
    const item = craftHandle()?.desktop?.statusItem
    if (!item)
      return
    if (!opts.enabled) {
      if (typeof item.remove === 'function')
        void item.remove('analyticshq-live')
      return
    }
    const payload: CraftStatusItemOptions = {
      id: 'analyticshq-live',
      title: opts.title,
      symbol: 'chart.xyaxis.line',
      tooltip: opts.tooltip || 'AnalyticsHQ Live Visitors',
      monospacedDigits: true,
      popover: {
        route: 'MenuBarPopover',
        width: 340,
        height: 440,
      },
    }
    if (typeof item.create === 'function')
      void item.create(payload)
    else if (typeof item.update === 'function')
      void item.update(payload)
  }
  catch {}
}

export function notifyOtherWindows(payload: Record<string, unknown>): void {
  try {
    const post = craftHandle()?.desktop?.post
    if (typeof post === 'function')
      void post(payload)
  }
  catch {}
}

export function focusNativeMainWindow(): void {
  try {
    const desktop = craftHandle()?.desktop
    if (typeof desktop?.focus === 'function')
      void desktop.focus('main')
    else if (typeof desktop?.show === 'function')
      void desktop.show('main')
    else if (typeof desktop?.openWindow === 'function')
      void desktop.openWindow({ name: 'main', route: 'Main', title: 'AnalyticsHQ' })
  }
  catch {}
  notifyOtherWindows({ type: 'hq:focus' })
}

/** The one Settings window: the same options open it and preload it, so a preloaded one matches. */
function settingsWindowOptions(appName: string): Record<string, unknown> {
  return {
    name: 'settings',
    route: 'Settings',
    title: `${appName} Settings`,
    titlebarStyle: 'transparent',
    width: 800,
    height: 560,
    minWidth: 680,
    minHeight: 480,
  }
}

let settingsPreloaded = false

/**
 * Start the Settings window hidden, so the first Cmd+, shows it already
 * mounted. Only a host that lists `preloadWindow` can (craft-native/craft#695);
 * elsewhere this does nothing and Settings opens as before. The host keeps a
 * preloaded window ready again after each close.
 */
export async function preloadNativeSettingsWindow(appName: string): Promise<boolean> {
  try {
    const preload = craftHandle()?.desktop?.preloadWindow
    if (typeof preload !== 'function')
      return false
    await preload(settingsWindowOptions(appName))
    settingsPreloaded = true
    return true
  }
  catch {
    return false
  }
}

export function openNativeSettingsWindow(appName: string, pane?: string): boolean {
  try {
    const desktop = craftHandle()?.desktop
    if (typeof desktop?.openWindow === 'function') {
      if (settingsPreloaded) {
        // A preloaded window only matches an open with the same options, so
        // the pane travels as a message, which the running window already hears.
        if (pane)
          notifyOtherWindows({ type: 'hq:settings-pane', pane })
        void desktop.openWindow(settingsWindowOptions(appName))
        return true
      }
      void desktop.openWindow({
        ...settingsWindowOptions(appName),
        ...(pane ? { params: { pane } } : {}),
      })
      if (pane)
        notifyOtherWindows({ type: 'hq:settings-pane', pane })
      return true
    }
  }
  catch {}
  return false
}

export function onDesktopCommand(handler: (id: string) => void): () => void {
  try {
    const register = craftHandle()?.desktop?.onCommand
    if (typeof register === 'function') {
      const stop = register(handler)
      if (typeof stop === 'function')
        return stop
    }
  }
  catch {}
  return () => {}
}

export function onDesktopModifiers(handler: (modifiers: DesktopModifiers) => void): () => void {
  try {
    const register = craftHandle()?.desktop?.onModifiers
    if (typeof register === 'function') {
      const stop = register((mods) => {
        if (mods && typeof mods === 'object') {
          handler({
            command: Boolean(mods.command),
            shift: Boolean(mods.shift),
            option: Boolean(mods.option),
            control: Boolean(mods.control),
          })
        }
      })
      if (typeof stop === 'function')
        return stop
    }
  }
  catch {}
  return () => {}
}

export async function showNativeContextMenu(items: NativeMenuItem[]): Promise<string | null> {
  try {
    const fn = craftHandle()?.desktop?.contextMenu
    if (typeof fn === 'function') {
      const chosen = await fn(items.map(item => ({
        ...item,
        title: item.label,
      })))
      return typeof chosen === 'string' && chosen.length > 0 ? chosen : null
    }
  }
  catch {}
  return null
}

export function onDesktopMessage(handler: (message: Record<string, unknown>, from: string) => void): () => void {
  try {
    const register = craftHandle()?.desktop?.onMessage
    if (typeof register === 'function') {
      const stop = register((msg: unknown, from: string) => {
        if (msg && typeof msg === 'object')
          handler(msg as Record<string, unknown>, from || '')
      })
      if (typeof stop === 'function')
        return stop
    }
  }
  catch {}
  return () => {}
}

export function onDeepLinkOpen(handler: (url: string) => void): () => void {
  try {
    const register = craftHandle()?.desktop?.onOpenURL
    if (typeof register === 'function') {
      const stop = register(handler)
      if (typeof stop === 'function')
        return stop
    }
  }
  catch {}
  return () => {}
}

export function onMobileAppear(handler: () => void): () => void {
  try {
    const register = craftHandle()?.navigation?.onAppear
    if (typeof register === 'function') {
      const stop = register(handler)
      if (typeof stop === 'function')
        return stop
    }
  }
  catch {}
  return () => {}
}

export async function getLaunchAtLogin(): Promise<boolean> {
  try {
    const desktop = craftHandle()?.desktop
    if (typeof desktop?.launchAtLogin?.get === 'function') {
      const res = await desktop.launchAtLogin.get()
      return Boolean(res === true || (typeof res === 'object' && res?.enabled === true))
    }
    if (typeof desktop?.getLaunchAtLogin === 'function') {
      const res = await desktop.getLaunchAtLogin()
      return Boolean(res === true || (typeof res === 'object' && res?.enabled === true))
    }
  }
  catch {}
  return false
}

export async function setLaunchAtLogin(enabled: boolean): Promise<boolean> {
  try {
    const desktop = craftHandle()?.desktop
    if (typeof desktop?.launchAtLogin?.set === 'function') {
      const res = await desktop.launchAtLogin.set(enabled)
      return Boolean(res === true || (typeof res === 'object' && res?.enabled === true))
    }
    if (typeof desktop?.setLaunchAtLogin === 'function') {
      const res = await desktop.setLaunchAtLogin(enabled)
      return Boolean(res === true || (typeof res === 'object' && res?.enabled === true))
    }
  }
  catch {}
  return false
}

export async function exportNativeFile(filename: string, content: string, mimeType = 'text/csv'): Promise<boolean> {
  try {
    const fn = craftHandle()?.desktop?.exportFile
    if (typeof fn === 'function') {
      await fn({ filename, content, mimeType })
      return true
    }
  }
  catch {}
  return copyToClipboard(content)
}

export async function shareNativeText(payload: { title?: string, text?: string, url?: string }): Promise<boolean> {
  try {
    const fn = craftHandle()?.share?.share
    if (typeof fn === 'function') {
      await fn(payload)
      return true
    }
  }
  catch {}
  return copyToClipboard(payload.url || payload.text || '')
}

export async function scanNativeQrCode(): Promise<string | null> {
  try {
    const scan = craftHandle()?.qrScanner?.scan
    if (typeof scan === 'function') {
      const raw = await scan()
      if (typeof raw === 'string')
        return raw.trim() || null
      if (raw && typeof raw === 'object') {
        const val = String(raw.data ?? raw.value ?? '').trim()
        return val || null
      }
    }
  }
  catch {}
  return null
}

function emptySnapshot(): LocalDiscoverySnapshot {
  return {
    profiles: [],
    activeProfileId: '',
    scanRoots: ['~/Code', '~/Code/Apps'],
    autoScan: true,
    refreshIntervalSec: getRefreshIntervalSec(),
    stacksRegistryPath: '~/.config/stacks/hq-desktop.json',
    stacksRegistryExists: false,
    scannedAt: '',
    agentAvailable: false,
  }
}

export async function fetchLocalDiscoverySnapshot(forceRescan = false): Promise<LocalDiscoverySnapshot> {
  if (!isLocalDesktopAgentAvailable())
    return emptySnapshot()
  try {
    const endpoint = forceRescan ? '/__desktop/local-projects/rescan' : '/__desktop/local-projects'
    const res = await fetch(endpoint, {
      method: forceRescan ? 'POST' : 'GET',
      headers: { Accept: 'application/json' },
    })
    if (!res.ok)
      return emptySnapshot()
    const body = await res.json().catch(() => null) as Partial<LocalDiscoverySnapshot> | null
    if (!body || !Array.isArray(body.profiles))
      return emptySnapshot()
    if (typeof body.refreshIntervalSec === 'number')
      setRefreshIntervalSec(body.refreshIntervalSec)
    return {
      profiles: body.profiles,
      activeProfileId: String(body.activeProfileId ?? ''),
      scanRoots: Array.isArray(body.scanRoots) ? body.scanRoots : ['~/Code', '~/Code/Apps'],
      autoScan: body.autoScan !== false,
      refreshIntervalSec: typeof body.refreshIntervalSec === 'number' ? body.refreshIntervalSec : getRefreshIntervalSec(),
      stacksRegistryPath: String(body.stacksRegistryPath ?? '~/.config/stacks/hq-desktop.json'),
      stacksRegistryExists: Boolean(body.stacksRegistryExists),
      scannedAt: String(body.scannedAt ?? ''),
      agentAvailable: true,
    }
  }
  catch {
    return emptySnapshot()
  }
}

export async function postSelectLocalProject(id: string): Promise<void> {
  if (!isLocalDesktopAgentAvailable())
    return
  try {
    await fetch('/__desktop/local-projects/select', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Accept': 'application/json' },
      body: JSON.stringify({ id }),
    })
  }
  catch {}
}

export async function postSaveLocalProject(input: { url: string, readKey: string, project?: string, name?: string }): Promise<void> {
  if (!isLocalDesktopAgentAvailable())
    return
  try {
    await fetch('/__desktop/local-projects/save', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Accept': 'application/json' },
      body: JSON.stringify(input),
    })
  }
  catch {}
}

export async function deleteLocalProject(id: string): Promise<void> {
  if (!isLocalDesktopAgentAvailable())
    return
  try {
    await fetch(`/__desktop/local-projects?id=${encodeURIComponent(id)}`, {
      method: 'DELETE',
      headers: { Accept: 'application/json' },
    })
  }
  catch {}
}

export async function saveDesktopDiscoverySettings(input: {
  autoScan?: boolean
  scanRoots?: string[]
  refreshIntervalSec?: number
  resetRoots?: boolean
}): Promise<LocalDiscoverySnapshot> {
  if (typeof input.refreshIntervalSec === 'number')
    setRefreshIntervalSec(input.refreshIntervalSec)
  if (!isLocalDesktopAgentAvailable())
    return emptySnapshot()
  try {
    const res = await fetch('/__desktop/settings', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Accept': 'application/json' },
      body: JSON.stringify(input),
    })
    const body = await res.json().catch(() => null) as { snapshot?: Partial<LocalDiscoverySnapshot> } | null
    const snap = body?.snapshot
    if (!res.ok || !snap || !Array.isArray(snap.profiles))
      return fetchLocalDiscoverySnapshot(false)
    return {
      profiles: snap.profiles,
      activeProfileId: String(snap.activeProfileId ?? ''),
      scanRoots: Array.isArray(snap.scanRoots) ? snap.scanRoots : ['~/Code', '~/Code/Apps'],
      autoScan: snap.autoScan !== false,
      refreshIntervalSec: typeof snap.refreshIntervalSec === 'number' ? snap.refreshIntervalSec : getRefreshIntervalSec(),
      stacksRegistryPath: String(snap.stacksRegistryPath ?? '~/.config/stacks/hq-desktop.json'),
      stacksRegistryExists: Boolean(snap.stacksRegistryExists),
      scannedAt: String(snap.scannedAt ?? ''),
      agentAvailable: true,
    }
  }
  catch {
    return emptySnapshot()
  }
}

export function setNativeAppMenus(menus: NativeMenuDefinition[]): void {
  try {
    const fn = craftHandle()?.desktop?.setMenus
    if (typeof fn === 'function')
      void fn(menus)
  }
  catch {}
}

export async function copyToClipboard(text: string): Promise<boolean> {
  const value = String(text ?? '')
  if (!value)
    return false
  try {
    const clip = craftHandle()?.clipboard
    if (typeof clip?.write === 'function') {
      await clip.write(value)
      return true
    }
    if (typeof clip?.setString === 'function') {
      await clip.setString(value)
      return true
    }
    if (typeof clip?.writeText === 'function') {
      await clip.writeText(value)
      return true
    }
    if (typeof navigator !== 'undefined' && typeof navigator.clipboard?.writeText === 'function') {
      await navigator.clipboard.writeText(value)
      return true
    }
  }
  catch {}
  return false
}

export function sourceLabel(source?: string): string {
  if (source === 'env')
    return '.env'
  if (source === 'stacks')
    return 'Stacks'
  return 'Saved'
}

function normalizeUpdateStatus(raw: DesktopUpdateStatus): DesktopUpdateStatus {
  if (raw.state === 'error' && typeof raw.error === 'string' && /\bHTTP 404\b/i.test(raw.error)) {
    return {
      ...raw,
      state: 'current',
      error: undefined,
      lastCheckedAt: raw.lastCheckedAt || new Date().toISOString(),
    }
  }
  return raw
}

export async function getDesktopUpdateStatus(): Promise<DesktopUpdateStatus> {
  const currentVersion = String(nativeBridge()?.appVersion ?? '1.0.0').trim() || '1.0.0'
  const fallback: DesktopUpdateStatus = {
    currentVersion,
    state: 'unavailable',
    selfUpdating: false,
    reason: 'Updates are delivered via TestFlight or the Mac App Store.',
  }
  try {
    const updater = craftHandle()?.updater
    if (typeof updater?.status === 'function') {
      const status = await updater.status()
      if (status && typeof status === 'object' && typeof (status as { state?: unknown }).state === 'string')
        return normalizeUpdateStatus(status as DesktopUpdateStatus)
    }
  }
  catch {}
  return fallback
}

export function onDesktopUpdateChange(handler: (status: DesktopUpdateStatus) => void): () => void {
  try {
    const onChange = craftHandle()?.updater?.onChange
    if (typeof onChange === 'function') {
      const stop = onChange((status: unknown) => {
        if (status && typeof status === 'object' && typeof (status as { state?: unknown }).state === 'string')
          handler(normalizeUpdateStatus(status as DesktopUpdateStatus))
      })
      if (typeof stop === 'function')
        return stop
    }
  }
  catch {}
  return () => {}
}

export async function checkDesktopUpdate(): Promise<DesktopUpdateStatus> {
  try {
    const updater = craftHandle()?.updater
    if (typeof updater?.check === 'function') {
      const status = await updater.check()
      if (status && typeof status === 'object' && typeof (status as { state?: unknown }).state === 'string')
        return normalizeUpdateStatus(status as DesktopUpdateStatus)
    }
  }
  catch {}
  return getDesktopUpdateStatus()
}

export async function installDesktopUpdate(): Promise<DesktopUpdateStatus> {
  try {
    const updater = craftHandle()?.updater
    if (typeof updater?.install === 'function') {
      const status = await updater.install()
      if (status && typeof status === 'object' && typeof (status as { state?: unknown }).state === 'string')
        return normalizeUpdateStatus(status as DesktopUpdateStatus)
    }
  }
  catch {}
  return getDesktopUpdateStatus()
}

export async function relaunchDesktopForUpdate(): Promise<void> {
  try {
    const updater = craftHandle()?.updater
    if (typeof updater?.relaunch === 'function')
      await updater.relaunch()
  }
  catch {}
}

export function setNativeDockBadge(count: number): void {
  try {
    const setBadge = craftHandle()?.desktop?.setBadge
    if (typeof setBadge === 'function')
      void setBadge(Math.max(0, Math.round(count || 0)))
  }
  catch {}
}

export async function generateNativeQrCode(text: string): Promise<string | null> {
  const payload = String(text ?? '').trim()
  if (!payload)
    return null
  try {
    const qr = craftHandle()?.desktop?.qrCode
    if (typeof qr === 'function') {
      const dataUrl = await qr(payload)
      return typeof dataUrl === 'string' && dataUrl.startsWith('data:image/') ? dataUrl : null
    }
  }
  catch {}
  return null
}

export type NativeAppearanceMode = 'system' | 'light' | 'dark'

export async function getNativeAppearance(): Promise<NativeAppearanceMode> {
  try {
    const fn = craftHandle()?.desktop?.appearance?.get
    if (typeof fn === 'function') {
      const val = await fn()
      if (val === 'light' || val === 'dark' || val === 'system')
        return val
    }
  }
  catch {}
  return 'system'
}

export async function setNativeAppearance(mode: NativeAppearanceMode): Promise<NativeAppearanceMode> {
  try {
    const fn = craftHandle()?.desktop?.appearance?.set
    if (typeof fn === 'function') {
      const val = await fn(mode)
      if (val === 'light' || val === 'dark' || val === 'system')
        return val
    }
  }
  catch {}
  return mode
}

export function focusNativeControl(testId: string): void {
  const id = String(testId || '').trim()
  if (!id)
    return
  try {
    const fn = craftHandle()?.desktop?.focus
    if (typeof fn === 'function')
      void fn(id)
  }
  catch {}
}

export interface AlertSettings {
  enabled: boolean
  spikeThreshold: number
  quietAlert: boolean
}

const ALERT_SETTINGS_KEY = 'hq.native.alerts.v1'

export function getAlertSettings(): AlertSettings {
  const raw = readCraftStorage(ALERT_SETTINGS_KEY)
  if (!raw)
    return { enabled: false, spikeThreshold: 15, quietAlert: false }
  try {
    const parsed = JSON.parse(raw) as Partial<AlertSettings>
    const threshold = Number(parsed.spikeThreshold)
    return {
      enabled: Boolean(parsed.enabled),
      spikeThreshold: Number.isFinite(threshold) && threshold >= 1 ? Math.round(threshold) : 15,
      quietAlert: Boolean(parsed.quietAlert),
    }
  }
  catch {
    return { enabled: false, spikeThreshold: 15, quietAlert: false }
  }
}

export function setAlertSettings(next: AlertSettings): AlertSettings {
  const clean: AlertSettings = {
    enabled: Boolean(next.enabled),
    spikeThreshold: Math.max(1, Math.round(Number(next.spikeThreshold) || 15)),
    quietAlert: Boolean(next.quietAlert),
  }
  writeCraftStorage(ALERT_SETTINGS_KEY, JSON.stringify(clean))
  notifyOtherWindows({ type: 'hq:alerts', alerts: clean })
  return clean
}

export async function sendNativeNotification(opts: {
  id?: string
  title: string
  body: string
  subtitle?: string
}): Promise<boolean> {
  try {
    const sched = craftHandle()?.notifications?.schedule
    if (typeof sched === 'function') {
      const ok = await sched(opts)
      if (ok !== false)
        return true
    }
  }
  catch {}
  if (isLocalDesktopAgentAvailable()) {
    try {
      const res = await fetch('/__desktop/notify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(opts),
      })
      if (res.ok)
        return true
    }
    catch {}
  }
  return false
}

export async function pickLocalDirectory(): Promise<string | null> {
  if (!isLocalDesktopAgentAvailable())
    return null
  try {
    const res = await fetch('/__desktop/local-projects/pick-folder', {
      method: 'POST',
      headers: { Accept: 'application/json' },
    })
    if (!res.ok)
      return null
    const body = await res.json().catch(() => null) as { ok?: boolean, path?: string } | null
    return body?.ok && typeof body.path === 'string' && body.path.trim() ? body.path.trim() : null
  }
  catch {
    return null
  }
}

export interface AnalyticsWidgetSnapshot {
  siteId: string
  siteName: string
  siteColor: string
  range: string
  liveVisitors: number
  pageviews: number
  visitors: number
  pvDeltaLabel: string
  topPage: string
  topReferrer: string
  sparkline: number[]
  updatedAt: string
}

export function saveWidgetSnapshot(snapshot: AnalyticsWidgetSnapshot): void {
  try {
    const save = craftHandle()?.snapshots?.save
    if (typeof save === 'function')
      void save('analyticshq-widget', snapshot)
    writeCraftStorage('hq.native.widgetSnapshot.v1', JSON.stringify(snapshot))
  }
  catch {}
}

export async function startRealtimeLiveActivity(payload: {
  siteName: string
  siteId: string
  activeVisitors: number
  topPage: string
  updatedAt: string
}): Promise<string | null> {
  try {
    const la = craftHandle()?.liveActivities
    if (typeof la?.start === 'function') {
      const res = await la.start(
        { siteId: payload.siteId, siteName: payload.siteName },
        { activeVisitors: payload.activeVisitors, topPage: payload.topPage, updatedAt: payload.updatedAt },
      )
      if (typeof res === 'string' && res)
        return res
      if (res && typeof res === 'object' && typeof res.id === 'string' && res.id)
        return res.id
    }
  }
  catch {}
  return null
}

export async function updateRealtimeLiveActivity(
  id: string,
  statePayload: { activeVisitors: number, topPage: string, updatedAt: string },
): Promise<void> {
  if (!id)
    return
  try {
    const la = craftHandle()?.liveActivities
    if (typeof la?.update === 'function')
      await la.update(id, statePayload)
  }
  catch {}
}

export async function endRealtimeLiveActivity(id: string): Promise<void> {
  if (!id)
    return
  try {
    const la = craftHandle()?.liveActivities
    if (typeof la?.end === 'function')
      await la.end(id)
  }
  catch {}
}

export function desktopScheme(): 'light' | 'dark' {
  try {
    return craftHandle()?.appearance?.colorScheme?.() === 'dark' ? 'dark' : 'light'
  }
  catch {
    return 'light'
  }
}

export function onDesktopScheme(handler: (scheme: 'light' | 'dark') => void): () => void {
  try {
    const register = craftHandle()?.appearance?.onChange
    if (typeof register === 'function') {
      const stop = register((next: string) => handler(next === 'dark' ? 'dark' : 'light'))
      if (typeof stop === 'function')
        return stop
    }
  }
  catch {}
  return () => {}
}
