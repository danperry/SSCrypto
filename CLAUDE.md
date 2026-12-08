# SSCrypto

## Rules

- Always run `git push` right after every `git commit` in this repo.
- Keep all code as simple and concise as possible, so even coding hobbyists can understand it. Prefer the plainest approach: few moving parts, few abstractions, no extra dependencies.
- [STATUS.md](STATUS.md) says where the work stands and what's next. Keep it up to date when something there gets done or changes.

## Resources

Resources are standard JavaScript modules that live in the Tree of Life: `tree.json` has a root-level `resources` object whose `platform` field holds them: `resources.platform` is `{ <id>: { current, description, versions: { <version>: { added, notes, code, signature } } } }`. The source files they're built from are in `static/Resources/`.

- Each folder in `static/Resources/` is a resource named by the folder (for example `Tree`, `baseApp`). It has `info.json` (`current`, `description`, and for each version `added`: each property or function with its parameters, e.g. `"hash(text)"`, mapped to a description, plus optional `notes`) and a numbered folder per version with `resource.js` and `tests/`.
- **For now every resource is version 1 and is changed in place**, until the first release has version control. Edit `static/Resources/<id>/1/resource.js` directly; don't add version 2. Dependencies load with `const Tree = await Network.loadResource("Tree", 1);`.
- `await Network.loadResource(id, version)` reads `tree.json`, checks the version's signature against the CoreEntity in `coreEntity.json`, and gives the module's exports. It can use top-level `await`. `Network` is a global (the loader imports the checked code, which can't use relative imports).
- `index.html` loads the current `baseApp` and calls its exported `run()`.
- After changing anything in `static/Resources/`, run `node node/sign.js`. It signs each version (`signature` is the owner's signature over `"<id>/<version>\n"` plus the code), writes them into `tree.json`'s `resources.platform`, sets the root `seq` to 1, gives the root a new `launch` time, and signs the root again. The private key is committed at `keys/defaultPlatformOwner.json` for now (see [keys/README.md](keys/README.md)), so any session can sign.
- A test file in `tests/` is a standard module whose default export is `{ "test name": resource => { ... } }`. Tests import `assert` from `node:assert/strict` and can use the global `Network`. Run `node node/test.js`; it also fails if `tree.json` is out of date with the source files. CI runs it and `node node/check-tree.js` before deploying.
- Keep every test passing when you change a resource in place. Once version control comes back, new versions will have to keep everything earlier versions had (`node/test.js` already checks that).

## Tree

- `Tree` holds a signed JSON tree. The root is owned by the CoreEntity (`defaultPlatformOwner`, "Default Platform Owner") and holds `resources.platform`, so the root signature covers every resource. Don't put an `owner` property inside `resources`: it would make that part a delegated branch. Reserved property names: `owner` (the id of the entity that owns that branch; older trees may hold the whole record), `entities` (on an owned branch, `{ id: record }` of the entities its owner lists), `seq` (update counter), `signature`, `launch` (on the root: when the root owner last started the whole tree from scratch, see below), `integrated` (on a delegated branch, `{ seq, hash, signature }`: the owner of the branch above has taken in that version), and `{"#": hash}` (a left-out part).
- An owner signs its branch down to the next `owner` and no further. The root owner is `CoreEntity`.
- A delegated branch changes without its parent (its owner bumps its `seq` and signs it). The parent's owner takes a version in by signing its `integrated` stamp. A version newer than the stamp is valid but pending; one older than the stamp, or different at the same `seq`, is refused, so the parent's stamp settles conflicts.
- An owner id is looked up in the `entities` lists of the owned branches above it, nearest first, up to the root, so lower branches can use entities listed higher up. A branch's own list never counts for its own owner, except at the root: the root's owner is looked up in the root's own list, and `verify` still checks it matches CoreEntity. Other references to entities (e.g. a Population's `members`) are ids too.
- **For now every branch stays at `seq` 1 in `tree.json`** (and every resource at version 1); the only other version number is `VERSION` in `node/server.js`. Nodes still bump `seq` on edits at runtime, but each relaunch starts again from `tree.json`: a root with a newer `launch` replaces a node's whole tree, and puts from another launch are refused (`Protocol`). The Cloudflare Workers node signs a new `launch` into the root on every deploy, and every node that polls a server picks it up from that server's `hello` answer, so the relaunch spreads through the network.
- `Query` uses a subset of JSONPath: `Query.run(tree, { select, omit })`.
- `TreeStore` keeps the tree in localStorage and `tree.json` in the repo root, and loads the one from the newer `launch`, then whichever has the higher root `seq` (localStorage when equal). For now `node/app.js` has a `PUT /tree.json` endpoint that writes it to disk.
