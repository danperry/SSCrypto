// Protocol: the messages peers send each other about the tree.
//
//   { type: "get", query: { select, omit } }       -> { type: "result", tree }
//   { type: "put", path: [...], branch: {...} }     -> { type: "ok" }
//   anything that fails                             -> { type: "error", message }
//
// A "put" hands over a newer signed copy of an owned branch. It's accepted only if the
// branch has the same owner as ours, valid signatures, and is newer: a bigger seq, or the
// same seq with a newer "integrated" stamp from the owner of the branch above (see Tree).
// A version older than what that owner has already taken in is refused, and so is a
// branch with parts left out (it has to be whole).
const Crypto = await Network.loadResource("Crypto", 1);
const Tree = await Network.loadResource("Tree", 1);
const Query = await Network.loadResource("Query", 1);

export async function handle(tree, message) {
	try {
		if (message.type === "get") return { type: "result", tree: await Query.run(tree, message.query) };
		if (message.type === "put") {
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
	if (!isNewer(branch, current)) throw new Error("Not newer than what we have");
	// A branch with parts left out ({ "#": hash }) would erase those parts here.
	if (hasStub(branch)) throw new Error("Send the whole branch: parts are left out");
	if (!await Tree.verifyBranch(branch, Tree.entityLists(tree, path))) throw new Error("Bad signature");
	if (path.length && branch.integrated && !await Tree.integratedOk(branch, Tree.parentOwner(tree, path))) throw new Error("Bad integrated stamp");
	// If our stamp is the newer one, the branch has to fit it, and keeps it.
	if (current.integrated && !(branch.integrated?.seq >= current.integrated.seq)) {
		if (!await Tree.fitsStamp(branch, current.integrated)) throw new Error("Older than the version the branch above has taken in");
		branch.integrated = current.integrated;
	}
	keepNewer(current, branch);
	// Swap the contents in place, so the node stays where it is in the tree.
	for (const key of Object.keys(current)) delete current[key];
	Object.assign(current, branch);
}

// Brings every owned branch of other (another copy of the same tree) that's newer than
// ours into tree, each checked like a put. Used to combine a saved copy with a new one.
export async function merge(tree, other) {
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
