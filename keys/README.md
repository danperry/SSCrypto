# Keys

`defaultPlatformOwner.json` is the **private** key of the Default Platform Owner, the
CoreEntity that owns the root of the Tree of Life and signs every resource (its public key is
in `../coreEntity.json`). `node node/sign.js` uses it.

**It's committed here on purpose, for now**, so the first release can be built and
signed from anywhere. That means anyone who can read this repo (and `node/app.js`, which
serves this folder; the Cloudflare site leaves it out) can sign trees and resources
as the platform owner.

Before a real release: make a new key, keep it out of git, put its public key in
`coreEntity.json`, and run `node node/sign.js <new key file>`.
