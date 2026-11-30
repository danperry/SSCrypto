// Loads resources from the tree. Every resource lives in tree.json, in the root's
// resources.platform object:
//
//   resources: { platform: { <id>: { current, description, versions: { <version>: { added, code, signature } } } } }
//
// They belong to the root's owner, the CoreEntity in coreEntity.json.
//
// Each resource version only runs once; later loads get the same result.
const loaded = {};
// tree.json and coreEntity.json are two folders up from this file. The single-file
// server (node/server.js) imports this file from text, so it says where "here" is.
const here = globalThis.NetworkHome || import.meta.url;
let tree;
let core;

export default class Network {
	// Loads a resource (a standard module) and returns its exports.
	static async loadResource(id, version){
		try {
			tree = tree || fetch(new URL("../../tree.json", here), { cache: "no-cache" }).then(response => response.json());
			const resource = (await tree).resources?.platform?.[id];
			if (!resource) throw new Error("not in the tree's resources.platform");
			version = version || resource.current;
			const key = `${id}/${version}`;
			if (!loaded[key]) loaded[key] = run(id, version, resource);
			return await loaded[key];
		} catch (error) {
			throw new Error(`Failed to load resource "${id}": ${error.message}`);
		}
	}
}

// Checks a version's signature, then imports the exact code that was checked.
// Its exports are what loadResource returns.
async function run(id, version, resource){
	const { code, signature } = resource.versions?.[version] || {};
	if (code === undefined) throw new Error(`No version ${version}`);
	if (!await signedByCore(`${id}/${version}\n` + code, signature)) throw new Error(`Version ${version} isn't signed by the root owner`);
	return import("data:text/javascript," + encodeURIComponent(code));
}

// signature is the root owner's Ed25519 signature over "<id>/<version>\n" plus the code.
// (The root's signature covers resources.platform too, but checking that needs the
// Tree resource, so each version also carries its own signature.)
async function signedByCore(text, signature){
	core = core || fetch(new URL("../../coreEntity.json", here), { cache: "no-cache" }).then(response => response.json());
	const { publicKey } = await core;
	if (!signature) return false;
	const key = await crypto.subtle.importKey("raw", fromBase64(publicKey), { name: "Ed25519" }, false, ["verify"]);
	return crypto.subtle.verify("Ed25519", key, fromBase64(signature), new TextEncoder().encode(text));
}

// Resources are imported from their checked code, which has no file location to
// import from, so they use Network as a global.
globalThis.Network = Network;

function fromBase64(text){
	return Uint8Array.from(atob(text), letter => letter.charCodeAt(0));
}
