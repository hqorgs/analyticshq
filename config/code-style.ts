import type { PickierOptions } from 'pickier'

const config: PickierOptions = {
  format: {
    extensions: ['ts', 'js', 'stx', 'json', 'yaml', 'md'],
    indent: 2,
    quotes: 'single',
    semi: false,
  },

  rules: {
    // TypeScript rules
    noDebugger: 'off',
    noConsole: 'off',
  },

  pluginRules: {
    // Disable regexp rules that cause false positives on route definitions
    'regexp/no-unused-capturing-group': 'off',
    'regexp/no-super-linear-backtracking': 'off',
    'regexp/optimal-quantifier-concatenation': 'off',
    // Disable style rules that conflict with common patterns or generated code
    'style/brace-style': 'off',
    'style/max-statements-per-line': 'off',
    'style/quotes': 'off',
    'indent': 'off',
    'quotes': 'off',
    // TypeScript rules
    'ts/no-top-level-await': 'off',
    // Console is intentional in this codebase
    'no-console': 'off',
    // Markdown rules — docs are authored prose, not code
    'markdown/heading-increment': 'off',
    'markdown/no-empty-links': 'off',
    'markdown/link-image-style': 'off',
    'markdown/single-title': 'off',
    'markdown/no-multiple-blanks': 'off',
    'markdown/no-reversed-links': 'off',
    'markdown/no-emphasis-as-heading': 'off',
    'markdown/fenced-code-language': 'off',
    'markdown/descriptive-link-text': 'off',
    'markdown/table-column-count': 'off',
    'markdown/no-duplicate-heading': 'off',
    'markdown/heading-style': 'off',
    'markdown/blanks-around-headings': 'off',
    'markdown/no-bare-urls': 'off',
    'markdown/reference-links-images': 'off',
    'markdown/link-image-reference-definitions': 'off',
    'markdown/code-fence-style': 'off',
    'markdown/blanks-around-fences': 'off',
    'markdown/blanks-around-lists': 'off',
    'markdown/blanks-around-tables': 'off',
    'markdown/ul-style': 'off',
    'markdown/ul-indent': 'off',
    'markdown/ol-prefix': 'off',
    'markdown/list-indent': 'off',
    // publint rules — workspace packages build dist/ on demand, so these
    // checks generate noise on a fresh checkout. Re-enable when shipping.
    'publint/file-does-not-exist': 'off',
    'publint/exports-types-should-be-first': 'off',
    'publint/use-type': 'off',
    'publint/has-module-but-no-exports': 'off',
    'publint/exports-missing-root-entrypoint': 'off',
    'publint/file-invalid-format': 'off',
    'publint/bin-file-not-executable': 'off',
    'publint/module-should-be-esm': 'off',
    // We use string concat readably in some places — preserve dev intent.
    'general/prefer-template': 'off',
    'pickier/prefer-template': 'off',
    // The buddy plugin shell deliberately uses `eval "$cmd"` to pass arbitrary
    // user-typed sub-commands through to bun. Block it project-wide rather
    // than scattering per-file disables.
    'shell/no-eval': 'off',
    // Model-driven migrations: new schema goes through ./app/models and
    // `buddy generate:migrations`. These were written by hand and are already
    // applied in production, so they are allowed by name; any new hand-written
    // file still fails the gate.
    'pickier/no-handrolled-migrations': ['error', {
      allow: [
        '0000000001-create-custom_events-table.sql',
        '0000000002-create-goals-table.sql',
        '0000000003-create-page_views-table.sql',
        '0000000004-create-sites-table.sql',
        '0000000005-create-sessions-table.sql',
        '0000000006-create-conversions-table.sql',
        '0000000007-create-subscriptions-table.sql',
        '0000000008-create-users-table.sql',
        '0000000009-alter-custom_events-constraint.sql',
        '0000000010-alter-goals-constraint.sql',
        '0000000011-alter-page_views-constraint.sql',
        '0000000011-drop-geo-region-city.sql',
        '0000000012-alter-sessions-constraint.sql',
        '0000000013-alter-conversions-constraint.sql',
        '0000000014-alter-subscriptions-constraint.sql',
        '0000000015-create-custom_events_ce_site_timestamp-index-in-custom_events.sql',
        '0000000016-create-custom_events_ce_session-index-in-custom_events.sql',
        '0000000017-create-custom_events_ce_name-index-in-custom_events.sql',
        '0000000018-create-custom_events_ce_visitor-index-in-custom_events.sql',
        '0000000019-create-goals_goals_site-index-in-goals.sql',
        '0000000020-create-page_views_pv_site_timestamp-index-in-page_views.sql',
        '0000000021-create-page_views_pv_session-index-in-page_views.sql',
        '0000000022-create-page_views_pv_visitor-index-in-page_views.sql',
        '0000000023-create-page_views_pv_path-index-in-page_views.sql',
        '0000000024-create-page_views_pv_referrer_source-index-in-page_views.sql',
        '0000000025-create-page_views_pv_country-index-in-page_views.sql',
        '0000000026-create-page_views_pv_device_type-index-in-page_views.sql',
        '0000000027-create-page_views_pv_browser-index-in-page_views.sql',
        '0000000028-create-page_views_pv_os-index-in-page_views.sql',
        '0000000029-create-page_views_pv_utm_source-index-in-page_views.sql',
        '0000000030-create-sessions_sessions_site_started-index-in-sessions.sql',
        '0000000031-create-sessions_sessions_visitor-index-in-sessions.sql',
        '0000000032-create-conversions_conv_site_goal_timestamp-index-in-conversions.sql',
        '0000000033-create-subscriptions_subscriptions_provider_id_unique-index-in-subscriptions.sql',
        '0000000034-create-subscriptions_subscriptions_uuid_unique-index-in-subscriptions.sql',
        '0000000035-create-users_users_email_unique-index-in-users.sql',
        '0000000036-create-visitor_salts-table.sql',
        '0000000037-drop-fingerprint-columns-from-page_views.sql',
        '0000000038-auto-misc.sql',
        '0000000041-create-site_members-table.sql',
        '0000000042-create-site_alerts-table.sql',
        '0000000043-create-funnels-table.sql',
        '0000000044-create-segments-table.sql',
        '0000000045-add-revenue-to-conversions.sql',
        '0000000046-add-custom-domain-to-sites.sql',
        '0000000047-create-web_vitals-table.sql',
        '0000000048-add-device-to-web_vitals.sql',
        '0000000049-create-search_queries-table.sql',
        '0000000050-create-site_invites-table.sql',
        '0000000051-add-opt-in-region-geo.sql',
        '0000000052-widen-custom-event-properties.sql',
        '0000000053-create-email-subscriber-tables.sql',
        '0000000054-add-opt-in-city-geo.sql',
        '0000000055-restore-dropped-revenue-and-domain-columns.sql',
        '0000000056-add-platform-admin.sql',
        '0000000057-add-visitor-window.sql',
        '0000000058-add-social-sign-in-columns.sql',
        '0000000059-add-environment-to-events.sql',
        '0000000060-add-site-read-key.sql',
        '0000000061-add-app-mode-to-sites.sql',
        '0000000062-create-framework-support-tables.sql',
        '0000000063-create-hq_connect_codes-table.sql',
        '0000000064-create-jobs-table.sql',
        '0000000065-create-email_suppressions-table.sql',
        '0000000066-create-site_principals-table.sql',
        '0000000067-create-newsletter-list-tables.sql',
        '0000000068-add-hq-connect-failed-attempts.sql',
        // Ported verbatim from bughq's user_avatars migration (0000000061).
        '0000000069-create-user_avatars-table.sql',
        // A NOT VALID foreign key with ON DELETE RESTRICT, which a model cannot
        // express: it keeps a user who still owns a site from being deleted
        // without failing on sites that were already orphaned (#48).
        '0000000070-add-site-ownership-transfer.sql',
        // Per-person email switches keyed by site and user, like site_members,
        // which has no model either (#47).
        '0000000071-create-site_notification_prefs-table.sql',
      ],
    }],
  },

  ignores: [
    '**/fixtures/**',
    '**/coverage/**',
    '**/temp/**',
    // Build caches and vendored deps — never user-editable source
    '**/cache/**',
    '**/storage/framework/cache/**',
    '**/storage/framework/auto-imports/**',
    '**/storage/framework/desktop/**',
    '**/storage/framework/frontend-dist/**',
    '**/storage/framework/server/storage/**',
    // The framework's own default views and components, vendored into
    // storage/framework by the installer and gitignored like the rest of that
    // tree. Editing them is meaningless — they are replaced on every install —
    // but they carried all 72 of the project's lint warnings, which is enough
    // noise to hide a real one in a file we can actually fix.
    '**/storage/framework/defaults/**',
    '**/.bunpress/**',
    '**/docs/deps/**',
    // Generated scaffolds copied into pantry — out of project control
    '**/pantry/**',
  ],
}

export default config
