/**
 * Give the event loop one turn between slices of parsing. `setTimeout(0)` waits at least 1 ms in Node
 * and 4 ms once nested in browsers, so a parse that yields every 16 ms would sit idle 6-25% of the
 * time. These macrotasks run as soon as pending I/O, timers and rendering had their chance.
 */
const immediate = (globalThis as { setImmediate?: (callback: () => void) => unknown }).setImmediate;
let channel: MessageChannel | undefined;
const waiting: (() => void)[] = [];

export const yieldToEventLoop = (): Promise<void> =>
	new Promise<void>(resolve => {
		if (typeof immediate === 'function') {
			immediate(resolve);
			return;
		}
		if (typeof MessageChannel !== 'function') {
			setTimeout(resolve, 0);
			return;
		}
		if (!channel) {
			channel = new MessageChannel();
			channel.port1.onmessage = () => waiting.shift()?.();
		}
		waiting.push(resolve);
		channel.port2.postMessage(0);
	});
