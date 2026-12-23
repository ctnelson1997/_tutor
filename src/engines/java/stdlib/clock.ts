/**
 * The program's clocks: the browser's, moved ahead by what the program has
 * slept (#118), since `Thread.sleep(1000)` doesn't wait.
 */

import type { StdlibContext } from './context';

/** Milliseconds since 1970: System.currentTimeMillis(), Instant.now(), LocalDate.now(). */
export const currentMillis = (ctx: Pick<StdlibContext, 'slept'>) => Date.now() + (ctx.slept ?? 0);

/** System.nanoTime(), which never goes backwards (#133). */
export const nanoTime = (ctx: Pick<StdlibContext, 'slept'>) => BigInt(Math.round((performance.now() + (ctx.slept ?? 0)) * 1e6));
