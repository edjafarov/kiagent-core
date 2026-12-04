/** @jest-environment node */
import { sipsConverter } from '../sips';

// A 1x1 PNG.
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
  'base64',
);

it('there is no converter off macOS', () => {
  expect(sipsConverter('win32')).toBeUndefined();
  expect(sipsConverter('linux')).toBeUndefined();
});

const onMac = process.platform === 'darwin' ? describe : describe.skip;
onMac('macOS (needs /usr/bin/sips)', () => {
  it('an image comes back as a JPEG', async () => {
    const out = await sipsConverter('darwin')!(
      new Uint8Array(PNG),
      'image/png',
    );
    expect(out?.mime).toBe('image/jpeg');
    expect([...out!.bytes.slice(0, 3)]).toEqual([0xff, 0xd8, 0xff]);
  });
  it('bytes that are no image give null', async () => {
    expect(
      await sipsConverter('darwin')!(new Uint8Array([1, 2, 3]), 'image/heic'),
    ).toBeNull();
  });
});
