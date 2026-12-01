// Each test gets the Crypto version being tested: this one or a newer one.
import assert from "node:assert/strict";

export default {
	"canonical sorts object keys at every level and keeps array order": Crypto => {
		assert.equal(Crypto.canonical({ b: 1, a: { d: [3, 1], c: "x" } }), '{"a":{"c":"x","d":[3,1]},"b":1}');
	},

	"hash gives the same base64 SHA-256 for the same text": async Crypto => {
		const a = await Crypto.hash("hello");
		assert.equal(a, "LPJNul+wow4m6DsqxbninhsWHlwfp0JecwQzYpOLmCQ=");
		assert.notEqual(a, await Crypto.hash("hello!"));
	},

	"base64 round trips bytes": Crypto => {
		const bytes = new Uint8Array([0, 1, 250, 255]);
		assert.deepEqual([...Crypto.fromBase64(Crypto.toBase64(bytes))], [...bytes]);
	},

	"Ed25519 signs and verifies": async Crypto => {
		const ed = Crypto.schemes.Ed25519;
		const keys = await ed.generate();
		const signature = await ed.sign(keys.privateKey, "message");
		assert.equal(await ed.verify(keys.publicKey, "message", signature), true);
		assert.equal(await ed.verify(keys.publicKey, "other message", signature), false);
	},

	"WebAuthn verifies a passkey signature over the text, and nothing else": async Crypto => {
		// A stand-in for a phone's passkey: a P-256 key that signs like one.
		const keys = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
		const publicKey = Crypto.toBase64(await crypto.subtle.exportKey("spki", keys.publicKey));
		const sha = async bytes => new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
		const passkeySign = async (text, { type = "webauthn.get", flags = 5 } = {}) => {
			const challenge = Crypto.toBase64(await sha(new TextEncoder().encode(text))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
			const clientData = new TextEncoder().encode(JSON.stringify({ type, challenge, origin: "https://example.org" }));
			const authenticatorData = new Uint8Array([...await sha(new TextEncoder().encode("example.org")), flags, 0, 0, 0, 1]);
			const raw = new Uint8Array(await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, keys.privateKey, new Uint8Array([...authenticatorData, ...await sha(clientData)])));
			// Passkeys give DER: SEQUENCE { INTEGER r, INTEGER s }, with a leading 0 if the top bit is set.
			const int = bytes => { let b = [...bytes]; while (b.length > 1 && b[0] === 0 && b[1] < 128) b.shift(); if (b[0] >= 128) b.unshift(0); return [2, b.length, ...b]; };
			const body = [...int(raw.slice(0, 32)), ...int(raw.slice(32))];
			return [authenticatorData, clientData, new Uint8Array([0x30, body.length, ...body])].map(Crypto.toBase64).join(".");
		};
		const webAuthn = Crypto.schemes.WebAuthn;
		for (let i = 0; i < 5; i++) { // different r and s lengths
			const signature = await passkeySign("message " + i);
			assert.equal(await webAuthn.verify(publicKey, "message " + i, signature), true);
			assert.equal(await webAuthn.verify(publicKey, "other message", signature), false);
		}
		assert.equal(await webAuthn.verify(publicKey, "m", await passkeySign("m", { type: "webauthn.create" })), false);
		assert.equal(await webAuthn.verify(publicKey, "m", await passkeySign("m", { flags: 4 })), false);
		assert.equal(await webAuthn.verify(publicKey, "m", "not a signature"), false);
	}
};
