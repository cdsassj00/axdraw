import test from "node:test";
import assert from "node:assert/strict";
import { lib, throwsCode } from "./load.mjs";

const SITE = "https://axdraw.org";
const KEY = "AAAAAAAAAAAAAAAAAAAAAA";
const parse = (value, want) => lib.parseSceneLink(value, SITE, want);

test("the app's own links are accepted", () => {
  assert.equal(parse(`${SITE}/#room=0123456789abcdef01234567,${KEY}`).kind, "room");
  assert.equal(parse(` ${SITE}/#share=lJIp51rb2m,${KEY} `).kind, "share");
  assert.equal(parse(`https://www.axdraw.org/#share=lJIp51rb2m,${KEY}`).id, "lJIp51rb2m");
});

test("links to anywhere else are refused, whatever they look like", () => {
  for (const url of [
    `https://evil.example/#room=0123456789abcdef,${KEY}`,
    `https://axdraw.org.evil.example/#room=0123456789abcdef,${KEY}`,
    `https://axdraw.org@evil.example/#room=0123456789abcdef,${KEY}`,
    `https://user:pass@axdraw.org/#room=0123456789abcdef,${KEY}`,
    `http://axdraw.org/#room=0123456789abcdef,${KEY}`,
    `https://axdraw.org:8443/#room=0123456789abcdef,${KEY}`,
    `http://169.254.169.254/#room=0123456789abcdef,${KEY}`,
    `http://localhost/#room=0123456789abcdef,${KEY}`,
    `https://axdraw.org/api/leads#room=0123456789abcdef,${KEY}`,
    `file:///etc/passwd#room=0123456789abcdef,${KEY}`,
  ]) throwsCode(assert, () => parse(url), "LINK_NOT_ALLOWED");
});

test("damaged links are refused with a way forward", () => {
  for (const url of ["", "hello", `${SITE}/`, `${SITE}/#room=0123456789abcdef`, `${SITE}/#room=../../api,${KEY}`, `${SITE}/#room=0123456789abcdef,short`, `${SITE}/#room=0123456789abcdef,${KEY}AAAA`]) {
    throwsCode(assert, () => parse(url), "INVALID_LINK");
  }
});

test("account, class and join links stay out of reach", () => {
  for (const hash of ["#join=123456", "#cloud=abc,def", "#board=abc,def"]) throwsCode(assert, () => parse(`${SITE}/${hash}`), "LINK_NOT_ALLOWED");
});

test("a share link where a live one is needed is explained", () => {
  assert.throws(() => parse(`${SITE}/#share=lJIp51rb2m,${KEY}`, "room"), /axdraw_copy_drawing/);
});

test("the key never shows up in an error", () => {
  for (const url of [`https://evil.example/#room=0123456789abcdef,${KEY}`, `${SITE}/#room=0123456789abcdef,${KEY}AAAA`]) {
    try {
      parse(url);
      assert.fail("should be refused");
    } catch (error) {
      assert.ok(!error.message.includes(KEY));
    }
  }
});
