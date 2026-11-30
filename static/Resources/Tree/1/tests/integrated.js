// "integrated" stamps: the owner of the branch above takes in a version of a delegated branch.
import assert from "node:assert/strict";

const { User } = await Network.loadResource("Entity", 1);
const Query = await Network.loadResource("Query", 1);
const dan = await User.create("dan", "Dan");
const alice = await User.create("alice", "Alice");

async function makeTree(Tree) {
	const tree = { owner: "dan", seq: 0, entities: { dan: dan.record() } };
	await Tree.update(tree, ["notes"], "hi", dan);
	await Tree.delegate(tree, ["games"], alice, dan);
	await Tree.update(tree, ["games", "scores"], { alice: 1 }, alice);
	return tree;
}

export default {
	"the parent's owner integrates a branch without signing the parent again": async Tree => {
		const tree = await makeTree(Tree);
		const rootSignature = tree.signature;
		await Tree.integrate(tree, ["games"], dan);
		assert.equal(tree.games.integrated.seq, tree.games.seq);
		assert.equal(tree.signature, rootSignature);
		assert.equal(await Tree.verify(tree, dan.record()), true);
		await assert.rejects(Tree.integrate(tree, ["games"], alice), /doesn't own the branch above/);
		await assert.rejects(Tree.update(tree, ["games", "integrated"], {}, alice), /can't be set directly/);
	},

	"a newer version than the stamp is valid (pending)": async Tree => {
		const tree = await makeTree(Tree);
		await Tree.integrate(tree, ["games"], dan);
		await Tree.update(tree, ["games", "scores"], { alice: 2 }, alice);
		assert.ok(tree.games.seq > tree.games.integrated.seq);
		assert.equal(await Tree.verify(tree, dan.record()), true);
	},

	"an older or different version than the stamp is refused": async Tree => {
		const tree = await makeTree(Tree);
		const old = structuredClone(tree.games);
		await Tree.update(tree, ["games", "scores"], { alice: 2 }, alice);
		await Tree.integrate(tree, ["games"], dan);
		// Older: the stamp is for a later seq.
		const older = structuredClone(tree);
		older.games = { ...old, integrated: tree.games.integrated };
		assert.equal(await Tree.verify(older, dan.record()), false);
		// Different at the same seq: another version alice signed.
		const other = structuredClone(tree);
		other.games.scores = { alice: 99 };
		await Tree.sign(other.games, alice);
		assert.equal(await Tree.verify(other, dan.record()), false);
		// A stamp not signed by the parent's owner.
		const forged = structuredClone(tree);
		forged.games.integrated.signature = await alice.sign(JSON.stringify(forged.games.integrated));
		assert.equal(await Tree.verify(forged, dan.record()), false);
	},

	"query answers keep the stamp, so they still verify": async Tree => {
		const tree = await makeTree(Tree);
		await Tree.integrate(tree, ["games"], dan);
		const answer = await Query.run(tree, { select: "$.games.scores", omit: ["$.games.scores.alice"] });
		assert.deepEqual(answer.games.integrated, tree.games.integrated);
		assert.equal(await Tree.verify(answer, dan.record()), true);
	}
};
