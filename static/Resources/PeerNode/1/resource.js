// PeerNode: one node of the Tree of Life network. The same code runs in the browser
// and in the server (node/server.js); the server just puts it behind HTTP.
//
// A node answers messages with node.handle(message):
//   get, put   read or update the tree (see Protocol)
//   hello      a signed "I'm here"; the answer lists the other peers this node knows
//   peers      the peers this node knows
//   signal     a signed WebRTC message for another peer: used if it's for us, passed on
//              over an open link to that peer, or kept until that peer asks for its inbox
//   inbox      a signed request for the signals waiting for you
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

const maxAge = 60 * 1000;        // signed messages are good for a minute
const peerLife = 2 * 60 * 1000;  // a peer that hasn't said hello for 2 minutes is forgotten
const maxWaiting = 50;           // signals kept for one peer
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
		async ask(message) {
			const response = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(message) });
			return response.json();
		}
	};
}

export class PeerNode {
	// tree: the copy of the Tree of Life this node serves (or null).
	// keys: from createKeys(). servers: links to servers (from httpLink).
	// onChange(tree) runs after a put changed the tree; onUpdate() after the peers or links changed.
	constructor({ tree = null, keys, servers = [], onChange, onUpdate }) {
		Object.assign(this, { tree, keys, servers, onChange, onUpdate });
		this.id = keys.publicKey;
		this.peers = {};        // id -> when it last said hello
		this.waiting = {};      // id -> signals waiting for that peer
		this.links = {};        // id -> open data channel link (has ask(message))
		this.connections = {};  // id -> RTCPeerConnection
		this.seen = new Set();  // signatures of signals already handled
		this.heard = [];        // the peers the last tick() heard about
	}

	async handle(message) {
		try {
			const type = message?.type;
			if (type === "get" || type === "put") {
				if (!this.tree) throw new Error("This node doesn't hold a tree");
				const reply = await Protocol.handle(this.tree, message);
				if (type === "put" && reply.type === "ok") await this.onChange?.(this.tree);
				return reply;
			}
			if (type === "peers") return { type: "peers", peers: this.knownPeers() };
			if (!["hello", "signal", "inbox"].includes(type)) throw new Error(`Unknown message type "${type}"`);
			if (!await verify(message)) throw new Error("Bad signature");

			if (type === "hello") {
				this.peers[message.from] = Date.now();
				return { type: "peers", peers: this.knownPeers().filter(id => id !== message.from) };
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

	// Peers that said hello lately, and peers we have a link to.
	knownPeers() {
		for (const [id, time] of Object.entries(this.peers)) {
			if (Date.now() - time > peerLife) {
				delete this.peers[id];
				delete this.waiting[id];
			}
		}
		return [...new Set([...Object.keys(this.peers), ...Object.keys(this.links)])].filter(id => id !== this.id);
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

	// --- Browser only from here on: WebRTC links between peers. ---

	// Says hello to the servers, picks up waiting signals, asks linked peers who they
	// know, and links to every peer it hears about. Call it every few seconds.
	async tick() {
		const heard = [];
		for (const server of this.servers) {
			try {
				heard.push(...((await server.ask(await sign({ type: "hello" }, this.keys))).peers || []));
				const inbox = await server.ask(await sign({ type: "inbox" }, this.keys));
				for (const signal of inbox.signals || []) await this.handle(signal);
			} catch (error) {}
		}
		for (const link of Object.values(this.links)) {
			heard.push(...((await link.ask({ type: "peers" })).peers || []));
		}
		this.heard = [...new Set(heard)].filter(id => id !== this.id);
		// Only the peer with the smaller id starts a link, so two peers don't both start one.
		for (const id of this.heard) {
			if (id < this.id && !this.connections[id]) this.connect(id);
		}
		this.onUpdate?.();
	}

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
			this.links[to] = channelLink(channel, this);
			this.onUpdate?.();
			await this.links[to].ask(await sign({ type: "hello" }, this.keys));
		};
		channel.onclose = () => this.drop(to);
	}

	drop(to) {
		if (!this.connections[to]) return;
		this.connections[to].close();
		delete this.connections[to];
		delete this.links[to];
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
function channelLink(channel, node) {
	let count = 0;
	const pending = {};
	channel.onmessage = async event => {
		const { ask, answer, message } = JSON.parse(event.data);
		if (answer !== undefined) {
			pending[answer]?.(message);
			delete pending[answer];
		} else {
			channel.send(JSON.stringify({ answer: ask, message: await node.handle(message) }));
		}
	};
	return {
		ask(message) {
			return new Promise(resolve => {
				const id = ++count;
				pending[id] = resolve;
				setTimeout(() => pending[id] && resolve({ type: "error", message: "No answer" }), 10000);
				channel.send(JSON.stringify({ ask: id, message }));
			});
		}
	};
}
