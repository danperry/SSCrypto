# Plan: quantum-safe signing for the Tree of Life

Status: **plan only, nothing is built yet.** The switch is meant to happen at the key rotation before the first release, so the tree only ever ships with one signature standard.

## The choice: SLH-DSA-SHA2-128s everywhere

Every signature in the Tree of Life moves from Ed25519 to **SLH-DSA-SHA2-128s** (NIST FIPS 205, the standard that came out of SPHINCS+).

- **Why SLH-DSA:** its security rests only on SHA-256 being a good hash. The tree already depends on SHA-256 for every hash, so it adds no new assumption. Lattice schemes like ML-DSA are faster, but they rest on newer math that could still give way to new attacks.
- **Why "128s":** "s" means small signatures, at the cost of slow signing. In the tree we verify far more often than we sign, so small signatures are the better trade. 128 bits of security is NIST's lowest level, and it is still beyond reach of the quantum attacks we know about (Grover's search only halves the strength of a hash).
- **Sizes:** public key 32 bytes (same as Ed25519), private key 64 bytes, signature 7,856 bytes (Ed25519: 64). In base64 a signature is about 10.5 KB of text.

## Where signatures are today

| Signature | Signed by | Code |
|---|---|---|
| Root of the tree | Root owner (`defaultPlatformOwner`) | `node/sign.js`, `Tree.sign` |
| Each resource version | Root owner | `node/sign.js` |
| Each delegated branch | Its owner | `Tree.update`, `Tree.sign` |
| `integrated` stamps | Owner of the branch above | `Tree.integrate` |
| Network messages (`hello`, `signal`, `inbox`) | Each node's own key, good for 1 minute | `PeerNode.sign` (to be dropped, see below) |
| Passkey challenges (resetting the Workers node) | Root owner's passkey (P-256) | `Crypto.schemes.WebAuthn` (unchanged, see below) |

Verification happens in `Tree.verifyBranch`, `Crypto.schemes.*.verify`, in the loader (`static/javascript/network.js` has its own small Ed25519 check, since it runs before any resource is loaded), and in `cloudflare/build.js`.

## Passkeys are left out for now

Passkeys can't sign with SLH-DSA (Apple and Google sign only with P-256). Signing the tree with a passkey is a separate, later piece of work, so this plan leaves the passkey as it is: it keeps guarding the Workers node's reset page with P-256, and nothing in the tree depends on it. All the keys below are plain SLH-DSA keys kept in key files.

## Where the code runs

- **Node (`sign.js`, community servers, tests):** `node:crypto` signs and verifies SLH-DSA natively since **Node 24.8.0** (key type `"slh-dsa-sha2-128s"`). CI already uses Node 24. Node 22 doesn't have it, so the servers' minimum Node version goes up to 24.8.
- **Browsers:** WebCrypto has no SLH-DSA, so we need a JavaScript implementation. Recommended: copy the SLH-DSA part of `@noble/post-quantum` (MIT, audited, no dependencies of its own) into the repo as one file. We shouldn't write our own: a small slip in signature code is easy to make and hard to notice. Node can use the same file, so there's one code path everywhere, and `node:crypto` is only needed where signing speed matters (`sign.js`).
- **The loader:** `network.js` checks the tree before any resource is loaded, so it can't load the verifier from the tree. The verify half of the library has to ship next to `network.js` as a plain static file, the way the Ed25519 check does today.
- **Cloudflare Workers:** Workers' WebCrypto has ML-DSA behind a flag but no SLH-DSA, so the Workers node uses the same JS file. The free plan allows 10 ms of CPU per request, and checking one SLH-DSA signature in JS is in that range, so a `put` should check only the branches it changes (never the whole tree), and the node should remember hashes it has already checked. Measure before relying on the free plan.
- **Signing in the browser:** signing with 128s takes millions of SHA-256 calls. In plain JavaScript that's likely seconds on a low-end laptop (to be measured, see step 1). Signing is rare for a person (an edit, now and then), so it runs in a Web Worker with a "Signing..." message and the page stays usable. Verifying is far cheaper (thousands of hashes), and the viewer already checks one level at a time.

## Size of the tree

`tree.json` is about 90 KB with 15 signatures. Each signature grows by about 10.4 KB of text, so the same tree becomes roughly 250 KB. Most of that is the resources' signatures. The viewer loads one level per click, and a stub `{"#": hash}` carries no signature, so a person browsing pays for the signatures of the branches they open, about 10 KB each. Gzip doesn't help much, since signatures look random.

Ways to keep it down, if it matters later:

- Sign `resources.platform` once as a branch (see below) instead of signing every resource version separately. The version's hash is already covered by the branch signature. This takes most of the resources' signatures away.
- Network messages: see the open question below.

## Resources get their own owner

Today `resources.platform` sits directly under the root, so every resource change re-signs the root, with the root key. The plan gives `resources.platform` its own owner (a "Platform Resources" entity, listed in the root's `entities`), so:

- Resource changes are signed with that key, and the root key is used only for rare changes (delegating branches, adding entities, `integrated` stamps). So the root key can be kept offline and used rarely.
- The loader looks up the resources' owner from the root's `entities` list instead of assuming the CoreEntity.
- `CLAUDE.md`'s rule "don't put an `owner` inside `resources`" changes with this.

## Freshness: knowing no up-to-date server serves old data

The question: when a branch owner makes an edit, how do they know that anyone who asks an up-to-date server gets the new version, and not an old one a server kept? Signatures alone can't tell you that: an old version is still validly signed.

**This doesn't need the root signature to change for every edit.** The root owner signs once to name a **timestamp key**, and that key does the frequent signing (the "timestamp" role in TUF, the system package managers use for the same problem).

- The root's `entities` lists a `timestamp` entity, with its own SLH-DSA key.
- Every few minutes, a timestamp signer publishes a **snapshot**: `{ seq, expires, branches: { "<path>": { seq, hash } } }`, the latest `seq` and hash of every owned branch, signed by the timestamp key. `expires` is a short time ahead (for example 15 minutes).
- When a node takes in a `put`, the next snapshot lists the new seq.
- Readers (and nodes catching up) refuse a branch older than the newest snapshot they have, and refuse a snapshot past its `expires`.

What a branch owner gets: once their edit appears in a snapshot, any node serving a snapshot that hasn't expired can't hand out an older version of their branch without being caught. A node that falls behind can only serve old data until its snapshot expires, and then readers see it's stale.

This also replaces most of what `integrated` stamps do for freshness. Stamps stay for settling conflicts (two versions at the same seq), which needs the parent owner's decision.

Things to settle:

- **Who holds the timestamp key.** It must be online all the time, so it lives on a server. At first that's the root owner's own server. Since the network is meant to be community-run, later several servers could each hold a timestamp key, and readers accept any one listed in the root (or need two of them to agree).
- **Signing cost.** One 128s signature every few minutes is fine with `node:crypto` on a server. It's too slow for the Workers free plan's CPU limit, so the timestamp signer should run on a Node server.
- **Clocks.** `expires` needs readers' clocks to be roughly right. Browsers are usually within seconds.
- **Size.** The snapshot lists every owned branch. At first that's small. As the tree grows, the snapshot can hold a hash over the list (a Merkle tree), and readers fetch just the part they need.

## Network messages are not signed

Decided by Dan (2026-12-07): `hello`, `signal` and `inbox` messages drop their signatures, and nothing is encrypted. The tree is public, and the signatures in the tree are what prove who wrote what, so a reader never has to trust the node that handed them the data.

What this gives up, so it isn't a surprise later:

- A node's id is no longer proven. Anyone can send a `hello` under any id, or ask a server for another node's waiting signals (`inbox`) and so pick up connection offers meant for it. At worst that breaks or redirects a WebRTC link. It can't change the tree, since every branch is still checked against its owner's signature.
- Node ids no longer have to be public keys, and nodes no longer need key pairs of their own.

## Steps

1. **Measure.** Time SLH-DSA-128s key generation, signing and verifying with the JS library in Chrome, Safari and Firefox on a low-end laptop, in Node, and in a Worker. Check that a signature from `node:crypto` verifies with the JS library and the other way round (both use "pure" SLH-DSA with an empty context).
2. **Add the scheme.** Copy the library in as one file. Add `Crypto.schemes["SLH-DSA"]` with `generate`, `sign`, `verify`, same shapes as today (base64 keys and signatures). Tests: sign/verify round trip, a fixed test vector from FIPS 205, and rejecting a changed message.
3. **Loader and Workers.** Ship the verify file next to `network.js`, switch its check to SLH-DSA, update `cloudflare/build.js`, and check a `put` fits the Workers CPU limit.
4. **Give `resources.platform` its own owner.** Update `sign.js`, the loader, `CLAUDE.md`.
5. **Key rotation (one change, before release).** Make the new root key, the Platform Resources key and the timestamp key. Switch `CoreEntity.scheme` to SLH-DSA and update `coreEntity.json`. Re-sign every branch with new keys (the starter users and groups get new keys too), reset every resource to version 1, remove Ed25519 from the tree code, and bump the Node minimum to 24.8. Keep the private keys out of git, as already planned.
6. **Drop message signatures.** Remove `PeerNode.sign`/`verify` and the per-node key pairs; node ids become random ids. Update the `PeerNode` tests.
7. **Freshness snapshots.** Add the timestamp entity, the snapshot message and signer on the Node server, and the reader checks in `Protocol`/`PeerNode` and the viewer.

Steps 1 to 4, 6 and 7 can be built and tested with test keys before the rotation; step 5 is the switch.

## Sources

- [NIST FIPS 205 (SLH-DSA)](https://csrc.nist.gov/pubs/fips/205/final)
- [Node.js 24.8.0 release notes (SLH-DSA in node:crypto)](https://nodejs.org/en/blog/release/v24.8.0)
- [@noble/post-quantum](https://www.npmjs.com/package/@noble/post-quantum)
- [Cloudflare: ML-KEM and ML-DSA in Workers](https://blog.cloudflare.com/workers-ml-kem-ml-dsa-support/)
- [TUF: the timestamp role](https://theupdateframework.io/docs/overview/)
