// The worker half of `hidden_pump.ts`: it only keeps time.
import { PUMP_MS } from './hidden_pump';

setInterval(() => (globalThis as unknown as Worker).postMessage(0), PUMP_MS);
