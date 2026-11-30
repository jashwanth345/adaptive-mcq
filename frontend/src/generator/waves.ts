/** Drain each bounded wave before starting more work or reporting an error.
 * Already successful saves remain available when another item fails.
 */
export async function runWaves(
  indices: number[], width: number, run: (index: number) => Promise<void>,
  stopped: () => boolean, failed: (index: number) => void,
) {
  if (!Number.isInteger(width) || width < 1 || width > 3) throw new Error('Invalid batch concurrency');
  for (let start = 0; start < indices.length; start += width) {
    if (stopped()) return;
    const wave = indices.slice(start, start + width);
    const results = await Promise.allSettled(wave.map(run));
    const firstFailure = results.findIndex(result => result.status === 'rejected');
    if (firstFailure !== -1) {
      failed(wave[firstFailure]);
      throw (results[firstFailure] as PromiseRejectedResult).reason;
    }
  }
}
