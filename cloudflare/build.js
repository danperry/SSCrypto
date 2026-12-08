// Gets the Cloudflare Worker node (cloudflare/worker.js) ready: writes cloudflare/build/.
//
// Workers can't run code from text (no import of data: URLs), so the Worker can't load
// resources from tree.json the way network.js does. Instead this checks each resource's
// signature against the CoreEntity, then writes its exact code to a file the Worker
// bundles. It also writes the files the server pages need, the same ones node/server.js
// serves, and node/server.js itself for the /tree-of-life-server.js download. Each build
// gets a launch id (the time it was built): the Worker starts from scratch when it changes.
//
// Run: node cloudflare/build.js (the deploy steps in cloudflare/README.md run it for you)
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const root = path.join(__dirname, '..');
const out = path.join(__dirname, 'build');
const read = file => fs.readFileSync(path.join(root, file), file.endsWith('.png') ? 'base64' : 'utf8');

// The same files node/server.js serves, by URL path (images as base64 text), and two of its own.
const repo = {
  '/': 'node/server.html',
  '/node.html': 'node/node.html',
  '/n': 'node/node.html',
  '/style.css': 'node/style.css',
  '/viewer.js': 'node/viewer.js',
  '/favicon.svg': 'node/favicon.svg',
  '/favicon-32.png': 'node/favicon-32.png',
  '/apple-touch-icon.png': 'node/apple-touch-icon.png',
  '/index.html': 'index.html',
  '/tree.json': 'tree.json',
  '/coreEntity.json': 'coreEntity.json',
  '/static/javascript/network.js': 'static/javascript/network.js',
  // Only on this node: make the owner's passkey, and reset the tree with it.
  '/passkey.html': 'cloudflare/passkey.html',
  '/reset.html': 'cloudflare/reset.html'
};
const files = {};
for (const [url, file] of Object.entries(repo)) files[url] = read(file);

// The CoreEntity's public key, for checking each resource's signature.
const { publicKey } = JSON.parse(files['/coreEntity.json']);
const key = crypto.createPublicKey({ key: { kty: 'OKP', crv: 'Ed25519', x: Buffer.from(publicKey, 'base64').toString('base64url') }, format: 'jwk' });

fs.rmSync(out, { recursive: true, force: true });
fs.mkdirSync(path.join(out, 'resources'), { recursive: true });

// Each resource version as its own module, and a list the Worker imports them from.
let list = '';
for (const [id, resource] of Object.entries(JSON.parse(files['/tree.json']).resources.platform)) {
  for (const [version, { code, signature }] of Object.entries(resource.versions)) {
    if (!crypto.verify(null, Buffer.from(`${id}/${version}\n` + code), key, Buffer.from(signature, 'base64'))) {
      throw new Error(`${id} version ${version} isn't signed by the CoreEntity`);
    }
    fs.writeFileSync(path.join(out, 'resources', `${id}-${version}.js`), code);
    list += `  "${id}/${version}": () => import("./resources/${id}-${version}.js"),\n`;
  }
}
fs.writeFileSync(path.join(out, 'resources.js'), `export default {\n${list}};\n`);
fs.writeFileSync(path.join(out, 'files.js'), `export const files = ${JSON.stringify(files)};\nexport const serverCode = ${JSON.stringify(read('node/server.js'))};\nexport const launch = ${JSON.stringify(new Date().toISOString())};\n`);
console.log(`Wrote ${out}`);
