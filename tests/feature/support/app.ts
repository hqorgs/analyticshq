/**
 * Starting the app against a disposable PostgreSQL database, for feature tests
 * that go through the router the way a browser does.
 *
 * Same arrangement as tests/feature/sign-in.test.ts, which documents why: the
 * migrations want PostgreSQL, and resources/plugins/preloader.ts loads `.env`
 * with `overload: true`, so a checkout that has one would send every write to
 * the database it names. `canStart` is false in either case and the suites
 * that use this skip. Before handing the app back, `startApp` proves the
 * servers are connected to the database it created.
 */
import type { CreatedDisposableDatabase } from '@stacksjs/testing'
import type { Subprocess } from 'bun'
import { randomBytes } from 'node:crypto'
import { existsSync } from 'node:fs'
import { createServer } from 'node:net'
import { join } from 'node:path'
import process from 'node:process'
import { createDisposableDatabase, disposablePostgresUrl } from '@stacksjs/testing'
import { SQL } from 'bun'

export const ROOT = new URL('../../..', import.meta.url).pathname

/** A PostgreSQL server to create databases on, and no `.env` to overrule it. */
export const canStart = !!disposablePostgresUrl() && !existsSync(join(ROOT, '.env'))

export interface Answer {
  status: number
  /** `auth-token=<value>` from Set-Cookie, ready to send back, or ''. */
  cookie: string
  body: Record<string, unknown>
  text: string
}

export interface RunningApp {
  /** The views server's origin. It forwards /api to the API server. */
  site: string
  sql: SQL
  /** Everything both servers printed so far. */
  log: () => string
  /** The environment the servers run with, for scripts that should share it. */
  env: Record<string, string>
  ask: (method: string, path: string, options?: { json?: unknown, cookie?: string, headers?: Record<string, string> }) => Promise<Answer>
  /** Run a script from the app root with the app's environment plus `extra`. */
  run: (args: string[], extra?: Record<string, string>) => Promise<{ code: number, output: string }>
  close: () => Promise<void>
}

/** A port nothing is listening on. */
function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer()
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const address = server.address()
      const port = typeof address === 'object' && address ? address.port : 0
      server.close(() => resolve(port))
    })
  })
}

async function listening(port: number, ms: number): Promise<boolean> {
  const deadline = Date.now() + ms
  while (Date.now() < deadline) {
    try {
      const socket = await Bun.connect({ hostname: '127.0.0.1', port, socket: { data() {}, open() {}, error() {} } })
      socket.end()
      return true
    }
    catch {
      await Bun.sleep(250)
    }
  }
  return false
}

/** Stop a server and whatever it started, then make sure it is gone. */
async function stop(proc: Subprocess | undefined): Promise<void> {
  if (!proc || proc.exitCode !== null)
    return
  proc.kill('SIGTERM')
  const gone = await Promise.race([proc.exited.then(() => true), Bun.sleep(3000).then(() => false)])
  if (!gone)
    proc.kill('SIGKILL')
}

/**
 * Create a database, migrate it, start the API and views servers on it, and
 * check they really are on it. `env` is laid over the defaults below.
 */
export async function startApp(prefix: string, env: Record<string, string> = {}): Promise<RunningApp> {
  const database: CreatedDisposableDatabase = await createDisposableDatabase('postgres', { prefix })
  const sql = new SQL(database.sqlOptions!)
  let output = ''
  const procs: Subprocess[] = []

  const [viewsPort, apiPort] = [await freePort(), await freePort()]
  const site = `http://localhost:${viewsPort}`
  const environment: Record<string, string> = {
    PATH: process.env.PATH ?? '',
    HOME: process.env.HOME ?? '',
    TMPDIR: process.env.TMPDIR ?? '/tmp',
    ...database.env,
    DB_SSL: 'false',
    APP_NAME: 'analyticshq',
    APP_ENV: 'local',
    APP_KEY: `base64:${randomBytes(32).toString('base64')}`,
    APP_URL: site,
    PORT: String(viewsPort),
    PORT_API: String(apiPort),
    MAIL_MAILER: 'log',
    QUEUE_DRIVER: 'sync',
    STRIPE_SECRET_KEY: '',
    STRIPE_PUBLISHABLE_KEY: '',
    STRIPE_WEBHOOK_SECRET: '',
    GITHUB_CLIENT_ID: '',
    GOOGLE_CLIENT_ID: '',
    STACKS_DEV_SERVER: '1',
    ...env,
  }

  const drain = async (stream: ReadableStream<Uint8Array>): Promise<void> => {
    const decoder = new TextDecoder()
    for await (const chunk of stream)
      output += decoder.decode(chunk, { stream: true })
  }
  const spawn = (args: string[], extra: Record<string, string> = {}) =>
    Bun.spawn(['bun', ...args], { cwd: ROOT, env: { ...environment, ...extra }, stdin: 'ignore', stdout: 'pipe', stderr: 'pipe' })

  const run = async (args: string[], extra: Record<string, string> = {}): Promise<{ code: number, output: string }> => {
    const proc = spawn(args, extra)
    const [out, err] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text()])
    return { code: await proc.exited, output: out + err }
  }

  const close = async (): Promise<void> => {
    try {
      for (const proc of procs.reverse())
        await stop(proc)
      await sql.close()
    }
    finally {
      await database.drop()
    }
  }

  const ask: RunningApp['ask'] = async (method, path, options = {}) => {
    const headers: Record<string, string> = { origin: site, ...options.headers }
    if (options.json !== undefined)
      headers['content-type'] = 'application/json'
    if (options.cookie)
      headers.cookie = options.cookie
    const response = await fetch(`${site}${path}`, {
      method,
      headers,
      body: options.json === undefined ? undefined : JSON.stringify(options.json),
      redirect: 'manual',
    })
    const text = await response.text()
    let body: Record<string, unknown> = {}
    try {
      body = JSON.parse(text) as Record<string, unknown>
    }
    catch {}
    const setCookie = response.headers.get('set-cookie') ?? ''
    return { status: response.status, cookie: setCookie.split(';')[0] ?? '', body, text }
  }

  try {
    const migrate = await run(['node_modules/@stacksjs/buddy/dist/cli.js', 'migrate'])
    if (migrate.code !== 0)
      throw new Error(`migrate failed: ${migrate.output.slice(-600)}`)

    const api = spawn(['node_modules/@stacksjs/actions/dist/dev/api.js'])
    const views = spawn(['node_modules/@stacksjs/actions/dist/dev/views.js'])
    procs.push(api, views)
    for (const proc of procs) {
      void drain(proc.stdout as ReadableStream<Uint8Array>)
      void drain(proc.stderr as ReadableStream<Uint8Array>)
    }
    if (!await listening(apiPort, 60_000) || !await listening(viewsPort, 60_000))
      throw new Error(`the servers did not start: ${output.slice(-600)}`)

    // Make the API open its connection, then prove it is to this database.
    await ask('GET', '/api/me', { cookie: `auth-token=${'0'.repeat(80)}` })
    const connected = await sql.unsafe('SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = current_database() AND pid <> pg_backend_pid()') as { n: number }[]
    if (!((connected[0]?.n ?? 0) > 0))
      throw new Error('the servers are not connected to the database this run created')
  }
  catch (error) {
    await close()
    throw error
  }

  return { site, sql, log: () => output, env: environment, ask, run, close }
}
