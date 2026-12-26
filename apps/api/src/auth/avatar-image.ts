import sharp, { type Metadata } from 'sharp';
import {
  PROFILE_AVATAR_MAX_AXIS,
  PROFILE_AVATAR_MAX_OUTPUT_BYTES,
  PROFILE_AVATAR_MAX_PIXELS,
  PROFILE_AVATAR_SIZE,
  type ProfileAvatarCrop,
} from '@tricord/shared';
import { HttpError } from './validation.js';

const pngSignature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
const jpegSignature = Buffer.from([255, 216, 255]);
const invalidImage = () => new HttpError(400, 'Choose a valid static PNG, JPEG or WebP image.');

function staticPng(source: Buffer) {
  let offset = pngSignature.length;
  while (offset + 12 <= source.length) {
    const length = source.readUInt32BE(offset);
    const chunk = source.toString('ascii', offset + 4, offset + 8);
    offset += 12 + length;
    if (offset > source.length || chunk === 'acTL' || chunk === 'fcTL' || chunk === 'fdAT')
      return false;
    if (chunk === 'IEND') return length === 0 && offset === source.length;
  }
  return false;
}

function staticWebp(source: Buffer) {
  if (source.length < 20 || source.readUInt32LE(4) !== source.length - 8) return false;
  let offset = 12;
  while (offset + 8 <= source.length) {
    const chunk = source.toString('ascii', offset, offset + 4);
    const length = source.readUInt32LE(offset + 4);
    if (
      chunk === 'ANIM' ||
      chunk === 'ANMF' ||
      (chunk === 'VP8X' && length > 0 && (source[offset + 8]! & 0x02) !== 0)
    )
      return false;
    offset += 8 + length + (length % 2);
  }
  return offset === source.length;
}

function imageFormat(source: Buffer, mime: string) {
  if (mime === 'image/jpeg' && source.subarray(0, 3).equals(jpegSignature)) return 'jpeg';
  if (
    mime === 'image/png' &&
    source.subarray(0, pngSignature.length).equals(pngSignature) &&
    staticPng(source)
  )
    return 'png';
  if (
    mime === 'image/webp' &&
    source.toString('ascii', 0, 4) === 'RIFF' &&
    source.toString('ascii', 8, 12) === 'WEBP' &&
    staticWebp(source)
  )
    return 'webp';
  throw invalidImage();
}

function checkCrop(metadata: Metadata, crop: ProfileAvatarCrop) {
  const { width, height } = metadata.autoOrient;
  if (
    width > PROFILE_AVATAR_MAX_AXIS ||
    height > PROFILE_AVATAR_MAX_AXIS ||
    width * height > PROFILE_AVATAR_MAX_PIXELS
  )
    throw new HttpError(400, 'The image dimensions are too large.');
  if (crop.x + crop.size > width || crop.y + crop.size > height)
    throw new HttpError(400, 'The crop must fit inside the image.');
}

export async function encodeAvatar(source: Buffer, mime: string, crop: ProfileAvatarCrop) {
  const format = imageFormat(source, mime);
  try {
    const image = sharp(source, { failOn: 'warning', limitInputPixels: PROFILE_AVATAR_MAX_PIXELS });
    const metadata = await image.metadata();
    if (metadata.format !== format || (metadata.pages ?? 1) > 1) throw invalidImage();
    checkCrop(metadata, crop);
    const webp = await image
      .autoOrient()
      .extract({ left: crop.x, top: crop.y, width: crop.size, height: crop.size })
      .resize(PROFILE_AVATAR_SIZE, PROFILE_AVATAR_SIZE)
      .webp({ quality: 82, effort: 3 })
      .timeout({ seconds: 6 })
      .toBuffer();
    if (webp.length > PROFILE_AVATAR_MAX_OUTPUT_BYTES)
      throw new HttpError(400, 'The processed avatar is too large.');
    return webp;
  } catch (error) {
    if (error instanceof HttpError) throw error;
    throw invalidImage();
  }
}
