import { useState } from 'react';
import { Avatar } from '@tricord/ui';
import { useCommunityProfiles, type AuthorProfile } from './community-profiles';
import './profile-avatar.css';

export function memberAvatarUrl(id: string, version?: number) {
  const path = `/api/members/${encodeURIComponent(id)}/avatar`;
  return version === undefined ? path : `${path}?v=${version}`;
}

function witnessedAvatarUrl(message: AuthorProfile, version?: number) {
  const path = `/api/conversations/${encodeURIComponent(message.conversationId)}/messages/${encodeURIComponent(message.messageId)}/author-avatar`;
  return version === undefined ? path : `${path}?v=${version}`;
}

type AvatarProps = {
  name: string;
  id?: string;
  message?: AuthorProfile;
  src?: string | null;
  refresh?: string | number;
  lazy?: boolean;
  onAvailability?: (available: boolean) => void;
};

function AvatarImage({
  src,
  initial,
  lazy,
  onAvailability,
}: Pick<AvatarProps, 'lazy' | 'onAvailability'> & { src: string; initial: string }) {
  const [state, setState] = useState<'loading' | 'loaded' | 'failed'>('loading');
  return (
    <>
      {state !== 'loaded' && initial}
      {state !== 'failed' && (
        <img
          src={src}
          alt=""
          draggable={false}
          className="profile-avatar-image"
          data-loaded={state === 'loaded'}
          loading={lazy ? 'lazy' : 'eager'}
          decoding="async"
          onLoad={() => {
            setState('loaded');
            onAvailability?.(true);
          }}
          onError={() => {
            setState('failed');
            onAvailability?.(false);
          }}
        />
      )}
    </>
  );
}

export function ProfileAvatarContent({
  name,
  id,
  message,
  src,
  refresh,
  lazy,
  onAvailability,
}: AvatarProps) {
  const profiles = useCommunityProfiles();
  const initial = [...name][0] ?? '?';
  const version = id ? profiles?.members.get(id)?.avatarVersion : undefined;
  // Older servers omit avatar metadata. Historical authors use a current message proof.
  const image =
    src === undefined
      ? message && profiles?.avatarAvailable && version !== null
        ? witnessedAvatarUrl(message, version)
        : !message && id && typeof version === 'number'
          ? memberAvatarUrl(id, version)
          : null
      : src;
  const generation =
    refresh ?? (message && version === undefined ? profiles?.rosterVersion : undefined);
  return image ? (
    <AvatarImage
      key={`${image}:${generation ?? ''}`}
      src={image}
      initial={initial}
      lazy={lazy}
      onAvailability={onAvailability}
    />
  ) : (
    initial
  );
}

export function ProfileAvatar(props: AvatarProps) {
  return (
    <Avatar>
      <ProfileAvatarContent {...props} />
    </Avatar>
  );
}
