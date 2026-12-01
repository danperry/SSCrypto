// Each test gets the PeerNode version being tested: this one or a newer one.
import assert from "node:assert/strict";

const Tree = await Network.loadResource("Tree", 1);
const { User } = await Network.loadResource("Entity", 1);
const dan = await User.create("dan", "Dan");

async function makeTree() {
	const tree = { owner: "dan", seq: 0, entities: { dan: dan.record() } };
	await Tree.update(tree, ["notes"], { hello: "world" }, dan);
	return tree;
}

export default {
	"sign and verify a message": async ({ createKeys, sign, verify }) => {
		const keys = await createKeys();
		const message = await sign({ type: "hello" }, keys);
		assert.equal(message.from, keys.publicKey);
		assert.equal(await verify(message), true);
		assert.equal(await verify({ ...message, type: "inbox" }), false);
		assert.equal(await verify({ ...message, time: message.time - 2 * 60 * 1000 }), false);
		assert.equal(await verify({ type: "hello" }), false);
	},

	"get and put go to the tree, and a put calls onChange": async ({ PeerNode, createKeys }) => {
		let changed = 0;
		const ours = await makeTree();
		const node = new PeerNode({ tree: ours, keys: await createKeys(), onChange: () => changed++ });
		const reply = await node.handle({ type: "get", query: { select: "$.notes.hello" } });
		assert.equal(reply.tree.notes.hello, "world");

		const theirs = structuredClone(ours);
		await Tree.update(theirs, ["notes", "hello"], "there", dan);
		const put = await node.handle({ type: "put", path: [], branch: theirs });
		assert.deepEqual(put, { type: "ok" });
		assert.equal(ours.notes.hello, "there");
		assert.equal(changed, 1);
	},

	"a node without a tree says so": async ({ PeerNode, createKeys }) => {
		const node = new PeerNode({ keys: await createKeys() });
		assert.match((await node.handle({ type: "get", query: {} })).message, /doesn't hold a tree/);
		assert.match((await node.handle({ type: "dance" })).message, /Unknown message type/);
	},

	"hello lists the other peers; unsigned hellos are refused": async ({ PeerNode, createKeys, sign }) => {
		const server = new PeerNode({ keys: await createKeys() });
		const alice = await createKeys();
		const bob = await createKeys();
		assert.deepEqual(await server.handle(await sign({ type: "hello" }, alice)), { type: "peers", peers: [] });
		assert.deepEqual(await server.handle(await sign({ type: "hello" }, bob)), { type: "peers", peers: [alice.publicKey] });
		assert.deepEqual((await server.handle({ type: "peers" })).peers.sort(), [alice.publicKey, bob.publicKey].sort());
		assert.match((await server.handle({ type: "hello", from: bob.publicKey, time: Date.now() })).message, /Bad signature/);
	},

	"signals wait in the inbox, and only their peer can pick them up": async ({ PeerNode, createKeys, sign }) => {
		const server = new PeerNode({ keys: await createKeys() });
		const alice = await createKeys();
		const bob = await createKeys();
		const mallory = await createKeys();
		const signal = await sign({ type: "signal", to: bob.publicKey, data: { description: { type: "offer", sdp: "x" } } }, alice);
		assert.match((await server.handle(signal)).message, /Unknown peer/);

		await server.handle(await sign({ type: "hello" }, bob));
		assert.deepEqual(await server.handle(signal), { type: "ok" });
		assert.deepEqual(await server.handle(signal), { type: "ok" }, "the same signal twice is only kept once");
		assert.deepEqual((await server.handle(await sign({ type: "inbox" }, mallory))).signals, []);
		assert.deepEqual((await server.handle(await sign({ type: "inbox" }, bob))).signals, [signal]);
		assert.deepEqual((await server.handle(await sign({ type: "inbox" }, bob))).signals, []);

		const forged = { ...signal, data: { description: { type: "offer", sdp: "evil" } } };
		assert.match((await server.handle(forged)).message, /Bad signature/);
	},

	"a linked peer passes signals on, so peers can introduce each other": async ({ PeerNode, createKeys, sign }) => {
		const middle = new PeerNode({ keys: await createKeys() });
		const alice = await createKeys();
		const carol = await createKeys();
		const passedOn = [];
		middle.links[carol.publicKey] = { ask: async message => passedOn.push(message) };
		assert.deepEqual((await middle.handle({ type: "peers" })).peers, [carol.publicKey]);

		const signal = await sign({ type: "signal", to: carol.publicKey, data: {} }, alice);
		assert.deepEqual(await middle.handle(signal), { type: "ok" });
		assert.deepEqual(passedOn, [signal]);
	},

	"join asks for the top level, adds the server, then the servers it knows": async ({ PeerNode, createKeys }) => {
		// Three servers, reached through stand-in links instead of HTTP.
		const make = async address => new PeerNode({ tree: await makeTree(), keys: await createKeys(), isServer: true, address });
		const a = await make("https://a.example"), b = await make("https://b.example"), c = await make("https://c.example");
		const byAddress = { "https://a.example": a, "https://b.example": b, "https://c.example": c };
		const asked = [];
		for (const node of [a, b, c]) {
			node.linkTo = (address, id) => ({ url: address + "/api", id, ask: async message => {
				asked.push(`${address} ${message.type}`);
				return byAddress[address].handle(structuredClone(message));
			} });
		}
		// c knows b, so b is in c's peer list.
		c.servers.push(c.linkTo("https://b.example"));
		await c.tick();
		const joined = await a.join("https://c.example/");
		assert.equal(joined.type, "joined");
		assert.equal(joined.id, c.id);
		assert.deepEqual(joined.servers, ["https://b.example"]);
		// Only the top level: what is inside notes is left out as a { "#": hash } stub.
		assert.ok(joined.top.notes.hello["#"]);
		assert.deepEqual(a.servers.map(server => server.url), ["https://c.example/api", "https://b.example/api"]);
		assert.deepEqual(asked.filter(text => text.startsWith("https://c.example")), ["https://c.example ping", "https://c.example get", "https://c.example peers"]);
		// In step, so only the top level was asked for. Then c's tree gets newer: joining
		// again takes in the newer branch.
		assert.equal(joined.updated, false);
		await Tree.update(c.tree, ["notes", "hello"], "newer", dan);
		const again = await a.join("https://c.example");
		assert.equal(again.updated, true);
		assert.equal(a.tree.notes.hello, "newer");
		// Joining again adds no servers; joining yourself or a bad address is refused.
		assert.deepEqual(again.servers, []);
		assert.equal(a.servers.length, 2);
		await assert.rejects(a.join("https://a.example"), /this node/);
		await assert.rejects(a.join("not an address"), /web address/);
	}
};
