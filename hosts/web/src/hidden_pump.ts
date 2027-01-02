// A clock for hidden pages. Their frames stop and their own timers are throttled, but a dedicated
// worker's are not, and its messages arrive at once.

export const PUMP_MS = 50;

export type PumpDocument = Pick<Document, 'hidden' | 'addEventListener' | 'removeEventListener'>;
export type PumpWorker = Pick<Worker, 'terminate'> & { onmessage: ((ev: MessageEvent) => void) | null };

/** Calls `pump` every `PUMP_MS` for as long as `doc` is hidden. Returns a function that ends that. */
export function pumpWhileHidden(
  doc: PumpDocument,
  pump: () => void,
  createWorker: () => PumpWorker = () =>
    new Worker(new URL('./hidden_pump_worker.ts', import.meta.url), { type: 'module' }),
): () => void {
  let worker: PumpWorker | null = null;
  const sync = (): void => {
    if (doc.hidden && !worker) {
      worker = createWorker();
      worker.onmessage = () => {
        if (doc.hidden) pump();
      };
    } else if (!doc.hidden && worker) {
      worker.terminate();
      worker = null;
    }
  };
  doc.addEventListener('visibilitychange', sync);
  sync();
  return () => {
    doc.removeEventListener('visibilitychange', sync);
    worker?.terminate();
    worker = null;
  };
}
