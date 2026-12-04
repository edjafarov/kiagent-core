import type { Store } from '@shared/contracts';
import type { Invokes } from '@shared/ipc';

/** What Settings → Local processing reads when it opens: the processed list,
 *  and the two counts beside it. A count that fails is left out; the status
 *  line the pane already had does not depend on it. */
export async function localProcessingStats(
  store: Pick<
    Store,
    'extractionStats' | 'describeWaitingCount' | 'pdfsWithoutText'
  >,
  modelOn: boolean,
): Promise<Invokes['inference:stats']['res']> {
  const [stats, waiting, noTextPdfs] = await Promise.all([
    store.extractionStats(),
    store.describeWaitingCount().catch(() => undefined),
    store.pdfsWithoutText().catch(() => undefined),
  ]);
  return {
    ...stats,
    ...(waiting !== undefined ? { describe: { waiting, modelOn } } : {}),
    ...(noTextPdfs ? { noTextPdfs } : {}),
  };
}
