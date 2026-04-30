// Tauri's WKWebView is missing ReadableStream async iteration on some versions.
// pdfjs uses `for await (const chunk of stream)` and `stream.values()` in its
// main↔worker IPC; without this polyfill PDFs fail with
// "undefined is not a function (near '...value of readableStream...')".
if (typeof ReadableStream !== "undefined") {
  const proto = ReadableStream.prototype as unknown as {
    values?: (opts?: { preventCancel?: boolean }) => AsyncIterableIterator<unknown>;
    [Symbol.asyncIterator]?: () => AsyncIterableIterator<unknown>;
  };

  if (!proto.values) {
    const iterator = function (
      this: ReadableStream,
      opts?: { preventCancel?: boolean },
    ) {
      const reader = this.getReader();
      const preventCancel = Boolean(opts?.preventCancel);
      const iter: AsyncIterableIterator<unknown> = {
        async next() {
          try {
            const result = await reader.read();
            if (result.done) reader.releaseLock();
            return result;
          } catch (error) {
            reader.releaseLock();
            throw error;
          }
        },
        async return(value?: unknown) {
          if (!preventCancel) {
            const cancelPromise = reader.cancel(value);
            reader.releaseLock();
            await cancelPromise;
          } else {
            reader.releaseLock();
          }
          return { done: true, value } as IteratorResult<unknown>;
        },
        [Symbol.asyncIterator]() {
          return iter;
        },
      };
      return iter;
    };

    proto.values = iterator as unknown as typeof proto.values;
    if (!proto[Symbol.asyncIterator]) {
      proto[Symbol.asyncIterator] =
        iterator as unknown as typeof proto[typeof Symbol.asyncIterator];
    }
  }
}

export {};
