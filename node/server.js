// A Tree of Life server: a PeerNode (the same code that runs in the browser) behind a
// small HTTP server. It needs Node.js 22 or newer and nothing else.
//
// The server is one file. Run from the repo, it reads its files (the pages, tree.json,
// coreEntity.json, network.js) from the repo. Every server also hands out a copy of
// itself at /tree-of-life-server.js: this code with all of those files built in, so
// that one file is all anyone needs to run their own server.
//
//   node node/server.js                       http://127.0.0.1:8080, only this computer
//   HOST=0.0.0.0 PORT=80 node node/server.js  open to the network
//
//   GET  /                         the server's page: a Tree of Life viewer and how to run a server
//   GET  /node.html (or /n, /N)    a browser node whose first connection is to this server
//   GET  /tree-of-life-server.js   this server as one file, to download and run anywhere
//   POST /api                      a message for the node, as JSON; the answer is JSON.
//                                  See PeerNode: get, put, hello, peers, signal, inbox.
//                                  Also { type: "join", address }: connect to the server at
//                                  that address, and to the servers it knows (PeerNode.join).
//   GET  /peers                    the peers this server is in touch with, as JSON
//   GET  /viewer.js                the tree viewer and editor both pages use
//   GET  /style.css, the icons, /tree.json, /coreEntity.json, /static/javascript/network.js, /index.html
//                                  the files the pages need to load the resources (and the app)
//
// A put that the node accepts is saved to tree-of-life-data.json in the folder you run
// it from (or TREE_FILE). Next time, the newer parts of that copy and of the built-in
// tree are combined, branch by branch, so nothing newer is lost. If one of them is from a
// newer launch of the tree (see Protocol), that one is used and the other dropped.
//
// Updates spread: the server sends every update it accepts to the servers in SERVERS
// (comma-separated addresses; for now, by default, the test node on Cloudflare that
// takes updates in for the root's owner) and to every node that polls it, and polls
// those servers for updates every few seconds. SERVERS= (empty) turns that off.
// ADDRESS=<web address> is this server's public address (like https://example.org), which
// it tells the servers it polls so their pages can link to it. Without it, the server uses
// the address people reach its page at (unless that's this computer only).
// INTEGRATE_KEY=<key file> lets this server take updates in for the entity in that file
// (a saved User with its privateKey), like the Cloudflare node does for the root.
// The server's version: the one version number kept for now. The tree's branches stay
// at seq 1 and every resource at version 1 until version control starts.
const VERSION = 1;

const http = require('http');
const fs = require('fs');
const path = require('path');

const host = process.env.HOST || '127.0.0.1';
const port = process.env.PORT || 8080;
const treeFile = process.env.TREE_FILE || path.join(process.cwd(), 'tree-of-life-data.json');
const servers = (process.env.SERVERS ?? 'https://tree-of-life-node.danperry.workers.dev').split(',').filter(Boolean);
const types = { '.html': 'text/html; charset=utf-8', '.css': 'text/css', '.png': 'image/png', '.svg': 'image/svg+xml', '.js': 'text/javascript', '.json': 'application/json' };

// The files the server serves, by URL path. In the single file they're built in
// (the line above this code: const builtIn = {...}); otherwise they're read from the repo.
// Images (.png) are kept as base64 text, so every file fits in that one line.
const repo = {
  '/': 'node/server.html',
  '/node.html': 'node/node.html',
  '/n': 'node/node.html', // the short address in the launch QR code (also /N)
  '/style.css': 'node/style.css',
  '/viewer.js': 'node/viewer.js',
  '/favicon.svg': 'node/favicon.svg',
  '/favicon-32.png': 'node/favicon-32.png',
  '/apple-touch-icon.png': 'node/apple-touch-icon.png',
  '/index.html': 'index.html',
  '/tree.json': 'tree.json',
  '/coreEntity.json': 'coreEntity.json',
  '/static/javascript/network.js': 'static/javascript/network.js'
};
const files = typeof builtIn !== 'undefined' ? builtIn : {};
if (typeof builtIn === 'undefined') {
  for (const [url, file] of Object.entries(repo)) files[url] = fs.readFileSync(path.join(__dirname, '..', file), url.endsWith('.png') ? 'base64' : 'utf8');
}
// This code, without the built-in files, for /tree-of-life-server.js.
const code = fs.readFileSync(__filename, 'utf8').replace(/^const builtIn = .*\n/, '');

// Just enough of a browser for the resources: they fetch tree.json and coreEntity.json,
// which come from the files above.
const home = 'file:///tree-of-life';
globalThis.document = { baseURI: home + '/' };
globalThis.NetworkHome = home + '/static/javascript/network.js';
const realFetch = globalThis.fetch;
globalThis.fetch = async (url, options) => {
  if (!String(url).startsWith(home)) return realFetch(url, options); // other servers
  const text = files[new URL(url).pathname.slice('/tree-of-life'.length)];
  if (text === undefined) return { ok: false, json: async () => { throw new Error(`Not found: ${url}`); } };
  return { ok: true, text: async () => text, json: async () => JSON.parse(text) };
};

async function main() {
  const { default: Network } = await import('data:text/javascript,' + encodeURIComponent(files['/static/javascript/network.js']));
  const { PeerNode, createKeys, httpLink } = await Network.loadResource('PeerNode', 1);
  const Tree = await Network.loadResource('Tree', 1);
  const Protocol = await Network.loadResource('Protocol', 1);
  const CoreEntity = await Network.loadResource('CoreEntity', 1);
  const { User } = await Network.loadResource('Entity', 1);

  // Start with the built-in tree, and bring in whatever is newer in the saved copy.
  const tree = JSON.parse(files['/tree.json']);
  if (!await Tree.verify(tree, CoreEntity)) throw new Error("The tree isn't signed by the CoreEntity");
  if (fs.existsSync(treeFile)) {
    const saved = JSON.parse(fs.readFileSync(treeFile, 'utf8'));
    if (await Tree.verify(saved, CoreEntity)) await Protocol.merge(tree, saved);
  }

  const save = tree => fs.writeFileSync(treeFile, JSON.stringify(tree, null, 2) + '\n');
  const integrator = process.env.INTEGRATE_KEY ? new User(JSON.parse(fs.readFileSync(process.env.INTEGRATE_KEY, 'utf8'))) : null;
  const node = new PeerNode({ tree, keys: await createKeys(), servers: servers.map(address => httpLink(new URL('/api', address).href)), isServer: true, address: process.env.ADDRESS || null, integrator, onChange: save });
  // Keep in touch with our servers (the ones in SERVERS, and the ones the page joins).
  node.tick();
  setInterval(() => node.tick(), 5000);

  http.createServer(async (req, res) => {
    let url = req.url.split('?')[0];
    // Our own address, from the first visit by a public name (see ADDRESS above).
    const visited = req.headers.host;
    if (!node.address && visited && !/^(localhost|127\.|\[::1\])/.test(visited)) node.address = `${(req.headers['x-forwarded-proto'] || 'http').split(',')[0]}://${visited}`;
    // Any page may talk to the API, so browser nodes can use any server.
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

    if (url === '/api' && req.method === 'OPTIONS') return res.end();
    if (url === '/api' && req.method === 'POST') {
      let message;
      try {
        message = JSON.parse(await readBody(req));
      } catch (error) {
        res.statusCode = 400;
        return res.end(JSON.stringify({ type: 'error', message: 'Send a JSON message' }));
      }
      res.setHeader('Content-Type', 'application/json');
      const answer = message?.type === 'join'
        ? await node.join(message.address).catch(error => ({ type: 'error', message: error.message }))
        : await node.handle(message);
      return res.end(JSON.stringify(answer));
    }
    if (req.method === 'GET' && url === '/peers') {
      res.setHeader('Content-Type', 'application/json');
      return res.end(JSON.stringify(node.peerList()));
    }

    if (req.method === 'GET' && url === '/tree-of-life-server.js') {
      // This server with every file built in, including the newest tree it has.
      const builtIn = { ...files, '/tree.json': JSON.stringify(node.tree) };
      res.setHeader('Content-Type', 'text/javascript');
      res.setHeader('Content-Disposition', 'attachment; filename="tree-of-life-server.js"');
      return res.end(`const builtIn = ${JSON.stringify(builtIn)};\n` + code);
    }
    if (url === '/N') url = '/n';
    if (req.method !== 'GET' || files[url] === undefined) {
      res.statusCode = 404;
      return res.end('Not found');
    }
    res.setHeader('Content-Type', types[path.extname(url)] || types['.html']);
    if (url.endsWith('.png')) return res.end(Buffer.from(files[url], 'base64'));
    res.end(url === '/tree.json' ? JSON.stringify(node.tree) : files[url]);
  }).listen(port, host, () => console.log(`Tree of Life server version ${VERSION} (root seq ${tree.seq}) at http://${host}:${port}/` + (servers.length ? `, sharing updates with ${servers.join(', ')}` : '')));
}

// The request body as text, up to 1 MB.
function readBody(req) {
  return new Promise((resolve, reject) => {
    let body = '';
    req.on('data', chunk => {
      body += chunk;
      if (body.length > 1000000) reject(new Error('Too big'));
    });
    req.on('end', () => resolve(body));
    req.on('error', reject);
  });
}

main().catch(error => {
  console.error(error.message);
  process.exit(1);
});
