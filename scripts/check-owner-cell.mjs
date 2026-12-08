// Says whether OWNER_CELL has the shape the Worker accepts, without printing the number.
// Run with: pass-env run -- node scripts/check-owner-cell.mjs

const value = (process.env.OWNER_CELL ?? "").trim();
const usable = /^\+[1-9]\d{6,14}$/.test(value);
const us = /^\+1\d{10}$/.test(value);
console.log(`set: ${value !== ""}`);
console.log(`length: ${value.length} (a US number is 12: "+1" and ten digits)`);
console.log(`starts with +: ${value.startsWith("+")}`);
console.log(`only digits after the +: ${/^\+?\d+$/.test(value)}`);
console.log(`usable by the Worker: ${usable}`);
console.log(`US number shape: ${us}`);
process.exit(usable && us ? 0 : 1);
