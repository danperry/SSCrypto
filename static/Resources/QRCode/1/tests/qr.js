// Each test gets the QRCode version being tested: this one or a newer one.
// The expected grids were checked against another QR code library (python-qrcode)
// and are kept here as SHA-256 hashes, one for each of the 8 masks.
import assert from "node:assert/strict";

const Crypto = await Network.loadResource("Crypto", 1);
const asText = grid => grid.map(row => row.map(dark => (dark ? 1 : 0)).join("")).join("\n");

const expected = {
	// Version 5.
	"https://tree-of-life.example.org/node.html": ["UxRJ2HNEpn2+jWwISgDg2Ayg34BzGRaBLxQwAENm0tA=", "k6ms4IkiouJ9t1Mb1n6J1ddY0Noq2GZ45knfYUKi8EQ=", "RorBzpeVwgeCuNBVJj/Zmf0wgOJY7LfD1XxB0P3Z0jY=", "f4i8MnwF8OjSjMmlCgypeuVm+j5SUXOK9cVw0MRTonI=", "15ItDT+NSDMA2VSmepY9DsNPrKxqjYTt+GGvGjsWioA=", "3x1sj9dehrm9TFPzAghqx0FB9jUeY7fxqy8KgHS7bAg=", "whOmjGJVue7MC2GCgI/J6rjCtmmTwliZSv/X5EczoMQ=", "cHyQcpfnFjW1buFBcj6uONMs6HuVZawbD9zbY2A/BNI="],
	// Version 7, which also has version info.
	["x".repeat(60)]: ["WqjxHpCoyxaEjT6fvyTPhJwDVLsvn8VwwR7bpTK9JWw=", "TMZN3pN4bW7fgT9pvSL39ONvUO7gwxOwJhjDxanAII0=", "SfLEtKioBAVvq9GwdMiPLSCbkxc+K451oYHpCwkvxyE=", "4fGgzYP3p08RYrnW4BTZrRzs6b1rnVHBsglZhQyXtKw=", "diSv+zWv8V4E/wO44IJAGpaYFKmb5K+KRXtp1V0CEbs=", "6FOCvbEfmgqqTbvmPNLxWOKRn4tGpCrlQDT5UiHN2ng=", "A7IUn6ihbi0CzOeU0WBJgU9s2WPrHQv2josoW9iq9qw=", "gB9x07oMlq/S/xCwPJfL/JegxmTaG/LjUVJBvu7oX2g="]
};

export default {
	"each mask gives the standard grid": async QRCode => {
		for (const [text, hashes] of Object.entries(expected)) {
			for (let mask = 0; mask < 8; mask++) {
				assert.equal(await Crypto.hash(asText(QRCode.matrix(text, { mask }))), hashes[mask], `${text.slice(0, 20)}… mask ${mask}`);
			}
		}
	},

	"level Q and capital letters make smaller codes": async QRCode => {
		// Checked against python-qrcode too.
		assert.equal(await Crypto.hash(asText(QRCode.matrix("HTTP://203.0.113.45:8080/N", { level: "Q", mask: 2 }))), "ucCxqN7EVX0J74sigsvwiWWKA7en0VMD7DSPxIIr/ys=");
		assert.equal(QRCode.matrix("HTTP://203.0.113.45:8080/N", { level: "Q" }).length, 25);
		assert.equal(QRCode.matrix("HTTP://203.0.113.45:8080/N").length, 29);
		assert.equal(QRCode.matrix("http://203.0.113.45:8080/n", { level: "Q" }).length, 29);
	},

	"picks the smallest size, and one of the 8 masks": async QRCode => {
		assert.equal(QRCode.matrix("hi").length, 21);
		const grid = QRCode.matrix("https://tree-of-life.example.org/node.html");
		assert.equal(grid.length, 37);
		assert.ok(expected["https://tree-of-life.example.org/node.html"].includes(await Crypto.hash(asText(grid))));
		assert.throws(() => QRCode.matrix("x".repeat(120)), /Too long/);
		assert.equal(QRCode.matrix("x".repeat(120), { level: "Q" }).length, 53);
	},

	"svg draws round dots, the logo and the caption": QRCode => {
		const picture = QRCode.svg("hi", { color: "#1d3a2c", logo: "<circle r='1'/>", caption: "Scan <me>" });
		assert.match(picture, /^<svg xmlns="http:\/\/www.w3.org\/2000\/svg"/);
		assert.match(picture, /<g fill="#1d3a2c"><circle /);
		assert.doesNotMatch(picture, /<rect [^>]*fill="#1d3a2c"/);
		assert.match(picture, /viewBox="0 0 400 400"><circle r='1'\/><\/svg>/);
		assert.match(picture, />Scan &lt;me&gt;<\/text>/);
	}
};
