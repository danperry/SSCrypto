// A Tree of Life node on Cloudflare Workers: the same PeerNode as node/server.js, with
// the same pages and the same POST /api, so browser nodes can use it like any server.
//
// Workers don't keep anything in memory between requests, so the node lives in one
// Durable Object, which every request goes to. It keeps the peers and their waiting
// messages in memory, like the Node server, and saves the tree in its own storage.
// Each deploy starts from scratch: the saved tree only counts until the next deploy.
// With ROOT_KEY, it also signs the deploy's time into the root as its "launch" (see
// Protocol), and every node that polls it, and every node polling those, starts again
// from this tree too.
//
// For now it's the test integrator for the root: with the ROOT_KEY secret (the saved
// defaultPlatformOwner User, keys/defaultPlatformOwner.json), it signs the "integrated"
// stamp on every update it accepts to a branch just below the root, and sends the
// stamped branch back out to every node that polls it.
//
// To build and deploy it, see cloudflare/README.md.
import { DurableObject } from 'cloudflare:workers';
import resources from './build/resources.js';
import { files, serverCode, launch } from './build/files.js';

// Resources load each other with Network.loadResource. Here they come from the bundle;
// build.js checked their signatures before writing them.
const loaded = {};
globalThis.Network = {
  loadResource(id, version = 1) {
    const key = `${id}/${version}`;
    if (!resources[key]) throw new Error(`No resource ${key}`);
    return loaded[key] = loaded[key] || resources[key]();
  }
};

// CoreEntity reads coreEntity.json next to the page; give it the built-in copy.
const home = 'https://tree-of-life.files/';
globalThis.document = { baseURI: home };
const realFetch = globalThis.fetch;
globalThis.fetch = (url, options) => String(url).startsWith(home)
  ? Promise.resolve(new Response(files['/' + String(url).slice(home.length)]))
  : realFetch(url, options);

const types = { html: 'text/html; charset=utf-8', css: 'text/css', png: 'image/png', svg: 'image/svg+xml', js: 'text/javascript', json: 'application/json' };

export class TreeNode extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    // Start from scratch with the built-in tree on each deploy (each build has its own
    // launch time). Between deploys, keep the saved tree, so a restart loses nothing.
    ctx.blockConcurrencyWhile(async () => {
      const { PeerNode, createKeys } = await Network.loadResource('PeerNode', 1);
      const Tree = await Network.loadResource('Tree', 1);
      const CoreEntity = await Network.loadResource('CoreEntity', 1);
      const { User } = await Network.loadResource('Entity', 1);
      const integrator = await rootOwner(env.ROOT_KEY, CoreEntity, User);
      // The built-in tree, launched at time (signed in by the root's owner, if we have its key).
      this.fresh = async (time = launch) => {
        const tree = JSON.parse(files['/tree.json']);
        if (integrator) {
          tree.launch = time;
          await Tree.sign(tree, integrator);
        }
        return tree;
      };
      let tree = await ctx.storage.get('tree');
      if (await ctx.storage.get('launch') !== launch || !tree || !await Tree.verify(tree, CoreEntity)) {
        tree = await this.fresh();
        await ctx.storage.put({ launch, tree });
      }
      this.node = new PeerNode({ tree, keys: await createKeys(), isServer: true, integrator, onChange: tree => ctx.storage.put('tree', tree) });
    });
  }

  async fetch(request) {
    let url = new URL(request.url).pathname;
    // Any page may talk to the API, so browser nodes can use any server.
    // X-Robots-Tag keeps this node out of search engines.
    const headers = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'Content-Type', 'X-Robots-Tag': 'noindex' };
    const send = (body, status = 200, type = types.json) => new Response(body, { status, headers: { ...headers, 'Content-Type': type } });

    if (url === '/api' && request.method === 'OPTIONS') return new Response(null, { headers });
    if (url === '/api' && request.method === 'POST') {
      let message;
      try {
        const text = await request.text();
        if (text.length > 1000000) throw new Error('Too big');
        message = JSON.parse(text);
      } catch (error) {
        return send(JSON.stringify({ type: 'error', message: 'Send a JSON message' }), 400);
      }
      if (String(message?.type).startsWith('reset')) return send(JSON.stringify(await reset(this, message, new URL(request.url).host)));
      return send(JSON.stringify(await this.node.handle(message)));
    }

    if (request.method === 'GET' && url === '/tree-of-life-server.js') {
      // The Node server with every file built in, including the newest tree this node has.
      const builtIn = { ...files, '/tree.json': JSON.stringify(this.node.tree) };
      const response = send(`const builtIn = ${JSON.stringify(builtIn)};\n` + serverCode, 200, types.js);
      response.headers.set('Content-Disposition', 'attachment; filename="tree-of-life-server.js"');
      return response;
    }
    if (url === '/N') url = '/n';
    if (request.method !== 'GET' || files[url] === undefined) return send('Not found', 404, 'text/plain');
    const type = types[url.split('.').pop()] || types.html;
    if (url.endsWith('.png')) return send(Uint8Array.from(atob(files[url]), letter => letter.charCodeAt(0)), 200, type);
    return send(url === '/tree.json' ? JSON.stringify(this.node.tree) : files[url], 200, type);
  }
}

// Resetting the whole tree back to the one this node was deployed with (the repo's
// tree.json). Only the root's owner may, by signing a one-time challenge with the passkey
// in coreEntity.json. reset.html shows the challenge as a QR code for a phone to sign.
//   { type: "reset-challenge" }            -> { type: "challenge", nonce, text, passkey }
//   { type: "reset", nonce, signature }    -> { type: "ok" } once the tree is reset
//   { type: "reset-status", nonce }        -> { type: "status", done }
// The text signed is resetText(host, nonce). A challenge lasts 5 minutes and works once.
const challenges = new Map(); // nonce -> { time, done }
const resetText = (host, nonce) => `Reset the Tree of Life at ${host}: ${nonce}`;

async function reset(treeNode, message, host) {
  const CoreEntity = await Network.loadResource('CoreEntity', 1);
  const Crypto = await Network.loadResource('Crypto', 1);
  for (const [nonce, { time }] of challenges) if (Date.now() - time > 5 * 60 * 1000) challenges.delete(nonce);
  const passkey = CoreEntity.passkey;
  if (!passkey) return { type: 'error', message: 'The root owner has no passkey yet (coreEntity.json)' };

  if (message.type === 'reset-challenge') {
    if (challenges.size >= 20) return { type: 'error', message: 'Too many challenges waiting; try again in a few minutes' };
    const nonce = Crypto.toBase64(crypto.getRandomValues(new Uint8Array(16))).replace(/[^A-Za-z0-9]/g, '');
    challenges.set(nonce, { time: Date.now(), done: false });
    return { type: 'challenge', nonce, text: resetText(host, nonce), passkey };
  }
  const challenge = challenges.get(message.nonce);
  if (message.type === 'reset-status') return { type: 'status', done: challenge?.done === true, waiting: !!challenge };
  if (message.type !== 'reset') return { type: 'error', message: `Unknown message type "${message.type}"` };
  if (!challenge || challenge.done) return { type: 'error', message: 'That challenge has expired or was already used. Start again.' };
  if (!await Crypto.schemes.WebAuthn.verify(passkey.publicKey, resetText(host, message.nonce), String(message.signature))) {
    return { type: 'error', message: "That isn't the root owner's passkey" };
  }
  challenge.done = true;
  treeNode.node.tree = await treeNode.fresh(new Date().toISOString()); // a new launch, so it spreads
  await treeNode.ctx.storage.put('tree', treeNode.node.tree);
  return { type: 'ok' };
}

// The root's owner, from the ROOT_KEY secret, if it's there and is really the CoreEntity's key.
async function rootOwner(secret, CoreEntity, User) {
  if (!secret) return null;
  const saved = JSON.parse(secret);
  const owner = new User({ id: CoreEntity.id, type: 'User', name: CoreEntity.name, scheme: 'Ed25519', publicKey: CoreEntity.publicKey, privateKey: saved.privateKey || saved });
  return await owner.verify('check', await owner.sign('check')) ? owner : null;
}

// Every request goes to the one node.
export default {
  fetch: (request, env) => env.NODE.get(env.NODE.idFromName('node')).fetch(request)
};
