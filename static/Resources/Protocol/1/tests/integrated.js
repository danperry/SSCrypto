// Puts with "integrated" stamps, and merging two copies of a tree.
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
const put = branch => ({ type: "put", path: ["games"], branch });

export default {
	"a pending update is accepted and keeps our stamp": async Protocol => {
		const ours = await makeTree();
		await Tree.integrate(ours, ["games"], dan);
		const theirs = structuredClone(ours);
		delete theirs.games.integrated;
		await Tree.update(theirs, ["games", "scores"], { alice: 2 }, alice);
		assert.deepEqual(await Protocol.handle(ours, put(theirs.games)), { type: "ok" });
		assert.equal(ours.games.scores.alice, 2);
		assert.ok(ours.games.integrated);
		assert.equal(await Tree.verify(ours, dan.record()), true);
	},

	"the parent's stamp settles two versions with the same seq": async Protocol => {
		const base = await makeTree();
		const first = structuredClone(base);
		const second = structuredClone(base);
		await Tree.update(first, ["games", "scores"], { alice: 2 }, alice);
		await Tree.update(second, ["games", "scores"], { alice: 3 }, alice);
		// Without a stamp, whichever came first stays.
		assert.match((await Protocol.handle(first, put(second.games))).message, /Not newer/);
		// The parent takes in the second; that one wins everywhere.
		await Tree.integrate(second, ["games"], dan);
		assert.deepEqual(await Protocol.handle(first, put(second.games)), { type: "ok" });
		assert.equal(first.games.scores.alice, 3);
		assert.equal(await Tree.verify(first, dan.record()), true);
		// And the first version is now refused, even by a node that hadn't seen either.
		const other = structuredClone(base);
		assert.deepEqual(await Protocol.handle(other, put(second.games)), { type: "ok" });
		const firstAgain = structuredClone(base);
		await Tree.update(firstAgain, ["games", "scores"], { alice: 2 }, alice);
		assert.match((await Protocol.handle(other, put(firstAgain.games))).message, /Not newer/);
	},

	"a branch with parts left out is refused (it would erase them)": async Protocol => {
		const ours = await makeTree();
		const theirs = structuredClone(ours);
		await Tree.update(theirs, ["games", "scores"], { alice: 2 }, alice);
		theirs.games.scores = { "#": "left out" };
		assert.match((await Protocol.handle(ours, put(theirs.games))).message, /left out/);
		assert.equal(ours.games.scores.alice, 1);
	},

	"a forged stamp is refused": async Protocol => {
		const ours = await makeTree();
		const theirs = structuredClone(ours);
		await Tree.integrate(theirs, ["games"], dan);
		theirs.games.integrated.signature = await alice.sign("x");
		assert.match((await Protocol.handle(ours, put(theirs.games))).message, /Bad/);
	},

	"merge keeps newer branches from a saved copy even when the new root is newer": async Protocol => {
		const saved = await makeTree();
		const fresh = structuredClone(saved);
		await Tree.update(saved, ["games", "scores"], { alice: 5 }, alice);   // a branch update, saved earlier
		await Tree.update(fresh, ["notes"], "new release", dan);              // a newer root
		await Protocol.merge(fresh, saved);
		assert.equal(fresh.notes, "new release");
		assert.equal(fresh.games.scores.alice, 5);
		assert.equal(await Tree.verify(fresh, dan.record()), true);
		// And the other way round.
		const other = structuredClone(saved);
		await Protocol.merge(other, fresh);
		assert.equal(other.notes, "new release");
		assert.equal(other.games.scores.alice, 5);
	}
};
