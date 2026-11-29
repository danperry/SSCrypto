// baseApp: a demo of the signed tree, queries and the protocol, plus the saved tree.
const { User, Population } = await Network.loadResource("Entity", 1);
const CoreEntity = await Network.loadResource("CoreEntity", 1);
const Tree = await Network.loadResource("Tree", 1);
const Query = await Network.loadResource("Query", 1);
const Protocol = await Network.loadResource("Protocol", 1);
const TreeStore = await Network.loadResource("TreeStore", 1);

// Runs the demo and shows the results on the page.
export async function run() {
	const output = document.createElement("pre");
	document.body.append(output);
	function log(label, value) {
		output.textContent += label + (value === undefined ? "" : " " + JSON.stringify(value, null, 2)) + "\n\n";
	}

	// The platform owner's key, kept in this browser. Its id and name always come from
	// CoreEntity, so a key saved under an older name still works.
	let owner;
	try {
		const saved = localStorage.getItem("SSCrypto.coreKey");
		if (saved) owner = new User({ ...JSON.parse(saved), id: CoreEntity.id, name: CoreEntity.name });
	} catch (error) {}
	if (!owner) {
		owner = await User.create(CoreEntity.id, CoreEntity.name);
		try { localStorage.setItem("SSCrypto.coreKey", JSON.stringify(owner)); } catch (error) {}
	}

	let core = { ...CoreEntity };
	if (core.publicKey !== owner.publicKey) {
		log("CoreEntity doesn't have this browser's key yet. This browser's public key is:", owner.publicKey);
		log("Using this browser's key as the root for the demo.");
		core = owner.record();
	}

	// The platform owner builds the root and delegates two branches.
	const tree = { owner: owner.id, seq: 0, entities: { [owner.id]: owner.record() } };
	await Tree.update(tree, ["notes"], { hello: "world", secret: "shh" }, owner);

	const alice = await User.create("alice", "Alice");
	await Tree.delegate(tree, ["games"], alice, owner);
	await Tree.update(tree, ["games", "scores"], { alice: 10 }, alice);

	const club = await Population.create("club", "Club");
	await Tree.delegate(tree, ["club"], club, owner);
	await Tree.update(tree, ["club", "members"], ["alice"], club);

	log("The tree:", tree);
	log("Tree verifies:", await Tree.verify(tree, core));

	// Queries.
	const scores = await Query.run(tree, { select: "$..scores" });
	log("Query $..scores:", scores);
	log("Query result verifies:", await Tree.verify(scores, core));

	const notes = await Query.run(tree, { select: "$.notes", omit: ["$.notes.secret"] });
	log("Query $.notes without secret:", notes);
	log("Query result verifies:", await Tree.verify(notes, core));

	// Tampering breaks the signature.
	const tampered = structuredClone(tree);
	tampered.games.scores.alice = 9999;
	log("Tampered tree verifies:", await Tree.verify(tampered, core));

	// Only the owner can update a branch.
	try {
		await Tree.update(tree, ["games", "scores"], { mallory: 1 }, owner);
	} catch (error) {
		log("The platform owner updating Alice's branch:", error.message);
	}

	// Protocol: Alice updates her copy and sends the branch to another peer.
	const peer = structuredClone(tree);
	await Tree.update(tree, ["games", "scores"], { alice: 11 }, alice);
	const put = { type: "put", path: ["games"], branch: tree.games };
	log("Peer accepts Alice's update:", await Protocol.handle(peer, put));
	log("Peer's scores now:", peer.games.scores);
	log("Peer tree verifies:", await Tree.verify(peer, core));
	log("Same update sent again:", await Protocol.handle(peer, put));

	// The saved tree, kept between page loads (the newer of localStorage and tree.json).
	let { tree: saved, from } = await TreeStore.load();
	// It's signed by CoreEntity (the real tree.json), or by this browser's demo key.
	if (saved && !await Tree.verify(saved, CoreEntity) && !await Tree.verify(saved, core)) {
		log(`The saved tree from ${from} isn't signed by this root owner, so it was left alone.`);
		return;
	}
	if (!saved || !saved.entities) {
		// New, or from before entities lists: start the starter tree, keeping any notes.
		from = saved ? `${from}, upgraded to entities lists` : "a new tree";
		saved = await makeStarterTree(owner, saved?.notes || { created: new Date().toISOString() });
	}
	const reachedDisk = await TreeStore.save(saved);
	const platform = saved.resources?.platform;
	const shown = platform ? { ...saved, resources: { ...saved.resources, platform: Object.keys(platform) } } : saved;
	log(`Saved tree (loaded from ${from}; saved to localStorage${reachedDisk ? " and tree.json" : ""}; platform resources shown by name only):`, shown);
}

// A starter tree: the current users in the root's entities list, and two owned
// branches with their own dummy users and groups. The dummies' keys are only kept
// long enough to sign their branches.
async function makeStarterTree(owner, notes) {
	const alice = await User.create("alice", "Alice");
	const club = await Population.create("club", "Club");
	const tree = { owner: owner.id, seq: 0, entities: { [owner.id]: owner.record() } };
	await Tree.update(tree, ["notes"], notes, owner);
	await Tree.addEntity(tree, [], alice, owner);
	await Tree.addEntity(tree, [], club, owner);

	// Alice's games: her own users Bob and Carol, and a group that runs the arcade.
	const bob = await User.create("bob", "Bob");
	const carol = await User.create("carol", "Carol");
	const gamers = await Population.create("gamers", "Gamers");
	await Tree.delegate(tree, ["games"], alice, owner);
	await Tree.addEntity(tree, ["games"], bob, alice);
	await Tree.addEntity(tree, ["games"], carol, alice);
	await Tree.update(tree, ["games", "scores"], { alice: 10, bob: 7, carol: 12 }, alice);
	await Tree.delegate(tree, ["games", "arcade"], gamers, alice);
	await Tree.update(tree, ["games", "arcade", "members"], ["alice", "bob", "carol"], gamers);

	// The club: its own user Dave, and a committee that also has Alice from the root's list.
	const dave = await User.create("dave", "Dave");
	const committee = await Population.create("committee", "Committee");
	await Tree.delegate(tree, ["club"], club, owner);
	await Tree.addEntity(tree, ["club"], dave, club);
	await Tree.update(tree, ["club", "members"], ["alice", "dave"], club);
	await Tree.delegate(tree, ["club", "meetings"], committee, club);
	await Tree.update(tree, ["club", "meetings", "members"], ["alice", "dave"], committee);
	await Tree.update(tree, ["club", "meetings", "next"], "2026-11-01", committee);
	return tree;
}
