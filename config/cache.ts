import type { CacheConfig } from '@stacksjs/types'
import { env } from '@stacksjs/env'

const driver = env.CACHE_DRIVER || 'memory'
if (driver !== 'memory' && driver !== 'redis')
  throw new Error('AnalyticsHQ CACHE_DRIVER must be memory or redis')

/**
 * **Cache Configuration**
 *
 * analyticshq stores its analytics in PostgreSQL, which has no cache-table
 * driver here, so the cache defaults to in-process `memory` — one fewer
 * service to run for a single-box app. Set
 * `CACHE_DRIVER=redis` (with the redis block below) when a shared cache across
 * instances is needed in production.
 */
export default {
  /**
   * The cache driver to use ('memory' | 'redis')
   */
  driver,

  /**
   * Key prefix for cache namespacing
   */
  prefix: 'analyticshq',

  /**
   * Default TTL in seconds (0 = no expiration)
   */
  ttl: 3600,

  /**
   * Maximum number of keys (-1 = unlimited)
   */
  maxKeys: 2000,

  /**
   * Clone values on get/set (disable for better performance with immutable data)
   */
  useClones: false,

  drivers: {
    /**
     * Memory driver configuration
     */
    memory: {
      maxKeys: 2000,
      checkPeriod: 120,
      deleteOnExpire: true,
    },

    /**
     * Redis driver configuration
     */
    redis: {
      host: String(env.REDIS_HOST || '127.0.0.1'),
      port: Number(env.REDIS_PORT || 6379),
      username: String(env.REDIS_USERNAME || ''),
      password: String(env.REDIS_PASSWORD || ''),
      database: Number(env.REDIS_DB || 0),
      tls: false,
    },
  },
} satisfies CacheConfig
