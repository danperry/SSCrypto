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
	}
};
