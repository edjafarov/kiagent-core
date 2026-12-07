import * as composition from '../composition';
import { LOOKOUT_LIMITS } from '../lookouts';

describe('lookout limits', () => {
  it('live in shared/lookouts, which the product build does not replace', () => {
    expect(LOOKOUT_LIMITS).toEqual({ maxLive: 20 });
    // composition.ts is the product's file: core must not need a constant in it.
    expect('LOOKOUT_LIMITS' in composition).toBe(false);
  });
});
