// CoreEntity: the owner of the root of the tree. Every signature check traces back to this key.
// The public key is read from coreEntity.json next to index.html, so it can be changed without a new version.
const file = await (await fetch(new URL("coreEntity.json", document.baseURI), { cache: "no-cache" })).json();

export const id = "defaultPlatformOwner";
export const type = "User";
export const name = "Default Platform Owner";
export const scheme = "Ed25519";
export const publicKey = file.publicKey;

// The owner's passkey (WebAuthn), from coreEntity.json: { id, publicKey, rpId }, or null
// until one is registered. Made at /passkey.html on the site named by rpId; only pages
// there can ask it to sign. For now it guards owner-only actions (like resetting the
// Workers node's tree); the root itself is still signed with the Ed25519 key above.
export const passkey = file.passkey || null;
