import { useId, useLayoutEffect, useRef, useState } from 'react';
import { PROFILE_AVATAR_MIME_TYPES } from '@tricord/shared';
import { runInBackground } from '../../shared/background';
import {
  avatarPreview,
  prepareAvatar,
  resizeAvatarCrop,
  type AvatarCrop,
  type AvatarImage,
} from './avatar-image';

export type AvatarDraft =
  | { action: 'replace'; image: AvatarImage; crop: AvatarCrop; preview: string }
  | { action: 'remove' };

export function AvatarEditor({
  avatar,
  hasSavedAvatar,
  saving,
  reading,
  onReading,
  onChange,
}: {
  avatar: AvatarDraft | undefined;
  hasSavedAvatar: boolean;
  saving: boolean;
  reading: boolean;
  onReading: (reading: boolean) => void;
  onChange: (avatar: AvatarDraft | undefined) => void;
}) {
  const hintId = useId();
  const input = useRef<HTMLInputElement>(null);
  const reader = useRef<AbortController | null>(null);
  const selected = useRef<AvatarImage | null>(null);
  const [error, setError] = useState('');
  useLayoutEffect(
    () => () => {
      reader.current?.abort();
      selected.current?.bitmap.close();
      selected.current = null;
    },
    [],
  );
  const replacement = avatar?.action === 'replace' ? avatar : undefined;
  useLayoutEffect(() => {
    if (!replacement) {
      selected.current?.bitmap.close();
      selected.current = null;
    }
  }, [replacement]);

  async function choose(file: File) {
    reader.current?.abort();
    const controller = new AbortController();
    reader.current = controller;
    setError('');
    onReading(true);
    let decoded: AvatarImage | undefined;
    try {
      const image = await prepareAvatar(file, controller.signal);
      decoded = image;
      if (controller.signal.aborted) return;
      const { width, height } = image;
      const size = Math.min(width, height);
      const crop = resizeAvatarCrop(image, size, (width - size) / 2, (height - size) / 2);
      const preview = avatarPreview(image, crop);
      selected.current?.bitmap.close();
      selected.current = image;
      decoded = undefined;
      onChange({ action: 'replace', image, crop, preview });
    } catch (cause) {
      if (!controller.signal.aborted) setError((cause as Error).message);
    } finally {
      decoded?.bitmap.close();
      if (!controller.signal.aborted) {
        reader.current = null;
        onReading(false);
      }
    }
  }

  function changeCrop(crop: AvatarCrop) {
    if (!replacement) return;
    try {
      onChange({ ...replacement, crop, preview: avatarPreview(replacement.image, crop) });
    } catch (cause) {
      setError((cause as Error).message);
    }
  }

  return (
    <fieldset className="profile-avatar-editor" disabled={saving}>
      <legend>Profile picture</legend>
      <label>
        {replacement || hasSavedAvatar ? 'Choose a replacement image' : 'Choose an image'}
        <input
          ref={input}
          type="file"
          accept={PROFILE_AVATAR_MIME_TYPES.join(',')}
          aria-describedby={hintId}
          onChange={(event) => {
            const file = event.target.files?.[0];
            event.target.value = '';
            if (file) runInBackground(choose(file));
          }}
        />
        <small id={hintId}>Static PNG, JPEG or WebP up to 5 MiB and 16 megapixels.</small>
      </label>
      {reading && <p role="status">Opening image…</p>}
      {error && (
        <p role="alert" className="form-error">
          {error}
        </p>
      )}
      {replacement && (
        <CropControls
          image={replacement.image}
          crop={replacement.crop}
          disabled={reading}
          onChange={changeCrop}
        />
      )}
      {avatar?.action === 'remove' && <p role="status">Picture will be removed when you save.</p>}
      <div className="profile-actions">
        {hasSavedAvatar && avatar?.action !== 'remove' && (
          <button
            className="secondary"
            type="button"
            disabled={reading}
            onClick={() => {
              setError('');
              onChange({ action: 'remove' });
              input.current?.focus();
            }}
          >
            Remove avatar
          </button>
        )}
        {avatar && (
          <button
            className="secondary"
            type="button"
            disabled={reading}
            onClick={() => {
              setError('');
              onChange(undefined);
              input.current?.focus();
            }}
          >
            Undo avatar change
          </button>
        )}
      </div>
    </fieldset>
  );
}

function CropControls({
  image,
  crop,
  disabled,
  onChange,
}: {
  image: AvatarImage;
  crop: AvatarCrop;
  disabled: boolean;
  onChange: (crop: AvatarCrop) => void;
}) {
  const { width, height } = image;
  const maxSize = Math.min(width, height);
  return (
    <div className="profile-avatar-crop">
      <div
        className="profile-avatar-crop-source"
        style={{
          width: Math.min(256, (160 * width) / height),
          aspectRatio: `${width} / ${height}`,
        }}
        aria-hidden="true"
      >
        <img alt="" src={image.source} />
        <span
          className="profile-avatar-crop-area"
          style={{
            left: `${(100 * crop.x) / width}%`,
            top: `${(100 * crop.y) / height}%`,
            width: `${(100 * crop.size) / width}%`,
            height: `${(100 * crop.size) / height}%`,
          }}
        />
      </div>
      <label>
        Crop size
        <input
          type="range"
          min={1}
          max={maxSize}
          value={crop.size}
          disabled={disabled || maxSize === 1}
          aria-valuetext={`${crop.size} pixels square`}
          onChange={(event) => {
            const size = event.target.valueAsNumber;
            const shift = (crop.size - size) / 2;
            onChange(resizeAvatarCrop(image, size, crop.x + shift, crop.y + shift));
          }}
        />
      </label>
      <label>
        Horizontal crop position
        <input
          type="range"
          min={0}
          max={width - crop.size}
          value={crop.x}
          disabled={disabled || width === crop.size}
          onChange={(event) => onChange({ ...crop, x: event.target.valueAsNumber })}
        />
      </label>
      <label>
        Vertical crop position
        <input
          type="range"
          min={0}
          max={height - crop.size}
          value={crop.y}
          disabled={disabled || height === crop.size}
          onChange={(event) => onChange({ ...crop, y: event.target.valueAsNumber })}
        />
      </label>
    </div>
  );
}
