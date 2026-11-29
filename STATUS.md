# SSCrypto status

Where the work stands, and what's next. The rules for working in this repo are in [CLAUDE.md](CLAUDE.md).

## What exists

- A signed JSON tree with delegated ownership (`Tree`), entities referenced by id and listed in `entities` on owned branches, a JSONPath-subset query language (`Query`), and `get`/`put` protocol messages handled in memory (`Protocol`).
- **Resources live in the Tree of Life.** `tree.json` has a root-level `resources` object; its `platform` field has every resource's code and signature. `node node/sign.js` builds it from `static/Resources/` and re-signs the root; the loader (`static/javascript/network.js`) reads resources from it. Every resource has tests; `node node/test.js` runs them (and fails if `tree.json` is out of date), and CI runs it plus `node node/check-tree.js` before deploying. `.github/workflows/deploy.yml` publishes only `index.html`, `tree.json`, `coreEntity.json` and `static/javascript/network.js` to Cloudflare Pages at https://treeoflife.ridgevalley.io (project `tree-of-life`, secrets `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID`).
- **Every resource is at version 1, changed in place**, so the first release is one complete set. Version control comes later; even after trying it, the plan is to reset every resource to version 1 again before the official release. The old `Cow` test resource and all older versions were removed.
- `tree.json` (repo root) is the Tree of Life ("ToL"), the saved tree: root owned by `defaultPlatformOwner` ("Default Platform Owner"), `resources.platform`, a `documentation.protocol` section explaining the protocol in plain language, and starter dummy users and groups under `games` and `club`. `TreeStore` keeps it in localStorage and `tree.json`, and loads whichever has the higher root `seq` (localStorage when equal); `node/app.js` has a temporary `PUT /tree.json` endpoint.
- The resources run in Node: `node/browser.js` has the browser stand-ins (`fetch` for files, `document.baseURI`, in-memory `localStorage`) used by both `node/test.js` and `node/check-tree.js`, which loads `tree.json` and verifies it against CoreEntity. With `saveToDisk: true`, `TreeStore.save` writes `tree.json`, so TreeStore is also the disk store in Node. Node 22 (what CI uses) accepts the browser-exported key's `"alg": "Ed25519"` label, so Crypto needs no change.
- The root key is the Default Platform Owner's (the same key pair Dan used before, renamed from `danperry`). Public in `coreEntity.json`; **the private key is committed at `keys/defaultPlatformOwner.json` for now**, so anyone (including cloud sessions) can run `node node/sign.js`. A browser that saved the key under the old `danperry` id still works: baseApp takes the id and name from CoreEntity.

- The page (baseApp) shows the Tree of Life at the top as collapsible branches. It asks for the tree with the resources' code left out, and each left-out part has a "load branch" link that sends a `get` for it. Below the tree: a description of each top-level section, then the demo of signing, queries and the protocol.

## Known gotcha

- `TreeStore` only compares the **root** `seq`. An edit to a delegated branch (e.g. `games`) bumps that branch's `seq`, not the root's, so it doesn't count as newer. If `tree.json` only changed below the root, clear the browser's copy with `localStorage.removeItem("SSCrypto.tree")` as before.

## Next steps

1. **A client way to make changes:** edit a branch, sign it, and send it as a `put`.
2. **Then the server.** Decisions Dan still needs to make first:
   - Is the server the main store everyone syncs with, or one peer among many?
   - Transport and hosting: a single `POST /protocol` (JSON in, JSON out), maybe WebSocket for live updates; HTTPS and CORS if it's hosted anywhere but locally.
   - Are all reads public, or do some branches need signed requests and read permissions?
   - How peers catch up: "changes since seq X", or comparing `{"#": hash}` stubs.
3. **Before going public:** make a new root key and keep it out of git (the current one is public in this repo, see [keys/README.md](keys/README.md)); reset every resource to version 1; keep private keys out of plain localStorage (non-extractable keys in IndexedDB, or encrypted with a passphrase); add size, query-cost and rate limits; add a protocol version to messages (`{ v: 1, type, ... }`); retire `PUT /tree.json`.

## Later

- Sub-populations with different security levels, including multiple signatures (a Population has one key for now).
- Resources owned by entities other than the root (the loader only accepts the CoreEntity today; such resources could be delegated branches inside `resources`).
- Two different edits signed with the same `seq` (e.g. one key used on two devices).
- Version control for resources (new versions that only expand, tested against earlier versions' tests).
- The browser loads resources from `tree.json` on the server, not from the newer copy TreeStore may have in localStorage.
