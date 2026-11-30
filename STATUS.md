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

- **Nodes and the server.** `PeerNode` (a resource, so it's signed in the ToL) is one node of the network, and the same code runs in the browser and in `node/server.js`. It answers `get`/`put` for its tree, signed `hello` (discovery), `peers`, signed `signal` (WebRTC set-up messages) and signed `inbox`. Browser nodes link to each other with WebRTC data channels (STUN only, no TURN), answer each other's `get`s, and pass signals on for peers they're linked to, so linked peers can introduce each other. `node/server.js` is the whole server in one file: run from the repo it reads its pages and `tree.json` from the repo, and every server hands out `/tree-of-life-server.js`, a copy of itself with all of those files (and its newest tree) built in, so people can run their own without the repo or GitHub. It serves `POST /api`, its page `/` (`node/server.html`, styled via `node/style.css`: a ToL viewer that fetches one level per click and checks each answer's signature, a link to launch a browser node, and how to run the single file on your own computer, a Linux server/Raspberry Pi, Fly.io or Railway), and `/node.html` (a browser node whose first connection is that server; `?server=` picks another). It never serves `keys/`. Accepted puts are saved to `tree-of-life-data.json` in the folder it runs from. `node/app.js` is still the local dev server for the app (with `PUT /tree.json`).
- **A free node on Cloudflare Workers (Dan's own, not on the public pages).** `cloudflare/` runs the same `PeerNode` in one Durable Object, with the same pages and `POST /api`, and saves the tree in the Durable Object's storage. Workers can't import code from text, so `cloudflare/build.js` checks each resource's signature and writes its code out for the Worker to bundle. Tested locally with `wrangler dev` (two browser nodes linked through it; a put survived a restart). Deploy by hand with the "Deploy the Workers node" workflow or wrangler, see [cloudflare/README.md](cloudflare/README.md). Not deployed yet.
- **Branding and the launch QR code.** Both server pages use the Tree of Life tree icon, on a white tile in the header, the hero and the browser node's header. Nothing on them names Ridge Valley or Dan, since the network is meant to be run by its community. `node/favicon.svg`, `favicon-32.png` and `apple-touch-icon.png` show the same tree, white on dark green; the single file keeps the PNGs as base64. The server page shows a QR code that opens a browser node, in the theme's dark green `#1d3a2c`, with round dots, round corner eyes and the tree in the middle. People can save it as PNG or SVG to print. To keep it small, it encodes the short address `HTTP://<host>/N`: capitals let QR use its compact alphanumeric mode, and the server answers `/n` and `/N` with the browser node. It uses error correction level Q, so an IP address with a port fits in version 2 (25 x 25). The `QRCode` resource makes it with no libraries (levels Q and H, versions 1 to 10, byte and alphanumeric modes). Its grids match python-qrcode on 112 test grids. ZXing, the engine behind many phone scanners, decodes the saved PNG at 120 px wide, rotated and blurred. OpenCV's stricter detector can't read round eyes. It hasn't been tried with a real phone yet.
- Query results now always keep an owned branch's `owner`, `entities`, `seq` and `signature`, even when `omit` matches them, so one-level answers verify.

## Known gotcha

- `TreeStore` only compares the **root** `seq`. An edit to a delegated branch (e.g. `games`) bumps that branch's `seq`, not the root's, so it doesn't count as newer. If `tree.json` only changed below the root, clear the browser's copy with `localStorage.removeItem("SSCrypto.tree")` as before.

## Next steps

1. **A client way to make changes:** edit a branch, sign it, and send it as a `put`.
2. **Grow the network.** The server and browser nodes exist (see above). Still open:
   - Deploy the Workers node (`cloudflare/`) and point browser nodes at it. Community servers still need a real host (Cloudflare Pages is static and can't run them).
   - Servers talking to other servers (Node has no built-in WebRTC; HTTP between servers is the simple option), and servers syncing trees with each other.
   - Browser nodes only hold the tree while their tab is open, and don't pass `put`s on yet.
   - The hosting steps on the page (Fly.io, Railway, systemd) haven't been tried on real accounts.
   - Scan the launch QR code with real phones (iPhone camera, Android camera/Google Lens); if one struggles, switch the corner eyes back to (rounded) squares in `QRCode.svg`.
   - Are all reads public, or do some branches need signed requests and read permissions?
   - How peers catch up: "changes since seq X", or comparing `{"#": hash}` stubs.
   - Signals are signed but not encrypted, so a server can read the connection details passing through it.
3. **Before going public:** make a new root key and keep it out of git (the current one is public in this repo, see [keys/README.md](keys/README.md)); reset every resource to version 1; keep private keys out of plain localStorage (non-extractable keys in IndexedDB, or encrypted with a passphrase); add size, query-cost and rate limits; add a protocol version to messages (`{ v: 1, type, ... }`); retire `PUT /tree.json`.

## Later

- Sub-populations with different security levels, including multiple signatures (a Population has one key for now).
- Resources owned by entities other than the root (the loader only accepts the CoreEntity today; such resources could be delegated branches inside `resources`).
- Two different edits signed with the same `seq` (e.g. one key used on two devices).
- Version control for resources (new versions that only expand, tested against earlier versions' tests).
- The browser loads resources from `tree.json` on the server, not from the newer copy TreeStore may have in localStorage.
