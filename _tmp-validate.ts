import { isValidProfileImageValue } from "./src/validators/profile.ts";
const png = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
const sigOnly = "data:image/png;base64," + Buffer.from([0x89,0x50,0x4e,0x47,0x0d,0x0a,0x1a,0x0a]).toString("base64");
const badJpeg = "data:image/jpeg;base64," + Buffer.from([0xff,0xd8,0xff,0xe0,0x00,0x10]).toString("base64");
const badWebp = "data:image/webp;base64," + Buffer.from("RIFF\x24\x00\x00\x00WEBPVP8 ").toString("base64");
console.log("onePixelPng:", isValidProfileImageValue(png), "len", Buffer.from(png.split(",")[1], "base64").length);
console.log("sigOnly:", isValidProfileImageValue(sigOnly));
console.log("badJpeg:", isValidProfileImageValue(badJpeg));
console.log("badWebp:", isValidProfileImageValue(badWebp));
