// Protocol: the messages peers send each other about the tree.
//
//   { type: "get", query: { select, omit } }       -> { type: "result", tree }
//   { type: "put", path: [...], branch: {...}, launch }  -> { type: "ok" }
//   anything that fails                             -> { type: "error", message }
//
// A "put" hands over a newer signed copy of an owned branch. It's accepted only if the
// branch has the same owner as ours, valid signatures, and is newer: a bigger seq, or the
// same seq with a newer "integrated" stamp from the owner of the branch above (see Tree).
// A version older than what that owner has already taken in is refused, and so is a
// branch with parts left out (it has to be whole).
//
// Launches: the root may hold "launch", a time the root's owner signs to start the whole
// tree again from scratch (for now, each deploy of the Cloudflare node). A put of the root
// from a newer launch replaces everything we have, whatever the seqs; anything from an
// older launch is refused. A put below the root has to come from our launch (its
// "launch" is the sender's root launch), so updates from before a relaunch don't come back.
const Crypto = await Network.loadResource("Crypto", 1);
const Tree = await Network.loadResource("Tree", 1);
const Query = await Network.loadResource("Query", 1);

export async function handle(tree, message) {
	try {
		if (message.type === "get") return { type: "result", tree: await Query.run(tree, message.query) };
		if (message.type === "put") {
			if (message.path?.length && launchOf(message) !== launchOf(tree)) throw new Error("From another launch of the tree");
			await put(tree, message.path, message.branch);
			return { type: "ok" };
		}
		throw new Error(`Unknown message type "${message.type}"`);
	} catch (error) {
		return { type: "error", message: error.message };
	}
}

export async function put(tree, path, branch) {
	branch = structuredClone(branch);
	const current = Tree.get(tree, path);
	if (!Tree.isObject(current) || !current.owner) throw new Error(`No owned branch at ${JSON.stringify(path)}`);
	if (Crypto.canonical(branch.owner) !== Crypto.canonical(current.owner)) throw new Error("Owner doesn't match");
	const relaunch = path.length === 0 && launchOf(branch) > launchOf(current);
	if (path.length === 0 && launchOf(branch) < launchOf(current)) throw new Error("From an older launch of the tree");
	if (!relaunch && !isNewer(branch, current)) throw new Error("Not newer than what we have");
	// A branch with parts left out ({ "#": hash }) would erase those parts here.
	if (hasStub(branch)) throw new Error("Send the whole branch: parts are left out");
	if (!await Tree.verifyBranch(branch, Tree.entityLists(tree, path))) throw new Error("Bad signature");
	if (path.length && branch.integrated && !await Tree.integratedOk(branch, Tree.parentOwner(tree, path))) throw new Error("Bad integrated stamp");
	// If our stamp is the newer one, the branch has to fit it, and keeps it.
	if (!relaunch && current.integrated && !(branch.integrated?.seq >= current.integrated.seq)) {
		if (!await Tree.fitsStamp(branch, current.integrated)) throw new Error("Older than the version the branch above has taken in");
		branch.integrated = current.integrated;
	}
	if (!relaunch) keepNewer(current, branch);
	// Swap the contents in place, so the node stays where it is in the tree.
	for (const key of Object.keys(current)) delete current[key];
	Object.assign(current, branch);
}

// Brings every owned branch of other (another copy of the same tree) that's newer than
// ours into tree, each checked like a put. Used to combine a saved copy with a new one.
// If other is from a newer launch, it replaces tree (if it checks out); if from an
// older one, nothing is taken.
export async function merge(tree, other) {
	if (launchOf(other) !== launchOf(tree)) return put(tree, [], other).catch(() => {});
	for (const path of ownedPaths(other, [])) {
		try {
			await put(tree, path, Tree.get(other, path));
		} catch (error) {} // not newer, or not valid here
	}
}

// The paths of the owned branches in node, parents before children.
function ownedPaths(node, path) {
	if (!Tree.isObject(node) || Tree.isStub(node)) return [];
	const paths = node.owner ? [path] : [];
	for (const key of Object.keys(node)) {
		if (key !== "owner" && key !== "integrated") paths.push(...ownedPaths(node[key], [...path, Array.isArray(node) ? Number(key) : key]));
	}
	return paths;
}

// True if any part of node is a left-out { "#": hash }.
function hasStub(node) {
	if (Tree.isStub(node)) return true;
	return Tree.isObject(node) && Object.values(node).some(hasStub);
}

// The launch a tree (or a put message) is from; "" for none. ISO times, so newer sorts higher.
export function launchOf(tree) {
	return typeof tree?.launch === "string" ? tree.launch : "";
}

// Newer: a bigger seq, or the same seq with a newer stamp.
function isNewer(a, b) {
	if ((a.seq || 0) !== (b.seq || 0)) return (a.seq || 0) > (b.seq || 0);
	return (a.integrated?.seq ?? -1) > (b.integrated?.seq ?? -1);
}

// The incoming branch may hold older copies of branches delegated from it.
// Where ours is newer (same owner), keep ours.
function keepNewer(ours, theirs) {
	for (const key of Object.keys(theirs)) {
		const a = Tree.isObject(ours) ? ours[key] : undefined;
		const b = theirs[key];
		if (key === "owner" || key === "integrated" || !Tree.isObject(b)) continue;
		if (b.owner && a?.owner && Crypto.canonical(a.owner) === Crypto.canonical(b.owner) && isNewer(a, b)) theirs[key] = a;
		else keepNewer(a, b);
	}
}
