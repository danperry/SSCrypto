// TreeStore: keeps the Tree of Life between page loads.
//
// The tree is kept in localStorage and in tree.json next to index.html. load() reads
// both and keeps the one from the newer launch (see Protocol), then the one whose root
// seq is higher (localStorage when they're equal), so a tree.json changed outside the
// browser wins. For now, saving also sends it to
// the local server (node/app.js), which writes tree.json to disk; anywhere else that
// part quietly fails.
const key = "SSCrypto.tree";

function treeFile() {
	return new URL("tree.json", document.baseURI);
}

// Returns { tree, from }: from is "localStorage" or "disk", or tree and from are null if nothing is saved.
export async function load() {
	let local = null;
	let disk = null;
	try { local = JSON.parse(localStorage.getItem(key)); } catch (error) {}
	try {
		const response = await fetch(treeFile(), { cache: "no-cache" });
		if (response.ok) disk = await response.json();
	} catch (error) {}

	const launch = tree => String(tree?.launch || "");
	const diskNewer = launch(disk) !== launch(local) ? launch(disk) > launch(local) : (disk?.seq || 0) > (local?.seq || 0);
	if (disk && (!local || diskNewer)) return { tree: disk, from: "disk" };
	if (local) return { tree: local, from: "localStorage" };
	return { tree: null, from: null };
}

// Saves to localStorage and tries to save to disk. Returns true if it reached the disk.
export async function save(tree) {
	const text = JSON.stringify(tree, null, 2) + "\n";
	try { localStorage.setItem(key, text); } catch (error) {}
	try {
		const response = await fetch(treeFile(), { method: "PUT", headers: { "Content-Type": "application/json" }, body: text });
		return response.ok;
	} catch (error) {
		return false;
	}
}
