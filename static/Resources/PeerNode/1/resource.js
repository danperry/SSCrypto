// PeerNode: one node of the Tree of Life network. The same code runs in the browser
// and in the server (node/server.js); the server just puts it behind HTTP.
//
// A node answers messages with node.handle(message, from):
//   get, put   read or update the tree (see Protocol)
//   hello      a signed "I'm here" ({ server: true, address } from a server, with the
//              web address it says it can be reached at); the answer lists the other
//              peers this node knows that can take WebRTC links, and the launch of its
//              tree (see Protocol). A node that hears of a newer launch from one of its
//              servers gets that server's whole tree and starts again from it, so a
//              relaunch spreads to every node that polls a server, then to their pollers.
//   peers      the peers this node knows, and in "list" each one's type ("browser" or
//              "server") and a server's address. Browser nodes and servers are equal
//              peers; only WebRTC links are browser to browser (servers have no WebRTC).
//   ping       "are you there?": answered with { type: "pong", id }. Every 60 seconds a
//              node pings its servers and linked peers, and drops any that don't answer
//              within 60 seconds (a server it keeps pinging, and uses again once it answers).
//   signal     a signed WebRTC message for another peer: used if it's for us, passed on
//              over an open link to that peer, or kept until that peer asks for its inbox
//   inbox      a signed request for the messages waiting for you (signals and updates)
//
// node.join(address) connects to another server by its web address: it asks for just the
// top level of its tree, and only if that differs from ours gets the whole tree and takes
// in the newer branches. It adds the server to this node's servers, then asks it for its
// peers and adds the servers among them too.
//
// Updates spread: when a node accepts a put, it sends it on to every peer it knows (its
// links, its servers, and the peers that poll it), except the one it came from. A node
// that already has it refuses it as "not newer" and doesn't send it on, so it stops.
// A node given an integrator (an entity with its private key) also takes in each
// accepted branch directly below a branch that entity owns: it signs the branch's
// "integrated" stamp (see Tree) and sends the stamped branch to everyone, the sender too.
// shouldIntegrate(path, branch) decides which ones; owners will set their own conditions.
//
// Each node makes its own key pair, and its id is its public key. A signed message
// has { from, time, signature }: the signature covers the rest of the message, and
// it's only accepted for a minute, so old messages can't be played back later.
//
// In the browser, nodes link up with WebRTC data channels (no TURN: peers connect
// directly). The signals that set up a link go through a server, or through peers
// that are already linked, so peers can introduce each other.
const Crypto = await Network.loadResource("Crypto", 1);
const Protocol = await Network.loadResource("Protocol", 1);
const Tree = await Network.loadResource("Tree", 1);
const CoreEntity = await Network.loadResource("CoreEntity", 1);

const maxAge = 60 * 1000;        // signed messages are good for a minute
const peerLife = 60 * 1000;      // a peer that hasn't said hello for 60 seconds is dropped
const pingEvery = 60 * 1000;     // how often to ping, and how long to wait for an answer
const maxWaiting = 50;           // messages kept for one peer
const maxServers = 50;           // servers one node keeps in touch with
const iceServers = [{ urls: "stun:stun.l.google.com:19302" }];

export function createKeys() {
	return Crypto.schemes.Ed25519.generate();
}

// Adds from, time and signature to a message.
export async function sign(message, keys) {
	const signed = { ...message, from: keys.publicKey, time: Date.now() };
	signed.signature = await Crypto.schemes.Ed25519.sign(keys.privateKey, Crypto.canonical(signed));
	return signed;
}

// True if the message was signed by its "from" in the last minute.
export async function verify(message) {
	const { signature, ...rest } = message || {};
	if (typeof rest.from !== "string" || typeof signature !== "string") return false;
	if (!(Math.abs(Date.now() - rest.time) < maxAge)) return false;
	try {
		return await Crypto.schemes.Ed25519.verify(rest.from, Crypto.canonical(rest), signature);
	} catch (error) {
		return false;
	}
}

// A link to a server: ask(message) posts it to the server's /api and gives the answer.
export function httpLink(url) {
	return {
		url,
		async ask(message) {
			const response = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(message) });
			return response.json();
		}
	};
}

export class PeerNode {
	// tree: the copy of the Tree of Life this node serves (or null).
	// keys: from createKeys(). servers: links to servers (from httpLink).
	// isServer: true for a server (it says so in its hellos, so browsers don't try WebRTC).
	// address: a server's own web address, like "https://example.org", sent in its hellos.
	// integrator, shouldIntegrate(path, branch): see the top of this file.
	// onChange(tree) runs after a put changed the tree; onUpdate() after the peers or links changed.
	constructor({ tree = null, keys, servers = [], isServer = false, address = null, integrator = null, shouldIntegrate = () => true, onChange, onUpdate }) {
		Object.assign(this, { tree, keys, servers, isServer, address, integrator, shouldIntegrate, onChange, onUpdate });
		this.id = keys.publicKey;
		this.peers = {};        // id -> { time it last said hello, server, address }
		this.waiting = {};      // id -> messages waiting for that peer
		this.links = {};        // id -> open data channel link (has ask(message))
		this.connections = {};  // id -> RTCPeerConnection
		this.seen = new Set();  // signatures of signals already handled
		this.heard = [];        // the peers the last tick() heard about
		this.lastPing = 0;
	}

	// from: the link the message came from, if any (so an update isn't sent back to it).
	async handle(message, from) {
		try {
			const type = message?.type;
			if (type === "get" || type === "put") {
				if (!this.tree) throw new Error("This node doesn't hold a tree");
				const reply = await Protocol.handle(this.tree, message);
				if (type === "put" && reply.type === "ok") await this.accepted(message.path, from);
				return reply;
			}
			if (type === "ping") return { type: "pong", id: this.id };
			if (type === "peers") return { type: "peers", peers: this.knownPeers(), list: this.peerList() };
			if (!["hello", "signal", "inbox"].includes(type)) throw new Error(`Unknown message type "${type}"`);
			if (!await verify(message)) throw new Error("Bad signature");

			if (type === "hello") {
				// Only plain web addresses, so a page can safely link to them.
				const address = /^https?:\/\/[^\s"<>]+$/.test(message.address) ? message.address : undefined;
				this.peers[message.from] = { time: Date.now(), server: message.server === true, address };
				return { type: "peers", peers: this.knownPeers().filter(id => id !== message.from), ...(this.tree?.launch && { launch: this.tree.launch }) };
			}
			if (type === "inbox") {
				const signals = this.waiting[message.from] || [];
				delete this.waiting[message.from];
				return { type: "signals", signals };
			}
			return await this.deliver(message);
		} catch (error) {
			return { type: "error", message: error.message };
		}
	}

	// Peers that said hello lately (servers left out: they can't take WebRTC links), and
	// peers we have a link to.
	knownPeers() {
		for (const [id, { time }] of Object.entries(this.peers)) {
			if (Date.now() - time > peerLife) {
				delete this.peers[id];
				delete this.waiting[id];
			}
		}
		const browsers = Object.keys(this.peers).filter(id => !this.peers[id].server);
		return [...new Set([...browsers, ...Object.keys(this.links)])].filter(id => id !== this.id);
	}

	// Every peer we're in touch with: the ones that said hello lately, the ones we're
	// linked to, and the servers we poll. { id, type: "browser" or "server", address },
	// plus lost: true for a server that didn't answer our last ping.
	peerList() {
		this.knownPeers(); // forgets the old ones
		const list = Object.entries(this.peers).map(([id, peer]) => ({ id, type: peer.server ? "server" : "browser", address: peer.address }));
		for (const id of Object.keys(this.links)) if (!this.peers[id]) list.push({ id, type: "browser" });
		for (const server of this.servers) {
			const address = server.url?.replace(/\/api$/, "");
			const known = list.find(peer => (server.id && peer.id === server.id) || (address && peer.address === address));
			if (known) Object.assign(known, { type: "server", address: known.address || address, lost: server.lost });
			else if (address || server.id) list.push({ id: server.id, type: "server", address, lost: server.lost });
		}
		return list;
	}

	// Pings our servers and linked peers. A linked peer that doesn't answer within 60
	// seconds is dropped; a server is marked lost (left out of tick) until it answers again.
	ping() {
		this.lastPing = Date.now();
		const ask = link => Promise.race([
			Promise.resolve().then(() => link.ask({ type: "ping" })).catch(() => null),
			new Promise(resolve => setTimeout(resolve, pingEvery))
		]);
		for (const [id, link] of Object.entries(this.links)) {
			ask(link).then(answer => answer?.type === "pong" || this.drop(id));
		}
		for (const server of this.servers) {
			ask(server).then(answer => {
				server.lost = answer?.type !== "pong";
				if (!server.lost) server.id = answer.id;
				this.onUpdate?.();
			});
		}
	}

	// Connects to the server at address (like "https://example.org"): checks a node answers
	// there and asks for the top level of its tree only. If that's the same as ours, we're
	// in step; if not, it gets the whole tree and takes in each owned branch that's newer
	// (each checked like a put, so older or badly signed ones are left out). Then it adds
	// the server to ours, asks it for its peers and adds the servers it knows. Gives
	// { type: "joined", address, id, top (that top level), signed (true if the root owner's
	// signature checks out), updated (true if we took in newer branches), servers (the
	// addresses of the other servers added) }.
	async join(address) {
		address = String(address || "").trim().replace(/\/+$/, "");
		if (!/^https?:\/\/[^\s"<>]+$/.test(address)) throw new Error("Give a web address, like https://example.org");
		const link = this.linkTo(address);
		const pong = await link.ask({ type: "ping" }).catch(() => null);
		if (pong?.type !== "pong") throw new Error(`No Tree of Life node answers at ${address}`);
		if (pong.id === this.id) throw new Error("That's this node");
		link.id = pong.id;
		const topLevel = { type: "get", query: { select: "$.*", omit: ["$.*.*"] } };
		const top = await link.ask(topLevel);
		if (top.type !== "result") throw new Error(top.message);
		// If its top level differs from ours (a change anywhere shows there, as a different
		// seq or hash), get its whole tree and take in every branch that's newer than ours.
		let updated = false;
		if (this.tree && JSON.stringify(top.tree) !== JSON.stringify((await Protocol.handle(this.tree, topLevel)).tree)) {
			const whole = await link.ask({ type: "get", query: {} });
			const before = JSON.stringify(this.tree);
			if (whole.type === "result") await Protocol.merge(this.tree, whole.tree);
			updated = JSON.stringify(this.tree) !== before;
			if (updated) await this.onChange?.(this.tree);
		}
		this.addServer(link);
		const { list = [] } = await link.ask({ type: "peers" });
		const servers = [];
		for (const peer of list) {
			if (peer.type !== "server" || !peer.address || peer.id === this.id || peer.address === this.address) continue;
			if (this.addServer(this.linkTo(peer.address, peer.id))) servers.push(peer.address);
		}
		this.onUpdate?.();
		return { type: "joined", address, id: pong.id, top: top.tree, signed: await Tree.verify(top.tree, CoreEntity), updated, servers };
	}

	// A link to the server at a web address (the tests swap this for stand-ins).
	linkTo(address, id) {
		return Object.assign(httpLink(address + "/api"), id ? { id } : {});
	}

	// Adds a server link, unless we already have that server (or too many). True if added.
	addServer(link) {
		const known = this.servers.some(server => server.url === link.url || (link.id && server.id === link.id));
		if (known || this.servers.length >= maxServers) return false;
		this.servers.push(link);
		return true;
	}

	// After a put changed our tree: save, take it in if we're its integrator, and send it on.
	async accepted(path, from) {
		await this.onChange?.(this.tree);
		const branch = () => ({ type: "put", path, branch: Tree.get(this.tree, path), launch: Protocol.launchOf(this.tree) });
		this.broadcast(branch(), from);
		const parent = path.length ? Tree.parentOwner(this.tree, path) : null;
		const mine = this.integrator && parent && parent.id === this.integrator.id && parent.publicKey === this.integrator.publicKey;
		if (mine && await this.shouldIntegrate(path, Tree.get(this.tree, path))) {
			await Tree.integrate(this.tree, path, this.integrator);
			await this.onChange?.(this.tree);
			this.broadcast(branch()); // to everyone, the sender too
		}
	}

	// Sends an update to every peer we know except `except`: over links, to our servers,
	// and into the inbox of each peer that polls us (and has no link).
	broadcast(message, except) {
		const send = link => link !== except && link.ask(message).catch?.(() => {});
		Object.values(this.links).forEach(send);
		this.servers.forEach(send);
		this.knownPeers();
		for (const id of Object.keys(this.peers)) {
			if (this.links[id] || except?.id === id) continue;
			const list = this.waiting[id] = this.waiting[id] || [];
			if (list.length < maxWaiting) list.push(message);
		}
	}

	// A signal: use it if it's for us, pass it on if we're linked to its peer, or keep it for them.
	async deliver(signal) {
		if (this.seen.has(signal.signature)) return { type: "ok" };
		if (signal.to !== this.id && !this.links[signal.to] && !this.peers[signal.to]) throw new Error("Unknown peer");
		if (this.seen.size > 10000) this.seen.clear(); // old ones are too old to come back anyway
		this.seen.add(signal.signature);
		if (signal.to === this.id) {
			await this.receive(signal);
		} else if (this.links[signal.to]) {
			this.links[signal.to].ask(signal);
		} else {
			const list = this.waiting[signal.to] = this.waiting[signal.to] || [];
			if (list.length < maxWaiting) list.push(signal);
		}
		return { type: "ok" };
	}

	// Says hello to the servers, picks up waiting messages, asks linked peers who they
	// know, and (in a browser) links to every peer it hears about. Call it every few seconds.
	async tick() {
		if (Date.now() - this.lastPing >= pingEvery) this.ping();
		const heard = [];
		for (const server of this.servers) {
			if (server.lost) continue;
			try {
				const hello = { type: "hello", server: this.isServer, ...(this.address && { address: this.address }) };
				const answer = await server.ask(await sign(hello, this.keys));
				heard.push(...(answer.peers || []));
				if (this.tree && Protocol.launchOf(answer) > Protocol.launchOf(this.tree)) await this.relaunch(server);
				const inbox = await server.ask(await sign({ type: "inbox" }, this.keys));
				for (const message of inbox.signals || []) await this.handle(message, server);
			} catch (error) {}
		}
		for (const link of Object.values(this.links)) {
			heard.push(...((await link.ask({ type: "peers" })).peers || []));
		}
		this.heard = [...new Set(heard)].filter(id => id !== this.id);
		// Only the peer with the smaller id starts a link, so two peers don't both start one.
		for (const id of this.heard) {
			if (id < this.id && !this.connections[id] && typeof RTCPeerConnection !== "undefined") this.connect(id);
		}
		this.onUpdate?.();
	}

	// A server has a newer launch of the tree: take its whole tree, if the root's owner signed it.
	async relaunch(server) {
		const whole = await server.ask({ type: "get", query: {} });
		if (whole.type !== "result") return;
		await Protocol.put(this.tree, [], whole.tree);
		await this.onChange?.(this.tree);
	}

	// --- Browser only from here on: WebRTC links between peers. ---

	// Opens a WebRTC data channel to another peer.
	async connect(to) {
		const connection = this.newConnection(to);
		this.attach(to, connection.createDataChannel("tree"));
		await this.signal(to, { description: await describe(connection) });
	}

	newConnection(to) {
		const connection = this.connections[to] = new RTCPeerConnection({ iceServers });
		connection.ondatachannel = event => this.attach(to, event.channel);
		connection.onconnectionstatechange = () => {
			if (["failed", "closed"].includes(connection.connectionState)) this.drop(to);
		};
		// Give up on links that don't open within 20 seconds; the next tick tries again.
		setTimeout(() => { if (!this.links[to]) this.drop(to); }, 20000);
		return connection;
	}

	attach(to, channel) {
		channel.onopen = async () => {
			this.links[to] = channelLink(channel, this, to);
			this.onUpdate?.();
			await this.links[to].ask(await sign({ type: "hello" }, this.keys));
		};
		channel.onclose = () => this.drop(to);
	}

	drop(to) {
		delete this.links[to];
		if (!this.connections[to]) return this.onUpdate?.();
		this.connections[to].close();
		delete this.connections[to];
		this.onUpdate?.();
	}

	// A signal for us: an offer from a peer starting a link (we answer it), or the answer to ours.
	async receive({ from, data }) {
		const description = data?.description;
		if (!description) return;
		if (description.type === "offer") {
			if (this.connections[from]) return;
			const connection = this.newConnection(from);
			await connection.setRemoteDescription(description);
			await this.signal(from, { description: await describe(connection) });
		} else if (this.connections[from]) {
			await this.connections[from].setRemoteDescription(description);
		}
	}

	// Sends a signed signal straight to the peer if we're linked, or else through
	// every server and every linked peer (any of them may know the way).
	async signal(to, data) {
		const message = await sign({ type: "signal", to, data }, this.keys);
		const routes = this.links[to] ? [this.links[to]] : [...this.servers, ...Object.values(this.links)];
		for (const route of routes) route.ask(message).catch(() => {});
	}
}

// Our side of a connection, with all its network addresses (so one signal each way is enough).
async function describe(connection) {
	await connection.setLocalDescription();
	if (connection.iceGatheringState !== "complete") {
		await new Promise(resolve => {
			connection.onicegatheringstatechange = () => connection.iceGatheringState === "complete" && resolve();
			setTimeout(resolve, 5000);
		});
	}
	return connection.localDescription.toJSON();
}

// Messages over a data channel: { ask: n, message } is answered with { answer: n, message }.
// The link has the peer's id, so updates from it aren't sent back to it.
function channelLink(channel, node, id) {
	let count = 0;
	const pending = {};
	const link = {
		id,
		ask(message) {
			return new Promise(resolve => {
				const number = ++count;
				pending[number] = resolve;
				setTimeout(() => pending[number] && resolve({ type: "error", message: "No answer" }), pingEvery);
				channel.send(JSON.stringify({ ask: number, message }));
			});
		}
	};
	channel.onmessage = async event => {
		const { ask, answer, message } = JSON.parse(event.data);
		if (answer !== undefined) {
			pending[answer]?.(message);
			delete pending[answer];
		} else {
			channel.send(JSON.stringify({ answer: ask, message: await node.handle(message, link) }));
		}
	};
	return link;
}
