import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createStopController, runMcpRequests } from "../scripts/mcp-request-loop.mjs";

const requests = [{ name: "tally_alter_voucher", arguments: { index: 0 } }, { name: "tally_alter_voucher", arguments: { index: 1 } }];
const success = { content: [{ type: "text", text: JSON.stringify({ success: true, countVerified: 100 }) }] };
function journal(onSync = () => {}) {
  const records = [], durable = [];
  return {
    records, durable,
    async write(line) { records.push(JSON.parse(line)); },
    async sync() { durable.push(structuredClone(records.at(-1))); await onSync(records.at(-1)); }
  };
}
function deferred() {
  let resolve;
  const promise = new Promise(r => { resolve = r; });
  return { promise, resolve };
}
function controller(t, options = {}) {
  const signals = new EventEmitter();
  const stop = createStopController({ signals, ...options });
  t.after(() => stop.dispose());
  return { stop, signals };
}

test("SIGINT waits for the in-flight result to be fsynced and submits no next request", async t => {
  const { stop, signals } = controller(t);
  const entered = deferred(), finish = deferred(), output = journal();
  let calls = 0, settled = false;
  const running = runMcpRequests({ requests, output, stop, callTool: async () => { calls++; entered.resolve(); return finish.promise; } });
  running.then(() => { settled = true; });
  await entered.promise;
  signals.emit("SIGINT");
  signals.emit("SIGINT");
  await Promise.resolve();
  assert.equal(settled, false);
  assert.deepEqual(output.durable.map(r => r.kind), ["started"]);
  finish.resolve(success);
  const outcome = await running;
  assert.equal(calls, 1);
  assert.equal(outcome.status, "stopped");
  assert.equal(outcome.reason, "SIGINT");
  assert.equal(outcome.completedRequests, 1);
  assert.equal(outcome.nextIndex, 1);
  assert.deepEqual(output.durable.map(r => r.kind), ["started", "result", "stopped"]);
  assert.deepEqual(output.durable[1].result, success);
});

test("a stop during the started checkpoint is recorded as never submitted", async t => {
  const { stop, signals } = controller(t);
  const output = journal(record => { if (record.kind === "started") signals.emit("SIGTERM"); });
  const outcome = await runMcpRequests({ requests, output, stop, callTool: () => assert.fail("Stopped request must not be submitted") });
  assert.equal(outcome.status, "stopped");
  assert.equal(outcome.reason, "SIGTERM");
  assert.equal(outcome.notSubmittedIndex, 0);
  assert.equal(outcome.completedRequests, 0);
  assert.deepEqual(output.durable.map(r => r.kind), ["started", "stopped"]);
});

test("an existing stop file prevents all requests; creating it in-flight drains one request", async t => {
  const directory = await mkdtemp(join(tmpdir(), "mcp-stop-test-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  for (const preexisting of [true, false]) {
    const stopFile = join(directory, preexisting ? "already.stop" : "later.stop");
    if (preexisting) await writeFile(stopFile, "stop");
    const { stop } = controller(t, { stopFile });
    const output = journal();
    let calls = 0;
    const outcome = await runMcpRequests({ requests, output, stop, callTool: async () => { calls++; await writeFile(stopFile, "stop"); return success; } });
    assert.equal(outcome.status, "stopped");
    assert.equal(outcome.reason, "stop-file");
    assert.equal(calls, preexisting ? 0 : 1);
    assert.deepEqual(output.durable.map(r => r.kind), preexisting ? ["stopped"] : ["started", "result", "stopped"]);
  }
});

test("transport failure during a stop preserves uncertainty and never retries", async t => {
  const { stop, signals } = controller(t);
  const output = journal();
  let calls = 0;
  const outcome = await runMcpRequests({ requests, output, stop, callTool: async () => { calls++; signals.emit("SIGTERM"); throw new Error("lost response"); } });
  assert.equal(calls, 1);
  assert.equal(outcome.status, "failed");
  assert.equal(outcome.uncertainRequestIndex, 0);
  assert.equal(outcome.retrySafe, false);
  assert.deepEqual(output.durable.map(r => r.kind), ["started", "request-error", "stopped"]);
  assert.equal(output.durable[1].error, "lost response");
  assert.equal(output.durable[2].uncertainRequestIndex, 0);
});

test("completed sequences and explicit tool failures retain sequential checkpoint behavior", async t => {
  for (const toolFailure of [false, true]) {
    const { stop } = controller(t);
    const output = journal();
    let calls = 0;
    const failed = { content: [{ type: "text", text: JSON.stringify({ success: false, retrySafe: false }) }] };
    const outcome = await runMcpRequests({ requests, output, stop, callTool: async () => {
      if (calls) assert.equal(output.durable.at(-2)?.kind, "result");
      calls++;
      return toolFailure ? failed : success;
    } });
    assert.equal(outcome.status, toolFailure ? "failed" : "completed");
    assert.equal(calls, toolFailure ? 1 : 2);
    assert.equal(output.durable.at(-1).kind, "result");
  }
});

test("disposing a stop controller removes its signal handlers", t => {
  const { stop, signals } = controller(t);
  assert.equal(signals.listenerCount("SIGINT"), 1);
  assert.equal(signals.listenerCount("SIGTERM"), 1);
  stop.dispose();
  assert.equal(signals.listenerCount("SIGINT"), 0);
  assert.equal(signals.listenerCount("SIGTERM"), 0);
});
