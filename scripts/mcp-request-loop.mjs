import { access } from "node:fs/promises";

// A cooperative stop never aborts callTool. The durable result is written before
// the stop checkpoint, and no subsequent request is submitted.
export function createStopController({ stopFile, signals = process, onStopRequested = () => {} } = {}) {
  let requested;
  const requestStop = reason => {
    if (!requested) {
      requested = { reason, requestedAt: new Date().toISOString() };
      onStopRequested(requested);
    }
  };
  const listeners = ["SIGINT", "SIGTERM"].map(signal => {
    const handler = () => requestStop(signal);
    signals.on(signal, handler);
    return [signal, handler];
  });
  return {
    async poll() {
      if (!requested && stopFile) {
        try { await access(stopFile); requestStop("stop-file"); }
        catch (error) { if (error.code !== "ENOENT") throw error; }
      }
      return requested;
    },
    dispose() { for (const [signal, handler] of listeners) signals.off(signal, handler); }
  };
}

export async function runMcpRequests({ requests, callTool, output, stop, onProgress = () => {} }) {
  let completedRequests = 0;
  const persist = async record => {
    await output.write(JSON.stringify({ ...record, time: new Date().toISOString() }) + "\n");
    await output.sync();
  };
  const checkpointStop = async (nextIndex, extra = {}) => {
    const requested = await stop.poll();
    if (!requested) return undefined;
    const record = { kind: "stopped", ...requested, completedRequests, nextIndex, totalRequests: requests.length, ...extra };
    await persist(record);
    return { status: "stopped", ...record };
  };
  for (let index = 0; index < requests.length; index++) {
    const stopped = await checkpointStop(index);
    if (stopped) return stopped;
    const request = requests[index];
    if (typeof request?.name !== "string" || !request.name.startsWith("tally_")) throw new Error("Only native Tally MCP tools are supported");
    await persist({ kind: "started", index, name: request.name });
    // A signal or stop file may arrive while the 'started' record is fsyncing.
    const stoppedBeforeSubmit = await checkpointStop(index, { notSubmittedIndex: index });
    if (stoppedBeforeSubmit) return stoppedBeforeSubmit;
    let result;
    try { result = await callTool(request); }
    catch (error) {
      // Transport errors can hide an accepted import. Never retry automatically.
      await persist({ kind: "request-error", index, retrySafe: false, error: error instanceof Error ? error.message : String(error) });
      const stoppedAfterError = await checkpointStop(index, { uncertainRequestIndex: index });
      return { ...stoppedAfterError, status: "failed", completedRequests, nextIndex: index, uncertainRequestIndex: index, retrySafe: false };
    }
    await persist({ kind: "result", index, result });
    completedRequests++;
    const data = result.content?.find(c => c.type === "text")?.text;
    let parsed;
    try { parsed = JSON.parse(data); } catch { /* Tool errors may be plain text. */ }
    onProgress({ index, totalRequests: requests.length, name: request.name, isError: result.isError || false, success: parsed?.success, dryRun: parsed?.dryRun, count: parsed?.count, countVerified: parsed?.countVerified, verifiedTotal: parsed?.verifiedTotal, balanceMatches: parsed?.balanceMatches, timingsMs: parsed?.timingsMs, error: result.isError ? data : undefined });
    if (result.isError || parsed?.success === false) {
      const stoppedAfterFailure = await checkpointStop(index + 1, { failedRequestIndex: index });
      return { ...stoppedAfterFailure, status: "failed", completedRequests, nextIndex: index + 1, failedRequestIndex: index, retrySafe: false };
    }
  }
  return await checkpointStop(requests.length) ?? { status: "completed", completedRequests, nextIndex: requests.length };
}
