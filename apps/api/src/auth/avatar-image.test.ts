import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import { PROFILE_AVATAR_MAX_AXIS, PROFILE_AVATAR_MAX_OUTPUT_BYTES } from '@tricord/shared';
import { encodeAvatar } from './avatar-image.js';

const crop = { x: 0, y: 0, size: 16 };
const sample = () =>
  sharp({ create: { width: 32, height: 24, channels: 4, background: '#35ab36aa' } });

describe('canonical avatar codec', () => {
  it.each(['png', 'jpeg', 'webp'] as const)(
    'writes one bounded 256×256 WebP from %s',
    async (format) => {
      const input = await sample().toFormat(format).toBuffer();
      const avatar = await encodeAvatar(input, `image/${format}`, crop);
      expect(avatar.length).toBeLessThanOrEqual(PROFILE_AVATAR_MAX_OUTPUT_BYTES);
      const metadata = await sharp(avatar).metadata();
      expect(metadata).toMatchObject({ format: 'webp', width: 256, height: 256 });
      expect(metadata.exif).toBeUndefined();
      expect(metadata.icc).toBeUndefined();
      expect(metadata.pages).toBeUndefined();
    },
  );

  it('interprets crop coordinates in the EXIF-oriented JPEG', async () => {
    const source = Buffer.alloc(120 * 80 * 3);
    for (let y = 0; y < 80; y++) {
      for (let x = 0; x < 120; x++) {
        const offset = (y * 120 + x) * 3;
        source[offset + (x < 60 ? 0 : 2)] = 255;
      }
    }
    const jpeg = await sharp(source, { raw: { width: 120, height: 80, channels: 3 } })
      .withMetadata({ orientation: 6 })
      .jpeg()
      .toBuffer();
    const avatar = await encodeAvatar(jpeg, 'image/jpeg', { x: 5, y: 72, size: 40 });
    const pixels = await sharp(avatar).raw().toBuffer();
    expect(pixels[2]).toBeGreaterThan(200);
    expect(pixels[0]).toBeLessThan(40);
    expect((await sharp(avatar).metadata()).orientation).toBeUndefined();
  });

  it('rejects a mismatched MIME, truncated data, oversize dimensions and an out-of-bounds crop', async () => {
    const png = await sample().png().toBuffer();
    const large = await sample()
      .resize(PROFILE_AVATAR_MAX_AXIS + 1, 1)
      .png()
      .toBuffer();
    await expect(encodeAvatar(png, 'image/jpeg', crop)).rejects.toMatchObject({ statusCode: 400 });
    await expect(
      encodeAvatar(png.subarray(0, png.length - 2), 'image/png', crop),
    ).rejects.toMatchObject({ statusCode: 400 });
    await expect(encodeAvatar(large, 'image/png', crop)).rejects.toMatchObject({ statusCode: 400 });
    await expect(encodeAvatar(png, 'image/png', { ...crop, y: 20 })).rejects.toMatchObject({
      statusCode: 400,
    });
  });

  it('rejects APNG and animated WebP containers', async () => {
    const png = await sample().png().toBuffer();
    const animationControl = Buffer.from('000000086163544c0000000100000000b42de9a0', 'hex');
    const apng = Buffer.concat([png.subarray(0, 33), animationControl, png.subarray(33)]);
    const webp = await sample().webp().toBuffer();
    expect(webp.toString('ascii', 12, 16)).toBe('VP8X');
    webp[20] = webp[20]! | 0x02;
    await expect(encodeAvatar(apng, 'image/png', crop)).rejects.toMatchObject({ statusCode: 400 });
    await expect(encodeAvatar(webp, 'image/webp', crop)).rejects.toMatchObject({ statusCode: 400 });
  });
});
