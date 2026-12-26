import assert from 'node:assert/strict';
import type { WebContents } from 'electron';

// Renderer functions are self-contained fixtures. Pass values through CDP's argument list.
export async function callSmokeBrowserFunction<Args extends string[], Result>(
  contents: WebContents,
  fn: (this: Document, ...args: Args) => Result | Promise<Result>,
  args: Args,
  userGesture = false,
): Promise<Result> {
  const debuggerSession = contents.debugger;
  debuggerSession.attach();
  try {
    const {
      result: { objectId },
    } = (await debuggerSession.sendCommand('Runtime.evaluate', {
      expression: 'document',
    })) as { result: { objectId?: string } };
    assert.ok(objectId, 'Smoke-test document is unavailable.');
    const result = (await debuggerSession.sendCommand('Runtime.callFunctionOn', {
      objectId,
      functionDeclaration: fn.toString(),
      arguments: args.map((value) => ({ value })),
      returnByValue: true,
      awaitPromise: true,
      userGesture,
    })) as { result: { value: Result }; exceptionDetails?: unknown };
    assert.ok(!result.exceptionDetails, `Smoke renderer function ${fn.name} failed.`);
    return result.result.value;
  } finally {
    if (!contents.isDestroyed() && debuggerSession.isAttached()) debuggerSession.detach();
  }
}
