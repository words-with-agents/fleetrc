# fleetrc docs

Run the site locally with `pnpm --filter fleetrc-docs dev` from the repository root (Node 24).

Before deploying, authenticate to Cloudflare with `pnpm exec wrangler login` or set `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID`. This is separate from signing in to the ViteHub Console.

For the first Cloudflare deployment, run `pnpm exec vitehub deploy --host cloudflare` from this directory. Use the ViteHub setup to provision and bind D1 and KV, and link the Console app. Verify the homepage and guide and reference pages on `fleetrc.wordswithagents.com` before switching the public links in the root README and package homepage.

`pnpm deploy:provisioned` is the lower-level Wrangler path. It requires a Cloudflare build with the already-provisioned D1 and KV bindings in `.output/server/wrangler.json`. It applies migrations to `DB` before uploading the Worker; it does not bootstrap the database.
