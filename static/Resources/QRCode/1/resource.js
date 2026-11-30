// QRCode: turns text (like a link) into a QR code, with no outside libraries.
//
//   matrix(text, { level, mask })  rows of true (dark) and false (light), 21 to 57 squares a side
//   svg(text, options)             an SVG picture: round dots, round corner eyes, a logo in the middle
//
// Error correction is what lets a logo cover the middle: level "H" still scans with up
// to 30% of the code missing, level "Q" with up to 25% (and makes a smaller code).
// It makes the smallest code that fits, from version 1 (21 x 21) to 10 (57 x 57).
//
// Text made only of 0-9, A-Z, space and $%*+-./: is packed more tightly (11 bits for
// every 2 characters instead of 16), so writing a link in capitals makes a smaller
// code. Web addresses don't mind capitals in the "HTTP://" and the host name.
//
// The steps follow the QR code standard (ISO/IEC 18004): turn the text into bits, add
// Reed-Solomon error correction, lay the bits out in the grid around the fixed patterns,
// and pick the mask (one of 8 checkerboard-like patterns) that reads most easily.

// For each level and version: [error correction bytes per block, [blocks, data bytes per block], ...].
// format is the level's 2 bits in the format info.
const levels = {
	Q: { format: 0b11, blocks: [null,
		[13, [1, 13]], [22, [1, 22]], [18, [2, 17]], [26, [2, 24]], [18, [2, 15], [2, 16]],
		[24, [4, 19]], [18, [2, 14], [4, 15]], [22, [4, 18], [2, 19]], [20, [4, 16], [4, 17]], [24, [6, 19], [2, 20]]] },
	H: { format: 0b10, blocks: [null,
		[17, [1, 9]], [28, [1, 16]], [22, [2, 13]], [16, [4, 9]], [22, [2, 11], [2, 12]],
		[28, [4, 15]], [26, [4, 13], [1, 14]], [26, [4, 14], [2, 15]], [24, [4, 12], [4, 13]], [28, [6, 15], [2, 16]]] }
};
const alphanumeric = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ $%*+-./:";
// Where the small alignment squares go, for each version.
const alignment = [null, [], [6, 18], [6, 22], [6, 26], [6, 30], [6, 34], [6, 22, 38], [6, 24, 42], [6, 26, 46], [6, 28, 50]];
const masks = [
	(x, y) => (x + y) % 2 === 0,
	(x, y) => y % 2 === 0,
	(x, y) => x % 3 === 0,
	(x, y) => (x + y) % 3 === 0,
	(x, y) => (Math.floor(y / 2) + Math.floor(x / 3)) % 2 === 0,
	(x, y) => (x * y) % 2 + (x * y) % 3 === 0,
	(x, y) => ((x * y) % 2 + (x * y) % 3) % 2 === 0,
	(x, y) => ((x + y) % 2 + (x * y) % 3) % 2 === 0
];

// Arithmetic on bytes as the error correction needs it (the field GF(256)).
const exp = [];
const log = [];
for (let i = 0, value = 1; i < 255; i++) {
	exp[i] = value;
	log[value] = i;
	value <<= 1;
	if (value & 256) value ^= 0x11d;
}
const multiply = (a, b) => (a && b ? exp[(log[a] + log[b]) % 255] : 0);

// The Reed-Solomon error correction bytes for one block of data.
function errorCorrection(data, count) {
	let generator = [1];
	for (let i = 0; i < count; i++) {
		const next = new Array(generator.length + 1).fill(0);
		generator.forEach((value, j) => {
			next[j] ^= value;
			next[j + 1] ^= multiply(value, exp[i]);
		});
		generator = next;
	}
	const rest = new Array(count).fill(0);
	for (const byte of data) {
		const factor = byte ^ rest.shift();
		rest.push(0);
		for (let j = 0; j < count; j++) rest[j] ^= multiply(generator[j + 1], factor);
	}
	return rest;
}

function dataBytes(blocks, version) {
	return blocks[version].slice(1).reduce((sum, [count, size]) => sum + count * size, 0);
}

// The text as bits: a mode, the length, then the characters.
function textBits(text, version) {
	const bits = [];
	const put = (value, length) => { for (let i = length - 1; i >= 0; i--) bits.push((value >> i) & 1); };
	if ([...text].every(letter => alphanumeric.includes(letter))) {
		put(0b0010, 4); // alphanumeric mode: pairs of characters in 11 bits
		put(text.length, version < 10 ? 9 : 11);
		for (let i = 0; i < text.length; i += 2) {
			const first = alphanumeric.indexOf(text[i]);
			if (i + 1 < text.length) put(first * 45 + alphanumeric.indexOf(text[i + 1]), 11);
			else put(first, 6);
		}
	} else {
		const bytes = new TextEncoder().encode(text);
		put(0b0100, 4); // byte mode
		put(bytes.length, version < 10 ? 8 : 16);
		for (const byte of bytes) put(byte, 8);
	}
	return bits;
}

// The text's bits, padded, split into blocks with their error correction, and interleaved.
function codewords(text, version, blocks) {
	const [ecCount, ...groups] = blocks[version];
	const total = dataBytes(blocks, version);
	const bits = textBits(text, version);
	bits.push(...new Array(Math.min(4, total * 8 - bits.length)).fill(0));
	while (bits.length % 8) bits.push(0);
	const data = [];
	for (let i = 0; i < bits.length; i += 8) data.push(parseInt(bits.slice(i, i + 8).join(""), 2));
	for (let pad = 0xec; data.length < total; pad ^= 0xec ^ 0x11) data.push(pad);

	const dataBlocks = [];
	let at = 0;
	for (const [count, size] of groups) {
		for (let i = 0; i < count; i++, at += size) dataBlocks.push(data.slice(at, at + size));
	}
	const ecBlocks = dataBlocks.map(block => errorCorrection(block, ecCount));
	const result = [];
	for (let i = 0; i < Math.max(...dataBlocks.map(block => block.length)); i++) {
		for (const block of dataBlocks) if (i < block.length) result.push(block[i]);
	}
	for (let i = 0; i < ecCount; i++) for (const block of ecBlocks) result.push(block[i]);
	return result;
}

// level is "H" (the default) or "Q". mask is 0 to 7, or left out to pick the most readable one.
export function matrix(text, { level = "H", mask } = {}) {
	const { blocks, format } = levels[level];
	let version = 1;
	while (version <= 10 && textBits(text, version).length > dataBytes(blocks, version) * 8) version++;
	if (version > 10) throw new Error("Too long for a QR code here");
	const data = codewords(text, version, blocks);
	if (mask !== undefined) return build(data, version, format, mask);
	const grids = masks.map((m, i) => build(data, version, format, i));
	return grids.reduce((best, grid) => (penalty(grid) < penalty(best) ? grid : best));
}

function build(data, version, level, mask) {
	const size = 17 + 4 * version;
	const grid = Array.from({ length: size }, () => new Array(size).fill(false));
	const fixed = Array.from({ length: size }, () => new Array(size).fill(false));
	const set = (x, y, dark) => {
		if (x < 0 || y < 0 || x >= size || y >= size) return;
		grid[y][x] = dark;
		fixed[y][x] = true;
	};

	// The three big corner eyes (finder patterns), with a light border.
	for (const [cx, cy] of [[3, 3], [size - 4, 3], [3, size - 4]]) {
		for (let dy = -4; dy <= 4; dy++) {
			for (let dx = -4; dx <= 4; dx++) {
				const ring = Math.max(Math.abs(dx), Math.abs(dy));
				set(cx + dx, cy + dy, ring !== 2 && ring !== 4);
			}
		}
	}
	// The small alignment squares, except where they'd overlap an eye.
	for (const cy of alignment[version]) {
		for (const cx of alignment[version]) {
			if (fixed[cy][cx]) continue;
			for (let dy = -2; dy <= 2; dy++) {
				for (let dx = -2; dx <= 2; dx++) set(cx + dx, cy + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1);
			}
		}
	}
	// The dotted timing lines between the eyes.
	for (let i = 8; i < size - 8; i++) {
		set(i, 6, i % 2 === 0);
		set(6, i, i % 2 === 0);
	}
	// Format info: the error correction level and the mask, with its own error correction.
	let rest = (level << 3) | mask;
	for (let i = 0; i < 10; i++) rest = (rest << 1) ^ ((rest >> 9) * 0x537);
	const format = (((level << 3) | mask) << 10 | rest) ^ 0x5412;
	const bit = (value, i) => ((value >> i) & 1) === 1;
	for (let i = 0; i <= 5; i++) set(8, i, bit(format, i));
	set(8, 7, bit(format, 6));
	set(8, 8, bit(format, 7));
	set(7, 8, bit(format, 8));
	for (let i = 9; i < 15; i++) set(14 - i, 8, bit(format, i));
	for (let i = 0; i < 8; i++) set(size - 1 - i, 8, bit(format, i));
	for (let i = 8; i < 15; i++) set(8, size - 15 + i, bit(format, i));
	set(8, size - 8, true);
	// Version info, for version 7 and up.
	if (version >= 7) {
		let rest = version;
		for (let i = 0; i < 12; i++) rest = (rest << 1) ^ ((rest >> 11) * 0x1f25);
		const info = (version << 12) | rest;
		for (let i = 0; i < 18; i++) {
			const a = size - 11 + (i % 3);
			const b = Math.floor(i / 3);
			set(a, b, bit(info, i));
			set(b, a, bit(info, i));
		}
	}

	// The data, two columns at a time, zigzagging up and down from the bottom right.
	const bits = data.flatMap(byte => [7, 6, 5, 4, 3, 2, 1, 0].map(i => bit(byte, i)));
	let next = 0;
	for (let right = size - 1; right >= 1; right -= 2) {
		if (right === 6) right = 5; // skip the timing column
		const upward = ((right + 1) & 2) === 0;
		for (let step = 0; step < size; step++) {
			const y = upward ? size - 1 - step : step;
			for (const x of [right, right - 1]) {
				if (fixed[y][x]) continue;
				grid[y][x] = (bits[next++] || false) !== masks[mask](x, y);
			}
		}
	}
	return grid;
}

// How hard a grid is to read (lower is better): long runs, 2x2 blocks, things that look
// like the corner eyes, and too much dark or light.
function penalty(grid) {
	const size = grid.length;
	let score = 0;
	const lines = [...grid, ...grid.map((row, x) => grid.map(r => r[x]))];
	for (const line of lines) {
		let run = 1;
		for (let i = 1; i <= size; i++) {
			if (i < size && line[i] === line[i - 1]) run++;
			else {
				if (run >= 5) score += run - 2;
				run = 1;
			}
		}
		const text = line.map(dark => (dark ? 1 : 0)).join("");
		score += 40 * (text.split("10111010000").length - 1 + text.split("00001011101").length - 1);
	}
	let dark = 0;
	for (let y = 0; y < size; y++) {
		for (let x = 0; x < size; x++) {
			if (grid[y][x]) dark++;
			if (x && y && grid[y][x] === grid[y - 1][x] && grid[y][x] === grid[y][x - 1] && grid[y][x] === grid[y - 1][x - 1]) score += 3;
		}
	}
	return score + 10 * Math.floor(Math.abs(dark * 100 / (size * size) - 50) / 5);
}

// An SVG picture of the QR code: round dots and round eyes in color, on background,
// with logo (SVG markup drawn in a 400 x 400 box) in the middle, and an optional
// caption underneath. Each square of the grid is 10 units.
export function svg(text, { color = "#000000", background = "#ffffff", logo = "", caption = "", level = "H" } = {}) {
	const grid = matrix(text, { level });
	const size = grid.length;
	const quiet = 4; // the empty border scanners need
	const width = (size + 2 * quiet) * 10;
	const height = width + (caption ? 50 : 0);
	// The logo covers a circle in the middle, about a fifth of the width.
	const logoSize = logo ? Math.round(size * 0.22) | 1 : 0;
	const middle = (size - 1) / 2;
	const underLogo = (x, y) => Math.hypot(x - middle, y - middle) <= logoSize / 2 + 0.5;
	const inEye = (x, y) => (x < 7 || x >= size - 7) && y < 7 || x < 7 && y >= size - 7;

	const parts = [];
	for (let y = 0; y < size; y++) {
		for (let x = 0; x < size; x++) {
			if (grid[y][x] && !inEye(x, y) && !underLogo(x, y)) {
				parts.push(`<circle cx="${(x + quiet) * 10 + 5}" cy="${(y + quiet) * 10 + 5}" r="4.3"/>`);
			}
		}
	}
	for (const [x, y] of [[3, 3], [size - 4, 3], [3, size - 4]]) {
		const cx = (x + quiet) * 10 + 5;
		const cy = (y + quiet) * 10 + 5;
		parts.push(`<circle cx="${cx}" cy="${cy}" r="30" fill="none" stroke="${color}" stroke-width="10"/>`, `<circle cx="${cx}" cy="${cy}" r="15"/>`);
	}
	if (logo) {
		const box = logoSize * 10;
		const at = (quiet + middle) * 10 + 5 - box / 2;
		parts.push(`<svg x="${at}" y="${at}" width="${box}" height="${box}" viewBox="0 0 400 400">${logo}</svg>`);
	}
	if (caption) {
		// As big as fits: about 0.55 of the font size per letter, in 90% of the width.
		const fontSize = Math.min(30, Math.floor(width * 0.9 / (caption.length * 0.55)));
		parts.push(`<text x="${width / 2}" y="${width + 16}" text-anchor="middle" font-family="Fraunces, Georgia, serif" font-size="${fontSize}" font-weight="700">${escape(caption)}</text>`);
	}
	return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}">` +
		`<rect width="${width}" height="${height}" fill="${background}"/><g fill="${color}">${parts.join("")}</g></svg>`;
}

function escape(text) {
	return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}
