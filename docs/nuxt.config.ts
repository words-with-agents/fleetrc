import { cp, mkdir, rm } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { detectHost } from 'vite-hub'

// Local builds and CI run on Node with SQLite. Cloudflare Workers Builds deploys main: it sets WORKERS_CI, so its build
// targets Cloudflare with the D1 database and KV namespace pinned below. From docs/, `pnpm run deploy:provisioned`
// applies D1 migrations and uploads the Worker. `vitehub deploy --host cloudflare` still deploys by hand.
const host = detectHost() ?? 'node'

const root = new URL('./', import.meta.url)
const repo = new URL('../', root)
const generated = new URL('.generated/public/', root)

// The brand files, from where the README shows them, so the site and the README can't drift apart.
const brand = ['logo.svg', 'favicon.svg']

export default defineNuxtConfig({
  modules: [
    'vite-hub/nuxt',
    'vite-hub/docs/nuxt',
    async (_, nuxt) => {
      await rm(generated, { recursive: true, force: true })
      await mkdir(generated, { recursive: true })
      for (const file of brand)
        await cp(new URL(`.github/assets/${file}`, repo), new URL(file, generated))
      nuxt.options.nitro.publicAssets ??= []
      nuxt.options.nitro.publicAssets.push({ dir: fileURLToPath(generated), maxAge: 60 * 60 * 24 })
    },
  ],
  app: {
    head: {
      link: [{ rel: 'icon', href: '/favicon.svg', type: 'image/svg+xml' }],
    },
  },
  docs: {
    site: {
      name: 'fleetrc',
      url: 'https://fleetrc.wordswithagents.com',
      description: 'The same agent skills, instruction files, MCP servers and hooks on every agent and every machine.',
      logo: { light: '/logo.svg' },
    },
    // The header links beside the logo. ViteHub Docs names the first one "Docs" and the rest by their labels.
    start: {
      section: 'guide',
      links: [
        { label: 'Guide', to: '/guide' },
        { label: 'Manifest', to: '/guide/manifest' },
        { label: 'CLI', to: '/reference/cli' },
      ],
    },
    github: { repo: 'words-with-agents/fleetrc', dir: 'docs/content' },
    socials: [
      { label: 'fleetrc on npm', icon: 'i-simple-icons-npm', to: 'https://www.npmjs.com/package/fleetrc' },
      { label: '@_onmax on X', icon: 'i-simple-icons-x', to: 'https://x.com/_onmax' },
    ],
    seoAudit: 'error',
    // The install tabs' order and logos.
    parser: 'parser.ts',
  },
  vitehub: {
    name: 'fleetrc-docs',
    // The CMS keeps editor sessions here. Pages and their history live in the GitHub repository.
    // databaseId and namespaceId pin what `vitehub deploy` created: Workers Builds builds from a clean checkout without
    // app/.vitehub/provision.json, and the KV binding would otherwise make wrangler create another namespace.
    database: host === 'cloudflare'
      ? { driver: 'cloudflare', databaseName: 'fleetrc-docs', databaseId: '152d561e-e626-4dc6-98e8-343a1c9b156b', migrateOnDeploy: true }
      : true,
    // Content keeps GitHub answers that never change (commits, trees, archives) here, so a new Worker isolate opens the
    // Console overview with a few GitHub requests instead of reading every commit again.
    kv: host === 'cloudflare'
      ? { driver: 'cloudflare', namespaceName: 'fleetrc-docs', namespaceId: 'a24c432217a042ccbf410344b2b07d19' }
      : true,
    console: true,
  },
  nitro: {
    cloudflare: {
      wrangler: {
        routes: [
          { pattern: 'fleetrc.wordswithagents.com', custom_domain: true },
          { pattern: 'fleetrc.loadsheet.dev', custom_domain: true },
        ],
        workers_dev: false,
        // The public key of the ViteHub Console link (app 44008245), so the Console's signed requests verify.
        vars: {
          VITEHUB_CONSOLE_KEY_CONSOLE_44008245: 'od4nmkSJ0yV9KcG6N6WrdOy8kkWo3iRlO3I-ugr-zr4',
        },
      },
    },
  },
  fonts: {
    // The ViteHub theme names Geist only in --font-sans and --font-mono, which @nuxt/fonts 1.x doesn't scan.
    families: ['Geist', 'Geist Mono'].map(name => ({
      name,
      provider: 'google',
      weights: ['400 700'],
      styles: ['normal'],
      subsets: ['latin', 'latin-ext'],
      global: true,
    })),
  },
  compatibilityDate: '2026-11-01',
})
