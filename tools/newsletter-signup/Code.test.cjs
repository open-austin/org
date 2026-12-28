const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

function load({ secret = "s3cret", fail, role = "MEMBER", missing } = {}) {
  const added = [], removed = [];
  const store = secret ? { NEWSLETTER_WEBHOOK_SECRET: secret } : {};
  const context = vm.createContext({
    console: { log() {} },
    PropertiesService: { getScriptProperties: () => ({ getProperty: k => store[k] || null, setProperty: (k, v) => { store[k] = v; } }) },
    Utilities: { getUuid: () => "uuid" },
    ContentService: { MimeType: { JSON: "json" }, createTextOutput: text => ({ setMimeType: () => JSON.parse(text) }) },
    CloudIdentityGroups: { Groups: {
      lookup: args => { assert.equal(args["groupKey.id"], "newsletter@open-austin.org"); return { name: "groups/1" }; },
      Memberships: {
        lookup: (group, args) => { if (missing) throw new Error(missing); return { name: group + '/memberships/' + args['memberKey.id'] }; },
        get: name => ({ name, roles: [{ name: 'MEMBER' }, ...(role === 'MEMBER' ? [] : [{ name: role }])] }),
        remove: name => { removed.push(name); },
        create: (member, group) => { if (fail) throw new Error(fail); added.push({ member: JSON.parse(JSON.stringify(member)), group }); } },
    } },
  });
  vm.runInContext(fs.readFileSync(path.join(__dirname, "Code.gs"), "utf8"), context);
  const post = body => context.doPost({ postData: { contents: typeof body === "string" ? body : JSON.stringify(body) } });
  const form = (choice, email = "Person@Example.org") => context.handleNewsletterForm({ response: { getItemResponses: () =>
    [["I want to:", choice], ["Email address:", email]].map(([title, value]) => ({ getItem: () => ({ getTitle: () => title }), getResponse: () => value })) } });
  return { added, removed, store, context, post, form };
}
const ok = { secret: "s3cret", newsletter: true, email: " Person@Example.org " };

test("adds an opted-in address as an ordinary member", () => {
  const app = load();
  assert.equal(app.post(ok).status, "added");
  assert.deepEqual(app.added, [{ group: "groups/1", member: { preferredMemberKey: { id: "person@example.org" }, roles: [{ name: "MEMBER" }] } }]);
});
test("accepts a checkbox sent as text", () => assert.equal(load().post({ ...ok, newsletter: "true" }).status, "added"));
test("adds nobody without the right secret", () => {
  const app = load();
  for (const body of [{ ...ok, secret: "wrong" }, { ...ok, secret: undefined }, "not json", "null"]) assert.equal(app.post(body).status, "rejected");
  assert.equal(app.added.length, 0);
});
test("adds nobody who left the box unticked", () => {
  const app = load();
  for (const newsletter of [false, "false", "", undefined]) assert.equal(app.post({ ...ok, newsletter }).status, "not requested");
  assert.equal(app.added.length, 0);
});
test("treats an existing subscriber as done", () => assert.equal(load({ fail: "Error 409: already exists" }).post(ok).status, "already subscribed"));
test("surfaces other failures", () => assert.throws(() => load({ fail: "403 permission denied" }).post(ok), /403/));
test("refuses a bad address and a missing secret", () => {
  assert.throws(() => load().post({ ...ok, email: "nope" }), /usable email/);
  assert.throws(() => load({ secret: null }).post(ok), /createNewsletterSecret/);
});
test("does not replace an existing secret", () => {
  assert.throws(() => load().context.createNewsletterSecret(), /already exists/);
  const fresh = load({ secret: null }); fresh.context.createNewsletterSecret();
  assert.equal(fresh.store.NEWSLETTER_WEBHOOK_SECRET, "uuiduuid");
});
test("the Google Form joins and unsubscribes people", () => {
  const app = load();
  app.form("Join"); app.form("Unsubscribe");
  assert.equal(app.added[0].member.preferredMemberKey.id, "person@example.org");
  assert.deepEqual(app.removed, ["groups/1/memberships/person@example.org"]);
});
test("the Google Form cannot remove an owner or manager", () => {
  for (const role of ["OWNER", "MANAGER"]) { const app = load({ role }); assert.throws(() => app.form("Unsubscribe"), /by hand/); assert.equal(app.removed.length, 0); }
});
test("unsubscribing someone who is not on the list is fine, but a permission error surfaces", () => {
  load({ missing: "404 not found" }).form("Unsubscribe");
  assert.throws(() => load({ missing: "403 permission denied" }).form("Unsubscribe"), /403/);
});
test("a changed form question is reported", () => assert.throws(() => load().form("Maybe"), /changed/));

const pick = choice => ({ secret: "s3cret", choice, email: "Person@Example.org" });
test("the newsletter form subscribes and unsubscribes people", () => {
  const app = load();
  assert.equal(app.post(pick("Subscribe")).status, "added");
  assert.equal(app.post(pick("Unsubscribe")).status, "removed");
  assert.equal(app.added.length, 1);
  assert.deepEqual(app.removed, ["groups/1/memberships/person@example.org"]);
});
test("Unsubscribe wins over a ticked newsletter box, and other choices do nothing", () => {
  const app = load();
  assert.equal(app.post({ ...ok, choice: "Unsubscribe" }).status, "removed");
  assert.equal(app.post(pick("Maybe")).status, "not requested");
  assert.equal(app.added.length, 0);
});
test("the newsletter form cannot remove anyone without the secret, or remove an owner or manager", () => {
  const app = load();
  assert.equal(app.post({ ...pick("Unsubscribe"), secret: "wrong" }).status, "rejected");
  assert.equal(app.removed.length, 0);
  for (const role of ["OWNER", "MANAGER"]) { const guarded = load({ role }); assert.throws(() => guarded.post(pick("Unsubscribe")), /by hand/); assert.equal(guarded.removed.length, 0); }
});
