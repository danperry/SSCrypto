// Launches: a root from a newer launch replaces everything; older launches are refused.
import assert from "node:assert/strict";

const Tree = await Network.loadResource("Tree", 1);
const { User } = await Network.loadResource("Entity", 1);
const dan = await User.create("dan", "Dan");
const alice = await User.create("alice", "Alice");

// A tree at seq 1 everywhere, launched at time.
async function launched(time, score) {
	const tree = { owner: "dan", seq: 1, entities: { dan: dan.record(), alice: alice.record() }, launch: time, games: { owner: "alice", seq: 1, scores: { alice: score } } };
	await Tree.sign(tree.games, alice);
	await Tree.sign(tree, dan);
	return tree;
}

export default {
	"a root from a newer launch replaces ours, even at a lower seq": async Protocol => {
		const ours = await launched("2026-01-01", 1);
		await Tree.update(ours, ["games", "scores"], { alice: 50 }, alice); // games is now at seq 2
		const fresh = await launched("2026-02-01", 1);
		assert.deepEqual(await Protocol.handle(ours, { type: "put", path: [], branch: fresh }), { type: "ok" });
		assert.equal(ours.games.scores.alice, 1);
		assert.equal(ours.launch, "2026-02-01");
		assert.equal(await Tree.verify(ours, dan.record()), true);
	},

	"a root from an older launch is refused": async Protocol => {
		const ours = await launched("2026-02-01", 1);
		const old = await launched("2026-01-01", 1);
		old.seq = 5;
		await Tree.sign(old, dan);
		assert.match((await Protocol.handle(ours, { type: "put", path: [], branch: old })).message, /older launch/);
	},

	"a put below the root has to come from our launch": async Protocol => {
		const ours = await launched("2026-02-01", 1);
		const theirs = structuredClone(ours);
		await Tree.update(theirs, ["games", "scores"], { alice: 2 }, alice);
		const put = { type: "put", path: ["games"], branch: theirs.games };
		assert.match((await Protocol.handle(ours, { ...put, launch: "2026-01-01" })).message, /another launch/);
		assert.match((await Protocol.handle(ours, put)).message, /another launch/);
		assert.deepEqual(await Protocol.handle(ours, { ...put, launch: "2026-02-01" }), { type: "ok" });
	},

	"merge takes a newer launch whole and ignores an older one": async Protocol => {
		const ours = await launched("2026-01-01", 1);
		await Protocol.merge(ours, await launched("2026-02-01", 7));
		assert.equal(ours.games.scores.alice, 7);
		const old = await launched("2026-01-01", 9);
		await Tree.update(old, ["games", "scores"], { alice: 9 }, alice);
		await Protocol.merge(ours, old);
		assert.equal(ours.games.scores.alice, 7);
	}
};
