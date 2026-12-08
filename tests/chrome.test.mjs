import test from "node:test";
import assert from "node:assert/strict";
import { ChromeClient } from "../packages/chrome-server/dist/chrome-client.js";

function page(id, url, visible = false) {
  return { url: () => url, title: async () => `Tab ${id}`, evaluate: async () => visible, createCDPSession: async () => ({ send: async () => ({ targetInfo: { targetId: id } }), detach: async () => {} }) };
}
function clientWith(pages) {
  const client = new ChromeClient({ host: "127.0.0.1", port: 1 });
  client.getBrowser = async () => ({ pages: async () => pages });
  return client;
}

test("listed tab IDs and indices select the same page", async () => {
  const pages = [page("stable-a", "https://example.com/a"), page("stable-b", "https://example.com/b")];
  const client = clientWith(pages);
  const tabs = await client.listTabs();
  for (const tab of tabs) {
    assert.equal(await client.getPage(tab.id), pages[tab.index]);
    assert.equal(await client.getPage(tab.index), pages[tab.index]);
  }
});

test("numeric target IDs take precedence over tab indices", async () => {
  const pages = [page("123456", "https://example.com")];
  assert.equal(await clientWith(pages).getPage("123456"), pages[0]);
});

test("unknown, ambiguous and out-of-range tab identifiers fail safely", async () => {
  const client = clientWith([page("a", "https://example.com/a"), page("b", "https://example.com/b")]);
  for (const id of ["missing", "example.com", "9", -1, 0.5]) await assert.rejects(client.getPage(id));
});

test("default page selection identifies the visible tab or asks for an ID", async () => {
  const pages = [page("a", "https://example.com/a", true), page("b", "https://example.com/b")];
  assert.equal(await clientWith(pages).getPage(), pages[0]);
  await assert.rejects(clientWith([pages[0], page("c", "https://example.com/c", true)]).getPage(), /active tab/);
  await assert.rejects(clientWith([]).getPage(), /No browser tabs/);
});

test("hidden selector wait never also requests visibility", async () => {
  let options;
  const client = clientWith([]);
  client.getPage = async () => ({ waitForSelector: async (_, value) => { options = value; } });
  await client.waitForSelector(".modal", { hidden: true });
  assert.equal(options.hidden, true);
  assert.equal(options.visible, false);
});

test("keyboard modifiers are released when a key press fails", async () => {
  const events = [];
  const client = clientWith([]);
  client.getPage = async () => ({ keyboard: { down: async key => events.push(`down:${key}`), up: async key => events.push(`up:${key}`), press: async () => { throw new Error("Key failed"); } } });
  await assert.rejects(client.pressKey("BadKey", { modifiers: ["Control", "Shift"] }), /Key failed/);
  assert.deepEqual(events, ["down:Control", "down:Shift", "up:Shift", "up:Control"]);
});
