import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ProfileAvatar } from '../../shared/profile-avatar';
import type { ApiResponseFor } from '@tricord/shared';
import { X } from 'lucide-react';
import { EmojiText } from '../../shared/emoji/EmojiText';
import { useAuth } from './context';
import type { AuthorProfile } from '../../shared/community-profiles';

export type Profile = ApiResponseFor<`/members/${string}/profile`, 'GET'>['profile'];

export function ProfileSummary({
  person,
  bio,
  message,
  avatarSrc,
  avatarRefresh,
  onAvatarAvailability,
}: {
  person: { id?: string; displayName: string; username: string };
  bio: string;
  message?: AuthorProfile;
  avatarSrc?: string | null;
  avatarRefresh?: string | number;
  onAvatarAvailability?: (available: boolean) => void;
}) {
  return (
    <div className="profile-summary">
      <div className="profile-summary-identity">
        <span aria-hidden="true">
          <ProfileAvatar
            name={person.displayName}
            id={person.id}
            message={message}
            src={avatarSrc}
            refresh={avatarRefresh}
            onAvailability={onAvatarAvailability}
          />
        </span>
        <div>
          <strong>
            <EmojiText text={person.displayName} />
          </strong>
          <small>@{person.username}</small>
        </div>
      </div>
      {bio && <p className="profile-bio">{bio}</p>}
    </div>
  );
}

export function ProfileCard({
  id,
  rosterVersion,
  message,
  trigger,
  close,
  edit,
}: {
  id: string;
  rosterVersion: number;
  message?: AuthorProfile;
  trigger: HTMLElement;
  close: () => void;
  edit: () => void;
}) {
  const { state, requestContract } = useAuth();
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState<{
    version: number;
    attempt: number;
    profile?: Profile;
    error?: string;
  }>();
  const panel = useRef<HTMLDialogElement>(null);
  const editing = useRef(false);
  useLayoutEffect(() => {
    const dialog = panel.current;
    dialog?.showModal();
    function raiseInFullscreen() {
      if (!document.fullscreenElement || !dialog?.open) return;
      const focused = document.activeElement;
      // Entering fullscreen puts the stream above an already open dialog in the top layer.
      dialog.close();
      dialog.showModal();
      if (focused instanceof HTMLElement && dialog.contains(focused)) {
        focused.focus({ preventScroll: true });
      }
    }
    document.addEventListener('fullscreenchange', raiseInFullscreen);
    return () => {
      document.removeEventListener('fullscreenchange', raiseInFullscreen);
      dialog?.close();
      if (!editing.current && trigger.isConnected) trigger.focus({ preventScroll: true });
    };
  }, [trigger]);
  useEffect(() => {
    const controller = new AbortController();
    const read = message
      ? requestContract(
          `/conversations/${message.conversationId}/messages/${message.messageId}/author-profile`,
          'GET',
          undefined,
          controller.signal,
        )
      : requestContract(`/members/${id}/profile`, 'GET', undefined, controller.signal);
    void read.then(
      (data) => {
        if (controller.signal.aborted) return;
        if ('profile' in data && data.profile.id === id) {
          setResult({ version: rosterVersion, attempt, profile: data.profile });
        } else {
          setResult({ version: rosterVersion, attempt, error: 'This profile is unavailable.' });
        }
      },
      (error: Error) => {
        if (!controller.signal.aborted)
          setResult({ version: rosterVersion, attempt, error: error.message });
      },
    );
    return () => controller.abort();
  }, [requestContract, id, message, rosterVersion, attempt]);
  const current = result?.version === rosterVersion && result.attempt === attempt ? result : null;
  return createPortal(
    <dialog
      ref={panel}
      className="profile-dialog"
      aria-label="Member profile"
      onKeyDown={(event) => {
        if (event.key === 'Escape') event.stopPropagation();
      }}
      onCancel={(event) => {
        event.preventDefault();
        close();
      }}
      onClick={(event) => {
        if (event.target === event.currentTarget) close();
      }}
    >
      <div className="profile-dialog-content">
        <header>
          <h2>Profile</h2>
          <button type="button" aria-label="Close profile" onClick={close}>
            <X size={18} />
          </button>
        </header>
        {!current && <p role="status">Loading profile…</p>}
        {current?.error && (
          <>
            <p role="alert">{current.error}</p>
            <button
              type="button"
              className="secondary"
              onClick={() => setAttempt((value) => value + 1)}
            >
              Retry
            </button>
          </>
        )}
        {current?.profile && (
          <>
            <ProfileSummary person={current.profile} bio={current.profile.bio} message={message} />
            {state.user.id === id && (
              <button
                type="button"
                className="secondary"
                onClick={() => {
                  editing.current = true;
                  edit();
                }}
              >
                Edit profile
              </button>
            )}
          </>
        )}
      </div>
    </dialog>,
    document.body,
  );
}
