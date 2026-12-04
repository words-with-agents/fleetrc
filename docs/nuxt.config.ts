import { cp, mkdir, rm } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { detectHost } from 'vite-hub'

// Local builds and CI run on Node with SQLite. `vitehub deploy --host cloudflare` (which sets VITEHUB_HOST) targets
// Cloudflare with D1 and KV, and `pnpm run deploy` applies D1 migrations and uploads the Worker.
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
      url: 'https://fleetrc.loadsheet.dev',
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
    database: host === 'cloudflare'
      ? { driver: 'cloudflare', databaseName: 'fleetrc-docs', migrateOnDeploy: true }
      : true,
    // Content keeps GitHub answers that never change (commits, trees, archives) here, so a new Worker isolate opens the
    // Console overview with a few GitHub requests instead of reading every commit again.
    kv: host === 'cloudflare'
      ? { driver: 'cloudflare', namespaceName: 'fleetrc-docs' }
      : true,
    console: true,
  },
  nitro: {
    cloudflare: {
      wrangler: {
        routes: [{ pattern: 'fleetrc.loadsheet.dev', custom_domain: true }],
        workers_dev: false,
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
