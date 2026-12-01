// Crypto: JSON in one exact text form, SHA-256 hashing, and signing schemes.

// JSON with object keys sorted, so the same data always gives the same text.
export function canonical(value) {
	if (Array.isArray(value)) return "[" + value.map(canonical).join(",") + "]";
	if (value && typeof value === "object") {
		return "{" + Object.keys(value).sort().map(key => JSON.stringify(key) + ":" + canonical(value[key])).join(",") + "}";
	}
	return JSON.stringify(value);
}

export function toBase64(bytes) {
	return btoa(String.fromCharCode(...new Uint8Array(bytes)));
}

export function fromBase64(text) {
	return Uint8Array.from(atob(text), letter => letter.charCodeAt(0));
}

// SHA-256 of a piece of text, as base64.
export async function hash(text) {
	return toBase64(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)));
}

// Every scheme has the same three functions. Keys and signatures are
// JSON-friendly (base64 text or plain objects) so they can live in the tree.
export const schemes = {
	Ed25519: {
		async generate() {
			const keys = await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"]);
			return {
				publicKey: toBase64(await crypto.subtle.exportKey("raw", keys.publicKey)),
				privateKey: await crypto.subtle.exportKey("jwk", keys.privateKey)
			};
		},
		async sign(privateKey, text) {
			const key = await crypto.subtle.importKey("jwk", privateKey, { name: "Ed25519" }, false, ["sign"]);
			return toBase64(await crypto.subtle.sign("Ed25519", key, new TextEncoder().encode(text)));
		},
		async verify(publicKey, text, signature) {
			const key = await crypto.subtle.importKey("raw", fromBase64(publicKey), { name: "Ed25519" }, false, ["verify"]);
			return crypto.subtle.verify("Ed25519", key, fromBase64(signature), new TextEncoder().encode(text));
		}
	},

	// A passkey (WebAuthn), kept by the person's phone or computer; its private key never
	// leaves the device. publicKey is the passkey's public key (P-256, SPKI, base64).
	// privateKey is just { id } (the passkey's id), so the browser knows which passkey to ask
	// for. generate and sign only work in a browser, on the website the passkey was made for.
	// The passkey signs a "challenge": here the SHA-256 of the text. A signature is its three
	// parts in base64, joined by dots: authenticatorData.clientDataJSON.signature.
	WebAuthn: {
		async generate(name = "Tree of Life") {
			const credential = await navigator.credentials.create({ publicKey: {
				rp: { name: "Tree of Life" },
				user: { id: crypto.getRandomValues(new Uint8Array(16)), name, displayName: name },
				challenge: crypto.getRandomValues(new Uint8Array(32)),
				pubKeyCredParams: [{ type: "public-key", alg: -7 }], // ES256: P-256 with SHA-256
				authenticatorSelection: { residentKey: "required", userVerification: "required" }
			} });
			return { publicKey: toBase64(credential.response.getPublicKey()), privateKey: { id: toBase64(credential.rawId) } };
		},
		async sign(privateKey, text) {
			const { response } = await navigator.credentials.get({ publicKey: {
				challenge: await sha256(text),
				allowCredentials: privateKey?.id ? [{ type: "public-key", id: fromBase64(privateKey.id) }] : [],
				userVerification: "required"
			} });
			return [response.authenticatorData, response.clientDataJSON, response.signature].map(toBase64).join(".");
		},
		async verify(publicKey, text, signature) {
			try {
				const [authenticatorData, clientDataJSON, der] = signature.split(".").map(fromBase64);
				const client = JSON.parse(new TextDecoder().decode(clientDataJSON));
				// It must be a passkey signature over this text, made with the person there (flag 1).
				if (client.type !== "webauthn.get" || client.challenge !== toBase64Url(await sha256(text))) return false;
				if (!(authenticatorData[32] & 1)) return false;
				const key = await crypto.subtle.importKey("spki", fromBase64(publicKey), { name: "ECDSA", namedCurve: "P-256" }, false, ["verify"]);
				const signed = new Uint8Array([...authenticatorData, ...await sha256(clientDataJSON)]);
				return crypto.subtle.verify({ name: "ECDSA", hash: "SHA-256" }, key, fromDer(der), signed);
			} catch (error) {
				return false;
			}
		}
	}
};

// SHA-256 of text or bytes, as bytes.
async function sha256(data) {
	return new Uint8Array(await crypto.subtle.digest("SHA-256", typeof data === "string" ? new TextEncoder().encode(data) : data));
}

function toBase64Url(bytes) {
	return toBase64(bytes).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

// Passkeys give an ECDSA signature in DER form: SEQUENCE { INTEGER r, INTEGER s }.
// WebCrypto wants r and s as 32 bytes each, one after the other.
function fromDer(der) {
	const parts = [];
	let i = 2; // skip the SEQUENCE tag and length
	for (let count = 0; count < 2; count++) {
		const length = der[i + 1];
		const number = der.slice(i + 2, i + 2 + length);
		i += 2 + length;
		const trimmed = number.slice(Math.max(0, number.length - 32)); // drop a leading 0
		parts.push(new Uint8Array(32 - trimmed.length), trimmed);
	}
	return new Uint8Array(parts.flatMap(part => [...part]));
}
