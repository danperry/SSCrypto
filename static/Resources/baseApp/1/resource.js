// baseApp: shows the Tree of Life (tree.json) as a collapsible tree, describes its
// sections, and runs a demo of signing, queries and the protocol.
const { User, Population } = await Network.loadResource("Entity", 1);
const CoreEntity = await Network.loadResource("CoreEntity", 1);
const Tree = await Network.loadResource("Tree", 1);
const Query = await Network.loadResource("Query", 1);
const Protocol = await Network.loadResource("Protocol", 1);
const TreeStore = await Network.loadResource("TreeStore", 1);

// What each top-level section of the Tree of Life is for.
const sections = {
	owner: "The id of the entity that owns the root: the Default Platform Owner (the CoreEntity). Its public key is in coreEntity.json.",
	seq: "The root's update counter. It goes up by one on every change to the root, so a bigger seq means a newer copy.",
	entities: "The entities the root owner lists, by id: users and groups (Populations), each with its public key. Branches below look owner ids up here.",
	signature: "The root owner's signature over the root's hash. It covers everything in the root down to the next owned branch, including resources.",
	notes: "Notes kept by the root owner, such as when the tree was created.",
	games: "A demo branch owned by Alice, with her own users (Bob, Carol) and an arcade branch owned by the Gamers group.",
	club: "A demo branch owned by the Club group, with its own user (Dave) and a meetings branch owned by its Committee.",
	documentation: "Plain-language documentation of the protocol peers use to ask for and hand over parts of the Tree of Life.",
	resources: "The code the platform runs. resources.platform holds every platform resource (Tree, Query, baseApp, ...): its description, and for each version its code and the owner's signature. The code is left out above until you load it."
};

// Shows the page: the Tree of Life at the top, descriptions of its sections, then the demo.
export async function run() {
	const page = document.createElement("div");
	const output = document.createElement("pre");
	function log(label, value) {
		output.textContent += label + (value === undefined ? "" : " " + JSON.stringify(value, null, 2)) + "\n\n";
	}
	function add(tag, text) {
		const element = document.createElement(tag);
		element.textContent = text;
		page.append(element);
		return element;
	}
	document.body.append(page);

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

	add("h1", "The Tree of Life");
	const saved = await savedTree(owner, log);
	if (saved) {
		add("p", "Everything on the platform lives in this one signed JSON tree. Click a branch to open or close it. Parts marked \"not loaded\" were left out of what this page asked for; click \"load branch\" to ask for them.");
		add("p", `Signed by the ${CoreEntity.name}: ${await Tree.verify(saved, CoreEntity) ? "yes" : "no (this browser's own demo tree)"}. Root seq ${saved.seq}.`);
		// Ask for the whole tree but leave out the resources' code, like a peer asking a server.
		const reply = await Protocol.handle(saved, { type: "get", query: { omit: ["$.resources.platform.*.versions.*.code"] } });
		page.append(treeView("Tree of Life", reply.tree, [], true, saved));

		add("h2", "The sections of the Tree of Life");
		for (const key of Object.keys(saved)) {
			if (sections[key]) add("p", `${key}: ${sections[key]}`);
		}
	}

	add("h2", "Demo: signing, queries and the protocol");
	add("p", "A small tree built in memory each time the page loads (it isn't saved): the root owner delegates branches to Alice and the Club, then queries it, tampers with it and passes an update between two peers. Every check below should come out as shown.");
	document.body.append(output);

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

}

// The saved Tree of Life (the newer of localStorage and tree.json), saved again.
// Returns null if it isn't signed by CoreEntity or by this browser's demo key.
async function savedTree(owner, log) {
	let { tree: saved, from } = await TreeStore.load();
	if (saved && !await Tree.verify(saved, CoreEntity) && !await Tree.verify(saved, owner.record())) {
		log(`The saved tree from ${from} isn't signed by this root owner, so it was left alone.`);
		return null;
	}
	if (!saved || !saved.entities) {
		// New, or from before entities lists: start the starter tree, keeping any notes.
		from = saved ? `${from}, upgraded to entities lists` : "a new tree";
		saved = await makeStarterTree(owner, saved?.notes || { created: new Date().toISOString() });
	}
	const reachedDisk = await TreeStore.save(saved);
	log(`Saved tree (loaded from ${from}; saved to localStorage${reachedDisk ? " and tree.json" : ""}). It's shown at the top of the page.`);
	return saved;
}

// One node of the tree as HTML: objects and arrays are collapsible <details>, values
// are lines of text, and a left-out part ({ "#": hash }) gets a "load branch" link.
// The link sends a "get" message for that path to the full tree and shows the answer.
function treeView(key, value, path, open, full) {
	if (Tree.isStub(value)) {
		const line = document.createElement("div");
		const link = document.createElement("a");
		link.href = "#";
		link.textContent = "load branch";
		link.onclick = async event => {
			event.preventDefault();
			const select = "$" + path.map(step => typeof step === "number" ? `[${step}]` : `['${step}']`).join("");
			const reply = await Protocol.handle(full, { type: "get", query: { select } });
			line.replaceWith(treeView(key, Tree.get(reply.tree, path), path, true, full));
		};
		line.append(`${key}: not loaded `, link);
		return line;
	}
	if (typeof value === "string" && value.includes("\n")) {
		const details = document.createElement("details");
		const summary = document.createElement("summary");
		const text = document.createElement("pre");
		summary.textContent = `${key}: ${value.split("\n").length} lines`;
		text.textContent = value;
		details.append(summary, text);
		return details;
	}
	if (!Tree.isObject(value)) {
		const line = document.createElement("div");
		line.textContent = `${key}: ${JSON.stringify(value)}`;
		return line;
	}
	const details = document.createElement("details");
	const summary = document.createElement("summary");
	const keys = Object.keys(value);
	details.open = open;
	summary.textContent = Array.isArray(value) ? `${key} [${keys.length}]` : `${key} {${keys.length}}`;
	details.append(summary);
	for (const child of keys) {
		const step = Array.isArray(value) ? Number(child) : child;
		details.append(treeView(child, value[child], [...path, step], false, full));
	}
	return details;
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
