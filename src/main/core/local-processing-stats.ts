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

/** The one "waiting" number of the sidebar row and the Local AI sheet:
 *  scans and images recognition has still to read, plus the pictures and
 *  pages a vision model has still to describe. Descriptions count only while
 *  a model is on or coming; with none they wait for the user, not in a queue. */
export async function localWaitingCount(
  store: Pick<Store, 'visualWaitingCount' | 'describeWaitingCount'>,
  visionConsumer: string,
  modelOn: boolean,
): Promise<number> {
  const [scans, descriptions] = await Promise.all([
    store.visualWaitingCount(visionConsumer),
    modelOn ? store.describeWaitingCount() : 0,
  ]);
  return scans + descriptions;
}
