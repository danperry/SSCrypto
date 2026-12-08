// The tree viewer and editor, used by the server's page and by the browser node's page.
//
//   showTree(element, ask, where)
//
// fills element with a viewer of the Tree of Life and an editor below it. ask(message)
// sends a message to a node and gives its answer: on the server's page that's the server
// (over HTTP), on the browser node's page it's the node in that tab. where says which node
// that is, in words, like "this server".
//
// The viewer asks for one level of the tree at a time and checks each answer against the
// root owner's signature. Every 10 seconds it asks again for every level on screen, and
// offers to update the ones that changed. The editor signs a change with a key loaded into
// the page (it never leaves the page) and puts the owned branch it's in to the node,
// which checks it and passes it on.
import Network from "./static/javascript/network.js";

const Tree = await Network.loadResource("Tree", 1);
const CoreEntity = await Network.loadResource("CoreEntity", 1);
const { Entity } = await Network.loadResource("Entity", 1);

export async function showTree(element, ask, where) {
	element.innerHTML = `
		<p class="changed" hidden>The tree has changed on ${where}. <button class="btn">Update everything</button> or use "update" on a branch.</p>
		<div class="viewer">Loading the tree…</div>
		<div class="card editor">
			<h3>Edit the tree</h3>
			<p>Load your key, pick a field (click one in the tree above, or type its path), and send the new value. The change is signed here in this page, then sent to ${where}, which checks it and passes it on to the rest of the network. Your key never leaves this page. You can only change branches your key owns.</p>
			<label>Your key (a saved entity file with its private key) <input type="file" class="keyFile" accept=".json,application/json"></label>
			<p class="tag keyStatus">No key loaded</p>
			<label>Field <input class="editPath" placeholder="notes.hello"></label>
			<label>New value, as JSON <textarea class="editValue" rows="3" placeholder='"some text", 42, true or {"a": 1}'></textarea></label>
			<div class="actions"><button class="btn send">Sign and send</button> <button class="btn quiet remove">Delete this field</button></div>
			<p class="editResult" role="status"></p>
		</div>`;
	const find = name => element.querySelector(name);
	const viewer = find(".viewer");
	const banner = find(".changed");
	const editPath = find(".editPath");
	const editValue = find(".editValue");
	const editResult = find(".editResult");

	// One level of the tree: "$.games.*" picks every field of games, and leaving out
	// "$.games.*.*" turns everything below them into { "#": hash } stubs. (Owned branches
	// keep what's needed to check their signatures, so every answer can be checked.)
	async function fetchLevel(path) {
		const here = "$" + path.map(key => typeof key === "number" ? `[${key}]` : `['${key}']`).join("");
		const reply = await ask({ type: "get", query: { select: `${here}.*`, omit: [`${here}.*.*`] } });
		if (reply.type !== "result") throw new Error(reply.message);
		const node = Tree.get(reply.tree, path);
		return { node, text: JSON.stringify(node), signed: await Tree.verify(reply.tree, CoreEntity) };
	}

	// The levels on screen, by path, with what the node said when each was loaded.
	// Every 10 seconds the page asks again; a level whose answer changed gets an
	// "update" link. Any change anywhere shows at the root too (its seq or a hash changes).
	const levels = new Map();

	// A list of the fields of the node at path.
	async function showLevel(path) {
		const { node, text, signed } = await fetchLevel(path);
		const list = document.createElement("ul");
		for (const key of Object.keys(node)) {
			const step = Array.isArray(node) ? Number(key) : key;
			list.append(showField(key, node[key], [...path, step]));
		}
		if (!Object.keys(node).length) list.append(item("(empty)"));
		return { list, text, signed, count: Object.keys(node).length };
	}

	// One field: a plain value is shown as it is; a branch is fetched when it's opened.
	function showField(key, value, path) {
		if (!Tree.isObject(value)) return item(key, value, path);
		const li = document.createElement("li");
		const button = document.createElement("button");
		const note = document.createElement("span");
		const update = document.createElement("a");
		button.textContent = key;
		button.setAttribute("aria-expanded", "false");
		note.className = "note";
		update.href = "#";
		update.className = "update";
		update.textContent = `changed on ${where} · update`;
		update.hidden = true;
		li.append(button, note, update);
		let list;
		async function open() {
			note.textContent = "loading…";
			try {
				const level = await showLevel(path);
				list?.remove();
				forget(path);
				list = level.list;
				note.textContent = `${level.count} ${level.count === 1 ? "field" : "fields"} · ${level.signed ? "signature checks out ✓" : "signature does NOT check out"}`;
				note.classList.toggle("bad", !level.signed);
				button.setAttribute("aria-expanded", "true");
				update.hidden = true;
				li.append(list);
				levels.set(JSON.stringify(path), { path, text: level.text, changed: () => { update.hidden = false; } });
			} catch (error) {
				note.textContent = error.message;
				note.classList.add("bad");
			}
		}
		button.onclick = () => {
			if (!list) return open();
			list.hidden = !list.hidden;
			button.setAttribute("aria-expanded", String(!list.hidden));
		};
		update.onclick = event => {
			event.preventDefault();
			open();
		};
		return li;
	}

	// Stops watching the levels at and below path (they're about to be replaced).
	function forget(path) {
		for (const [key, level] of levels) {
			if (path.every((step, i) => level.path[i] === step)) levels.delete(key);
		}
	}

	// A plain value. Clicking its name puts it in the editor below.
	function item(key, value, path) {
		const li = document.createElement("li");
		const name = document.createElement("span");
		name.className = "key";
		name.textContent = key;
		li.append(name);
		if (arguments.length < 2) return li;
		name.classList.add("editable");
		name.title = "Edit this field";
		name.onclick = () => {
			editPath.value = path.join(".");
			editValue.value = JSON.stringify(value, null, 2);
			editPath.scrollIntoView({ behavior: "smooth", block: "center" });
		};
		if (typeof value === "string" && value.includes("\n")) {
			// Long text, like a resource's code: folded up until asked for.
			const details = document.createElement("details");
			const summary = document.createElement("summary");
			const pre = document.createElement("pre");
			summary.textContent = `${value.split("\n").length} lines`;
			pre.textContent = value;
			details.append(summary, pre);
			li.append(": ", details);
		} else {
			const text = document.createElement("span");
			text.className = "value";
			text.textContent = JSON.stringify(value);
			li.append(": ", text);
		}
		return li;
	}

	// The whole viewer, from the root. Also what "Update everything" does.
	async function showRoot() {
		try {
			const top = await showLevel([]);
			const caption = document.createElement("p");
			caption.className = "tag";
			caption.textContent = `The root · seq ${JSON.parse(top.text).seq} · ${top.signed ? "signed by the " + CoreEntity.name + " ✓" : "signature does NOT check out"}`;
			levels.clear();
			levels.set("[]", { path: [], text: top.text, changed: () => { banner.hidden = false; } });
			banner.hidden = true;
			viewer.replaceChildren(caption, top.list);
		} catch (error) {
			viewer.textContent = `Couldn't load the tree: ${error.message}`;
		}
	}
	find(".changed button").onclick = showRoot;
	await showRoot();

	// The periodic check: ask again for every level on screen and mark the ones that changed.
	async function check() {
		for (const level of [...levels.values()]) {
			try {
				if ((await fetchLevel(level.path)).text !== level.text) level.changed();
			} catch (error) {} // gone or unreachable for now; try again next time
		}
	}
	setInterval(check, 10000);

	// The editor: changes are signed here with your key, then sent to the node as a put
	// of the whole owned branch they're in. The node checks them and passes them on.
	let me = null;
	find(".keyFile").onchange = async event => {
		try {
			me = Entity.from(JSON.parse(await event.target.files[0].text()));
			if (!me.privateKey) throw new Error("That file has no private key");
			find(".keyStatus").textContent = `Signing as ${me.name || me.id} (${me.id})`;
		} catch (error) {
			me = null;
			find(".keyStatus").textContent = `Couldn't use that file: ${error.message}`;
		}
	};

	async function sendEdit(remove) {
		editResult.classList.remove("bad");
		try {
			if (!me) throw new Error("Load your key first");
			const path = editPath.value.split(".").filter(Boolean);
			if (!path.length) throw new Error("Say which field to change, like notes.hello");
			const value = remove ? undefined : JSON.parse(editValue.value);
			// Get the whole tree, change it, and sign it as its owner (Tree.update checks that we are).
			const reply = await ask({ type: "get", query: {} });
			if (reply.type !== "result") throw new Error(reply.message);
			const tree = reply.tree;
			await Tree.update(tree, path, value, me);
			// Send the owned branch the field is in: the nearest one above it.
			let owned = [];
			for (let i = 1; i < path.length; i++) if (Tree.get(tree, path.slice(0, i))?.owner) owned = path.slice(0, i);
			const answer = await ask({ type: "put", path: owned, branch: Tree.get(tree, owned), launch: tree.launch });
			if (answer.type !== "ok") throw new Error(answer.message);
			editResult.textContent = `Sent. ${where[0].toUpperCase() + where.slice(1)} took it and is passing it on${owned.length ? ` (branch ${owned.join(".")})` : ""}.`;
			check();
		} catch (error) {
			editResult.textContent = error instanceof SyntaxError ? "The new value isn't valid JSON (text needs quotes, like \"hello\")" : error.message;
			editResult.classList.add("bad");
		}
	}
	find(".send").onclick = () => sendEdit(false);
	find(".remove").onclick = () => sendEdit(true);
}
