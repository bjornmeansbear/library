// @ts-nocheck: shared by the Node scripts and the /scan Worker
// ISBN check digits, and converting between ISBN-10 and ISBN-13. No Node
// APIs here, so it runs in the Worker too.

export function valid13(s) {
	if (!/^97[89]\d{10}$/.test(s)) return false;
	let t = 0;
	for (let i = 0; i < 13; i++) t += Number(s[i]) * (i % 2 ? 3 : 1);
	return t % 10 === 0;
}
export function valid10(s) {
	if (!/^\d{9}[\dX]$/.test(s)) return false;
	let t = 0;
	for (let i = 0; i < 10; i++) t += (s[i] === 'X' ? 10 : Number(s[i])) * (10 - i);
	return t % 11 === 0;
}
export function to13(s10) {
	const c = '978' + s10.slice(0, 9);
	let t = 0;
	for (let i = 0; i < 12; i++) t += Number(c[i]) * (i % 2 ? 3 : 1);
	return c + ((10 - (t % 10)) % 10);
}
// Only a 978 ISBN-13 has an ISBN-10; null for 979.
export function to10(s13) {
	if (!s13.startsWith('978')) return null;
	const c = s13.slice(3, 12);
	let t = 0;
	for (let i = 0; i < 9; i++) t += Number(c[i]) * (10 - i);
	const d = (11 - (t % 11)) % 11;
	return c + (d === 10 ? 'X' : d);
}

// Whatever was typed or scanned → a checked ISBN-13, or null. Nine
// characters are an SBN, the Standard Book Number on books from before
// about 1974: the same as the ISBN-10 without its leading 0.
export function isbn13(input) {
	const s = String(input ?? '').toUpperCase().replace(/[^\dX]/g, '');
	if (valid13(s)) return s;
	if (valid10(s)) return to13(s);
	if (s.length === 9 && valid10('0' + s)) return to13('0' + s);
	return null;
}
