// A Tree of Life server: a PeerNode (the same code that runs in the browser) behind a
// small HTTP server. Run it on your own computer, or deploy it anywhere that runs Node 22.
//
//   node node/server.js                         http://127.0.0.1:8080, only this computer
//   HOST=0.0.0.0 PORT=80 node node/server.js    open to the network
//
//   GET  /        the server's page (node/server.html): how to run a server, and a Tree of Life viewer
//   POST /api     a message for the node, as JSON; the answer is JSON. See PeerNode:
//                 get, put, hello, peers, signal, inbox.
//   GET  /tree.json, /coreEntity.json, /static/javascript/network.js, /index.html
//                 the files a browser needs to load the resources (and the app)
//
// Only those files are served, never the rest of the repo (keys/ holds the root's private key).
// A put that the node accepts is saved to tree.json.
const http = require('http');
const fs = require('fs');
const path = require('path');
const browser = require('./browser');
browser({ saveToDisk: true });

const root = path.join(__dirname, '..');
const host = process.env.HOST || '127.0.0.1';
const port = process.env.PORT || 8080;
const files = {
  '/': 'node/server.html',
  '/index.html': 'index.html',
  '/tree.json': 'tree.json',
  '/coreEntity.json': 'coreEntity.json',
  '/static/javascript/network.js': 'static/javascript/network.js'
};
const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.json': 'application/json' };

async function main() {
  const Network = await browser.loadNetwork();
  const { PeerNode, createKeys } = await Network.loadResource('PeerNode', 1);
  const TreeStore = await Network.loadResource('TreeStore', 1);
  const Tree = await Network.loadResource('Tree', 1);
  const CoreEntity = await Network.loadResource('CoreEntity', 1);

  const { tree } = await TreeStore.load();
  if (!tree || !await Tree.verify(tree, CoreEntity)) throw new Error("tree.json is missing or isn't signed by the CoreEntity");
  const node = new PeerNode({ tree, keys: await createKeys(), onChange: tree => TreeStore.save(tree) });

  http.createServer(async (req, res) => {
    const url = req.url.split('?')[0];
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
      return res.end(JSON.stringify(await node.handle(message)));
    }

    if (req.method !== 'GET' || !files[url]) {
      res.statusCode = 404;
      return res.end('Not found');
    }
    fs.readFile(path.join(root, files[url]), (err, data) => {
      if (err) {
        res.statusCode = 404;
        return res.end('Not found');
      }
      res.setHeader('Content-Type', types[path.extname(files[url])]);
      res.end(data);
    });
  }).listen(port, host, () => console.log(`Tree of Life server (root seq ${tree.seq}) at http://${host}:${port}/`));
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
