// Puts every resource into tree.json and signs it with the platform owner's key.
//
// For each static/Resources/<id>/ it reads info.json and each version's resource.js,
// signs "<id>/<version>\n" plus the code, and writes them all into the root's
// resources.platform object in tree.json. If that changed, the root is signed again.
// For now every branch stays at seq 1 (the root's seq is set back to 1 here). Each
// signing also gives the root a new "launch" time, so nodes that hold an older launch
// start again from scratch with this tree (see Protocol). The Cloudflare node stamps a
// new launch on each deploy too.
//
// Run: node node/sign.js [private key file]
// The key file (default keys/defaultPlatformOwner.json) holds a saved User with a
// "privateKey" property (JWK), or just the JWK.
//
// WARNING: for now the private key is committed to this repo on purpose, so anyone
// who can read the repo (or the deployed site) can sign as the platform owner.
// Make a new key, keep it out of git, and update coreEntity.json before a real release.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const browser = require('./browser');

const root = path.join(__dirname, '..');
const resources = path.join(root, 'static', 'Resources');
const treeFile = path.join(root, 'tree.json');
const keyFile = process.argv[2] || path.join(root, 'keys', 'defaultPlatformOwner.json');

const saved = JSON.parse(fs.readFileSync(keyFile, 'utf8'));
const privateKey = crypto.createPrivateKey({ key: saved.privateKey || saved, format: 'jwk' });
const publicKey = crypto.createPublicKey(privateKey);

// Make sure this key is the one coreEntity.json says owns the root.
const core = JSON.parse(fs.readFileSync(path.join(root, 'coreEntity.json'), 'utf8'));
const publicBase64 = Buffer.from(publicKey.export({ format: 'jwk' }).x, 'base64url').toString('base64');
if (publicBase64 !== core.publicKey) {
  console.error(`This key's public key is ${publicBase64}, but coreEntity.json has ${core.publicKey}.`);
  process.exit(1);
}

// Every resource, with its code and signatures, as it goes in the tree.
const platformResources = {};
for (const id of fs.readdirSync(resources).sort()) {
  const infoFile = path.join(resources, id, 'info.json');
  if (!fs.existsSync(infoFile)) continue;
  const info = JSON.parse(fs.readFileSync(infoFile, 'utf8'));

  for (const version of Object.keys(info.versions)) {
    const code = fs.readFileSync(path.join(resources, id, version, 'resource.js'), 'utf8');
    const signature = crypto.sign(null, Buffer.from(`${id}/${version}\n` + code), privateKey).toString('base64');
    info.versions[version] = { ...info.versions[version], code, signature };
  }
  platformResources[id] = info;
}

async function main() {
  const tree = JSON.parse(fs.readFileSync(treeFile, 'utf8'));
  const changed = JSON.stringify(tree.resources?.platform) !== JSON.stringify(platformResources);
  tree.resources = { ...tree.resources, platform: platformResources };
  // The loader reads the resources from tree.json, so write them before loading Tree.
  fs.writeFileSync(treeFile, JSON.stringify(tree, null, 2) + '\n');

  browser({ saveToDisk: false });
  const Network = await browser.loadNetwork();
  const Tree = await Network.loadResource('Tree', 1);
  const { User } = await Network.loadResource('Entity', 1);
  const owner = new User({ ...saved, id: core.id });

  const rootSigned = await owner.verify(await Tree.contentHash(tree), tree.signature);
  if (!changed && rootSigned && tree.seq === 1) return console.log('tree.json is already up to date.');

  tree.seq = 1;
  tree.launch = new Date().toISOString();
  await Tree.sign(tree, owner);
  fs.writeFileSync(treeFile, JSON.stringify(tree, null, 2) + '\n');
  console.log(`Signed ${Object.keys(platformResources).length} resources into tree.json (root seq ${tree.seq}).`);
}

main().catch(error => {
  console.error(error.message);
  process.exit(1);
});
