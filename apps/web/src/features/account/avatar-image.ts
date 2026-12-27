import {
  PROFILE_AVATAR_MAX_AXIS,
  PROFILE_AVATAR_MAX_FILE_BYTES,
  PROFILE_AVATAR_MAX_PIXELS,
  type ProfileAvatarEdit,
} from '@tricord/shared';

export type AvatarCrop = Extract<ProfileAvatarEdit, { action: 'replace' }>['crop'];
type Dimensions = { width: number; height: number };
type ExifChunk = { start: number; end: number; orientation: number };
type ImageHeader = Dimensions & { exif?: ExifChunk };
type OrientedBitmap = Dimensions & { bitmap: ImageBitmap; orientation: number };
export type AvatarImage = OrientedBitmap & { file: File; source: string };

function exifOrientation(bytes: DataView, offset: number, end: number) {
  if (
    offset + 6 <= end &&
    bytes.getUint32(offset) === 0x45786966 &&
    bytes.getUint16(offset + 4) === 0
  ) {
    offset += 6; // WebP may prefix the TIFF data with Exif and two zero bytes.
  }
  if (offset + 8 > end) return 1;
  const order = bytes.getUint16(offset);
  if (order !== 0x4949 && order !== 0x4d4d) return 1;
  const little = order === 0x4949;
  if (bytes.getUint16(offset + 2, little) !== 42) return 1;
  const directory = offset + bytes.getUint32(offset + 4, little);
  if (directory + 2 > end) return 1;
  const count = bytes.getUint16(directory, little);
  for (let i = 0; i < count; i++) {
    const entry = directory + 2 + 12 * i;
    if (entry + 12 > end) break;
    if (
      bytes.getUint16(entry, little) !== 0x0112 ||
      bytes.getUint16(entry + 2, little) !== 3 ||
      bytes.getUint32(entry + 4, little) !== 1
    )
      continue;
    const value = bytes.getUint16(entry + 8, little);
    return value >= 1 && value <= 8 ? value : 1;
  }
  return 1;
}

function pngDimensions(bytes: DataView): ImageHeader | undefined {
  if (
    bytes.byteLength < 33 ||
    bytes.getUint32(0) !== 0x89504e47 ||
    bytes.getUint32(4) !== 0x0d0a1a0a ||
    bytes.getUint32(8) !== 13 ||
    bytes.getUint32(12) !== 0x49484452
  )
    return;
  let exif: ExifChunk | undefined;
  for (let offset = 8; offset + 12 <= bytes.byteLength;) {
    const start = offset;
    const length = bytes.getUint32(offset);
    const kind = bytes.getUint32(offset + 4);
    offset += 12 + length;
    // acTL, fcTL and fdAT identify APNG animation chunks.
    if (
      offset > bytes.byteLength ||
      kind === 0x6163544c ||
      kind === 0x6663544c ||
      kind === 0x66644154
    )
      return;
    if (kind === 0x65584966) {
      if (exif) return;
      exif = { start, end: offset, orientation: exifOrientation(bytes, start + 8, offset - 4) };
    }
    if (kind === 0x49454e44) {
      if (length !== 0 || offset !== bytes.byteLength) return;
      return { width: bytes.getUint32(16), height: bytes.getUint32(20), exif };
    }
  }
}

function jpegDimensions(bytes: DataView): Dimensions | undefined {
  if (bytes.byteLength < 4 || bytes.getUint16(0) !== 0xffd8) return;
  for (let offset = 2; offset + 3 < bytes.byteLength;) {
    if (bytes.getUint8(offset++) !== 0xff) return;
    while (offset < bytes.byteLength && bytes.getUint8(offset) === 0xff) offset++;
    if (offset + 2 >= bytes.byteLength) return;
    const marker = bytes.getUint8(offset++);
    if (marker === 0xda || marker === 0xd9) return;
    const length = bytes.getUint16(offset);
    if (length < 2 || offset + length > bytes.byteLength) return;
    // SOF markers carry the frame size. Exclude DHT, JPG and DAC in the same range.
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker) && length >= 8)
      return { height: bytes.getUint16(offset + 3), width: bytes.getUint16(offset + 5) };
    offset += length;
  }
}

function webpDimensions(bytes: DataView): ImageHeader | undefined {
  if (
    bytes.byteLength < 25 ||
    bytes.getUint32(0) !== 0x52494646 ||
    bytes.getUint32(4, true) !== bytes.byteLength - 8 ||
    bytes.getUint32(8) !== 0x57454250
  )
    return;
  let offset = 12;
  let exif: ExifChunk | undefined;
  while (offset + 8 <= bytes.byteLength) {
    const start = offset;
    const kind = bytes.getUint32(offset);
    if (kind === 0x414e494d || kind === 0x414e4d46) return; // ANIM, ANMF
    const length = bytes.getUint32(offset + 4, true);
    offset += 8 + length + (length % 2);
    if (offset > bytes.byteLength) return;
    if (kind === 0x45584946) {
      if (exif) return;
      exif = {
        start,
        end: offset,
        orientation: exifOrientation(bytes, start + 8, start + 8 + length),
      };
    }
  }
  if (offset !== bytes.byteLength) return;
  const length = bytes.getUint32(16, true);
  if (length + 20 > bytes.byteLength) return;
  switch (bytes.getUint32(12)) {
    case 0x56503858: // VP8X
      if (length !== 10 || (bytes.getUint8(20) & 2) !== 0) return;
      return {
        width: 1 + bytes.getUint16(24, true) + bytes.getUint8(26) * 0x10000,
        height: 1 + bytes.getUint16(27, true) + bytes.getUint8(29) * 0x10000,
        exif,
      };
    case 0x5650384c: {
      // VP8L
      if (length < 5 || bytes.getUint8(20) !== 0x2f) return;
      const size = bytes.getUint32(21, true);
      return { width: 1 + (size & 0x3fff), height: 1 + ((size >>> 14) & 0x3fff), exif };
    }
    case 0x56503820: // VP8
      if (length < 10 || bytes.getUint8(23) !== 0x9d || bytes.getUint16(24) !== 0x012a) return;
      return {
        width: bytes.getUint16(26, true) & 0x3fff,
        height: bytes.getUint16(28, true) & 0x3fff,
        exif,
      };
  }
}

function checkDimensions({ width, height }: Dimensions) {
  if (
    width < 1 ||
    height < 1 ||
    width > PROFILE_AVATAR_MAX_AXIS ||
    height > PROFILE_AVATAR_MAX_AXIS ||
    width * height > PROFILE_AVATAR_MAX_PIXELS
  )
    throw new Error(
      `Choose an image up to 16 megapixels and ${PROFILE_AVATAR_MAX_AXIS} pixels on each side.`,
    );
}

function previewPixels(file: File, bytes: DataView, exif: ExifChunk | undefined) {
  if (!exif || exif.orientation === 1) return file;
  const { start, end } = exif;
  // Browser decoders differ in how they apply PNG and WebP EXIF. Normalize the
  // preview so it and the server's auto-oriented original use the same crop.
  if (file.type === 'image/png')
    return new Blob([file.slice(0, start), file.slice(end)], { type: file.type });
  const extended = bytes.getUint32(12) === 0x56503858;
  const headerSize = extended ? 21 : 12;
  const header = new Uint8Array(headerSize);
  header.set(new Uint8Array(bytes.buffer, bytes.byteOffset, headerSize));
  new DataView(header.buffer).setUint32(4, file.size - 8 - (end - start), true);
  if (extended) header[20] = header[20]! & ~0x08; // Drop the VP8X EXIF feature bit.
  return new Blob([header, file.slice(headerSize, start), file.slice(end)], { type: file.type });
}

function drawImage(
  { bitmap, orientation }: OrientedBitmap,
  x: number,
  y: number,
  width: number,
  height: number,
  limit: number,
) {
  const canvas = document.createElement('canvas');
  const scale = Math.min(1, limit / Math.max(width, height));
  canvas.width = Math.max(1, Math.round(width * scale));
  canvas.height = Math.max(1, Math.round(height * scale));
  const context = canvas.getContext('2d');
  if (!context) throw new Error('Image previews are unavailable in this browser.');
  if (orientation === 1) {
    context.drawImage(bitmap, x, y, width, height, 0, 0, canvas.width, canvas.height);
  } else {
    context.scale(canvas.width / width, canvas.height / height);
    context.translate(-x, -y);
    const w = bitmap.width;
    const h = bitmap.height;
    switch (orientation) {
      case 2:
        context.transform(-1, 0, 0, 1, w, 0);
        break;
      case 3:
        context.transform(-1, 0, 0, -1, w, h);
        break;
      case 4:
        context.transform(1, 0, 0, -1, 0, h);
        break;
      case 5:
        context.transform(0, 1, 1, 0, 0, 0);
        break;
      case 6:
        context.transform(0, 1, -1, 0, h, 0);
        break;
      case 7:
        context.transform(0, -1, -1, 0, h, w);
        break;
      case 8:
        context.transform(0, -1, 1, 0, 0, w);
        break;
    }
    context.drawImage(bitmap, 0, 0);
  }
  return canvas.toDataURL('image/webp');
}

export async function prepareAvatar(file: File, signal: AbortSignal): Promise<AvatarImage> {
  if (file.size > PROFILE_AVATAR_MAX_FILE_BYTES) throw new Error('Choose an image up to 5 MiB.');
  const bytes = new DataView(await file.arrayBuffer());
  signal.throwIfAborted();
  const png = pngDimensions(bytes);
  const jpeg = png ? undefined : jpegDimensions(bytes);
  const dimensions: ImageHeader | undefined = png ?? jpeg ?? webpDimensions(bytes);
  if (!dimensions) throw new Error('Choose a static PNG, JPEG or WebP image.');
  checkDimensions(dimensions);

  const type = png ? 'image/png' : jpeg ? 'image/jpeg' : 'image/webp';
  const image =
    file.type === type
      ? file
      : new File([file], file.name, { type, lastModified: file.lastModified });
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(previewPixels(image, bytes, dimensions.exif), {
      imageOrientation: 'from-image',
    });
  } catch {
    throw new Error('This image could not be opened. Choose another image.');
  }
  try {
    signal.throwIfAborted();
    checkDimensions(bitmap);
    const orientation = dimensions.exif?.orientation ?? 1;
    const { width, height } = bitmap;
    const oriented = {
      bitmap,
      orientation,
      width: orientation >= 5 ? height : width,
      height: orientation >= 5 ? width : height,
    };
    const source = drawImage(oriented, 0, 0, oriented.width, oriented.height, 512);
    return { ...oriented, file: image, source };
  } catch (error) {
    bitmap.close();
    throw error;
  }
}

export function resizeAvatarCrop(
  image: AvatarImage,
  size: number,
  x: number,
  y: number,
): AvatarCrop {
  return {
    size,
    x: Math.max(0, Math.min(image.width - size, Math.round(x))),
    y: Math.max(0, Math.min(image.height - size, Math.round(y))),
  };
}

export function avatarPreview(image: AvatarImage, { x, y, size }: AvatarCrop) {
  return drawImage(image, x, y, size, size, 128);
}
