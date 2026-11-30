# The Tree of Life node on Cloudflare Workers

A free, always-on Tree of Life node on Cloudflare's free plan. It's the same `PeerNode`
as `node/server.js`, with the same pages and the same `POST /api`, so browser nodes can
use it like any other server (`/N?server=https://...` or its own `/N` page).

This is only for the repo owner's own node. The public server page and the downloadable
server don't mention it; community nodes run `tree-of-life-server.js`.

## How it works

- `worker.js` sends every request to one Durable Object, `TreeNode`. It runs the
  `PeerNode`, keeps the peers and their waiting signals in memory (like the Node server),
  and saves the tree in the Durable Object's own storage after each accepted `put`.
- Workers can't run code from text, so `network.js` can't load resources there.
  `build.js` checks each resource's signature in `tree.json` against `coreEntity.json`
  and writes its exact code to `build/`, which the Worker bundles. It also writes the
  pages, and `node/server.js` for the `/tree-of-life-server.js` download.
- Signaling is the same HTTP polling the Node server uses (`hello`, `signal`, `inbox`),
  so no WebSockets are needed.
- **For now it takes updates in for the root's owner.** With the `ROOT_KEY` secret (the
  saved `defaultPlatformOwner` from `keys/`), every update it accepts to a branch just
  below the root (like `games` or `club`) gets an `integrated` stamp signed with the root
  key, and the stamped branch goes back out to every node that polls it. Community
  servers send it their updates (their `SERVERS` setting points here by default) and
  poll it for the stamped ones. Without the secret it just passes updates on.
- When it starts, it combines the `tree.json` it was built with and its saved tree
  branch by branch, keeping the newer of each, so a redeploy doesn't lose updates.

## Deploy

It deploys itself whenever a merge to master changes something it's built from (the resources, `tree.json`, the pages, `cloudflare/`, ...). To deploy by hand from GitHub: Actions, "Deploy the Workers node", Run workflow. It uses the repo's
`CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` secrets; the token needs the
"Workers Scripts: Edit" permission as well as Pages.

From your computer (Node 22):

    node cloudflare/build.js
    npx wrangler@4 login
    npx wrangler@4 deploy --config cloudflare/wrangler.toml
    npx wrangler@4 secret put ROOT_KEY --config cloudflare/wrangler.toml < keys/defaultPlatformOwner.json

It answers at `https://tree-of-life-node.<your subdomain>.workers.dev`. Deploy again
after `tree.json` or the resources change, so new nodes start from the new tree.

Try it locally with `npx wrangler@4 dev --config cloudflare/wrangler.toml` after the
build step (put `ROOT_KEY=<the key file's JSON on one line>` in `cloudflare/.dev.vars` to
try integrating).

## Free plan limits

About 100,000 requests a day. Each open browser node asks twice every 3 seconds
(`hello` and `inbox`), so one tab open all day is roughly 58,000 requests. Past the
limit, requests fail until the next day (no charge). The Durable Object stays awake
while browser nodes are polling, which fits in the free plan's daily duration.
