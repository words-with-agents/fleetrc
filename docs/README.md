# fleetrc docs

Run the site locally with `pnpm --filter fleetrc-docs dev` from the repository root (Node 24).

For the first Cloudflare deployment, run `pnpm exec vitehub deploy --host cloudflare` from this directory. Use the ViteHub setup to provision and bind D1 and KV, and link the Console app. Verify the homepage and guide and reference pages on `fleetrc.loadsheet.dev` before switching the public links in the root README and package homepage.

`pnpm deploy:provisioned` is the lower-level Wrangler path. It requires a Cloudflare build with the already-provisioned D1 and KV bindings in `.output/server/wrangler.json`. It applies migrations to `DB` before uploading the Worker; it does not bootstrap the database.
