// Updates spreading between nodes, and the integrator taking them in.
// The nodes talk through stand-in links that call each other's handle().
import assert from "node:assert/strict";

const Tree = await Network.loadResource("Tree", 1);
const { User } = await Network.loadResource("Entity", 1);
const dan = await User.create("dan", "Dan");
const alice = await User.create("alice", "Alice");

async function makeTree() {
	const tree = { owner: "dan", seq: 0, entities: { dan: dan.record() } };
	await Tree.delegate(tree, ["games"], alice, dan);
	await Tree.update(tree, ["games", "scores"], { alice: 1 }, alice);
	return tree;
}
const settle = () => new Promise(resolve => setTimeout(resolve, 100));

// Links a and b both ways, counting the puts each one sends the other.
function link(a, b, counts) {
	a.links[b.id] = { id: b.id, ask: async message => { if (message.type === "put") counts[`${a.name}>${b.name}`] = (counts[`${a.name}>${b.name}`] || 0) + 1; return b.handle(structuredClone(message), b.links[a.id]); } };
	b.links[a.id] = { id: a.id, ask: async message => { if (message.type === "put") counts[`${b.name}>${a.name}`] = (counts[`${b.name}>${a.name}`] || 0) + 1; return a.handle(structuredClone(message), a.links[b.id]); } };
}
// A link to a server that a node polls (like httpLink).
function serverLink(server, counts, name) {
	return { ask: async message => { if (message.type === "put") counts[name] = (counts[name] || 0) + 1; return server.handle(structuredClone(message)); } };
}

export default {
	"an update spreads to every node, gets integrated, and comes back stamped": async ({ PeerNode, createKeys }) => {
		const start = await makeTree();
		const counts = {};
		const node = async (name, options = {}) => Object.assign(new PeerNode({ tree: structuredClone(start), keys: await createKeys(), ...options }), { name });
		const integrator = await node("integrator", { isServer: true, integrator: dan });
		const server = await node("server", { isServer: true, servers: [serverLink(integrator, counts, "server>integrator")] });
		const browserA = await node("A", { servers: [serverLink(server, counts, "A>server")] });
		const browserB = await node("B");
		link(browserA, browserB, counts);
		await server.tick();    // the server says hello to the integrator
		await browserA.tick();  // A says hello to the server

		// Alice changes her games and hands the branch to browser A.
		const changed = structuredClone(start);
		await Tree.update(changed, ["games", "scores"], { alice: 2 }, alice);
		assert.deepEqual(await browserA.handle({ type: "put", path: ["games"], branch: changed.games }), { type: "ok" });
		await settle();
		// The integrator has it, stamped; the others get the stamp when they next poll.
		assert.equal(integrator.tree.games.integrated.seq, changed.games.seq);
		await server.tick();
		await settle();
		await browserA.tick();
		await settle();
		for (const each of [integrator, server, browserA, browserB]) {
			assert.equal(each.tree.games.scores.alice, 2, each.name);
			assert.equal(each.tree.games.integrated?.seq, changed.games.seq, `${each.name} has the stamp`);
			assert.equal(await Tree.verify(each.tree, dan.record()), true, each.name);
		}
		// Nobody sent an update back the way it came, so each link carried each version at most once.
		assert.equal(counts["server>integrator"], 1);
		assert.equal(counts["A>server"], 1);
		assert.ok(!counts["B>A"] || counts["B>A"] <= 1);
	},

	"shouldIntegrate can say no, and only the parent's owner integrates": async ({ PeerNode, createKeys }) => {
		const start = await makeTree();
		const changed = structuredClone(start);
		await Tree.update(changed, ["games", "scores"], { alice: 2 }, alice);
		const put = { type: "put", path: ["games"], branch: changed.games };

		const picky = new PeerNode({ tree: structuredClone(start), keys: await createKeys(), integrator: dan, shouldIntegrate: () => false });
		await picky.handle(structuredClone(put));
		assert.equal(picky.tree.games.integrated, undefined);

		const notTheOwner = new PeerNode({ tree: structuredClone(start), keys: await createKeys(), integrator: alice });
		await notTheOwner.handle(structuredClone(put));
		assert.equal(notTheOwner.tree.games.integrated, undefined);
	},

	"polling peers get updates in their inbox; servers aren't offered for WebRTC": async ({ PeerNode, createKeys, sign }) => {
		const start = await makeTree();
		const server = new PeerNode({ tree: structuredClone(start), keys: await createKeys(), isServer: true });
		const browser = await createKeys();
		const otherServer = await createKeys();
		await server.handle(await sign({ type: "hello" }, browser));
		await server.handle(await sign({ type: "hello", server: true }, otherServer));
		assert.deepEqual((await server.handle({ type: "peers" })).peers, [browser.publicKey]);

		const changed = structuredClone(start);
		await Tree.update(changed, ["games", "scores"], { alice: 2 }, alice);
		await server.handle({ type: "put", path: ["games"], branch: changed.games });
		for (const keys of [browser, otherServer]) {
			const { signals } = await server.handle(await sign({ type: "inbox" }, keys));
			assert.equal(signals.length, 1);
			assert.equal(signals[0].branch.scores.alice, 2);
		}
	},

	"the peers list says each peer's type and a server's address": async ({ PeerNode, createKeys, sign, httpLink }) => {
		const server = new PeerNode({ tree: null, keys: await createKeys(), isServer: true, servers: [httpLink("https://up.example/api")] });
		const browser = await createKeys();
		const other = await createKeys();
		const sneaky = await createKeys();
		await server.handle(await sign({ type: "hello" }, browser));
		await server.handle(await sign({ type: "hello", server: true, address: "https://other.example" }, other));
		await server.handle(await sign({ type: "hello", server: true, address: "javascript:alert(1)" }, sneaky));
		const { list } = await server.handle({ type: "peers" });
		assert.deepEqual(list, [
			{ id: browser.publicKey, type: "browser", address: undefined },
			{ id: other.publicKey, type: "server", address: "https://other.example" },
			{ id: sneaky.publicKey, type: "server", address: undefined },
			{ id: undefined, type: "server", address: "https://up.example", lost: undefined }
		]);
	},

	"ping: a linked peer that doesn't answer is dropped; a server is marked lost until it answers": async ({ PeerNode, createKeys }) => {
		const server = new PeerNode({ tree: null, keys: await createKeys(), isServer: true });
		assert.deepEqual(await server.handle({ type: "ping" }), { type: "pong", id: server.id });
		let up = true;
		const serverLink = { url: "https://up.example/api", ask: async message => up ? server.handle(message) : Promise.reject(new Error("down")) };
		const node = new PeerNode({ tree: null, keys: await createKeys(), servers: [serverLink] });
		node.links.gone = { id: "gone", ask: async () => ({ type: "error", message: "No answer" }) };
		node.ping();
		await new Promise(resolve => setTimeout(resolve, 50));
		assert.equal(node.links.gone, undefined);
		assert.deepEqual(node.peerList(), [{ id: server.id, type: "server", address: "https://up.example", lost: false }]);
		up = false;
		node.ping();
		await new Promise(resolve => setTimeout(resolve, 50));
		assert.equal(node.peerList()[0].lost, true);
		up = true;
		node.ping();
		await new Promise(resolve => setTimeout(resolve, 50));
		assert.equal(node.peerList()[0].lost, false);
	},

	"a newer launch spreads to every node that polls, and older updates stay out": async ({ PeerNode, createKeys }) => {
		const old = await makeTree();
		old.launch = "2026-01-01";
		await Tree.sign(old, dan);
		const counts = {};
		const node = async (name, options = {}) => Object.assign(new PeerNode({ tree: structuredClone(old), keys: await createKeys(), ...options }), { name });
		const anchor = await node("anchor", { isServer: true });
		const server = await node("server", { isServer: true, servers: [serverLink(anchor, counts, "server>anchor")] });
		const browser = await node("browser", { servers: [serverLink(server, counts, "browser>server")] });

		// The anchor is relaunched with a fresh tree.
		const fresh = await makeTree();
		fresh.launch = "2026-02-01";
		await Tree.sign(fresh, dan);
		anchor.tree = structuredClone(fresh);
		await server.tick();
		await browser.tick();
		for (const each of [server, browser]) {
			assert.equal(each.tree.launch, "2026-02-01", each.name);
			assert.equal(await Tree.verify(each.tree, dan.record()), true, each.name);
		}
		// An update made on the old launch is refused.
		await Tree.update(old, ["games", "scores"], { alice: 99 }, alice);
		const reply = await browser.handle({ type: "put", path: ["games"], branch: old.games, launch: old.launch });
		assert.match(reply.message, /another launch/);
	}
};
