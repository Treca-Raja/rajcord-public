import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type FormEvent,
} from 'react';
import { DISPLAY_NAME_LIMIT, PROFILE_BIO_LIMIT, profileFieldError } from '@tricord/shared';
import { runInBackground } from '../../shared/background';
import { memberAvatarUrl } from '../../shared/profile-avatar';
import { AvatarEditor, type AvatarDraft } from './AvatarEditor';
import { saveAvatar } from './avatar-request';
import { useAuth } from './context';
import { ProfileSummary, type Profile } from './ProfileCard';

export function ProfileEditor() {
  const { state } = useAuth();
  return <ProfileEditorForm key={state.user.id + ':' + state.csrfToken} />;
}

type ProfileDraft = Pick<Profile, 'displayName' | 'bio'> & {
  baseline: Profile;
  avatar?: AvatarDraft;
};

function ProfileEditorForm() {
  const { state, requestContract, refresh, socket } = useAuth();
  const [saved, setSaved] = useState<Profile>();
  const lastSaved = useRef<Profile | undefined>(undefined);
  const [draft, setDraft] = useState<ProfileDraft>();
  const [savedAvatar, setSavedAvatar] = useState<{ revision: number; version: number | null }>();
  const [avatarAvailable, setAvatarAvailable] = useState(false);
  const [readingAvatar, setReadingAvatar] = useState(false);
  const avatarBaseline = useRef<Profile | undefined>(undefined);
  const [avatarReset, setAvatarReset] = useState(0);
  const [conflict, setConflict] = useState(false);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState<{ text: string; error: boolean }>();
  const [validated, setValidated] = useState(false);
  const [retry, setRetry] = useState(0);
  const lifetime = useRef<AbortController | null>(null);
  const savingRequest = useRef(false);
  const displayId = useId();
  const bioId = useId();
  const rememberSaved = useCallback((profile: Profile) => {
    const previous = lastSaved.current;
    if (previous && previous.revision > profile.revision) return previous;
    lastSaved.current = profile;
    setSaved(profile);
    return profile;
  }, []);
  useLayoutEffect(() => {
    const controller = new AbortController();
    lifetime.current = controller;
    return () => controller.abort();
  }, []);
  useEffect(() => {
    const controller = new AbortController();
    let readNumber = 0;
    const load = () => {
      const number = ++readNumber;
      void requestContract(
        `/members/${state.user.id}/profile`,
        'GET',
        undefined,
        controller.signal,
      ).then(
        ({ profile }) => {
          if (controller.signal.aborted || number !== readNumber) return;
          rememberSaved(profile);
        },
        (error: Error) => {
          if (controller.signal.aborted || number !== readNumber) return;
          setNotice({ text: error.message, error: true });
        },
      );
    };
    socket?.on('account:changed', load);
    socket?.on('connect', load);
    load();
    return () => {
      socket?.off('account:changed', load);
      socket?.off('connect', load);
      controller.abort();
    };
  }, [state.user.id, requestContract, socket, retry, rememberSaved]);
  const fields = draft ?? saved;
  const nameError = fields ? profileFieldError(fields.displayName, 'displayName') : '';
  const bioError = fields ? profileFieldError(fields.bio, 'bio') : '';
  const changed =
    !!draft &&
    (!!draft.avatar ||
      !saved ||
      draft.displayName.trim() !== saved.displayName ||
      draft.bio.trim() !== saved.bio);
  const version = savedAvatar?.revision === saved?.revision ? savedAvatar?.version : undefined;
  const savedAvatarSrc = version === null ? null : memberAvatarUrl(state.user.id, version);
  const previewAvatarSrc =
    draft?.avatar?.action === 'replace'
      ? draft.avatar.preview
      : draft?.avatar?.action === 'remove'
        ? null
        : savedAvatarSrc;

  function change(field: 'displayName' | 'bio', value: string) {
    const baseline = avatarBaseline.current ?? saved;
    if (!baseline) return;
    setDraft((previous) => ({
      ...(previous ?? { displayName: baseline.displayName, bio: baseline.bio, baseline }),
      [field]: value,
    }));
    setNotice(undefined);
  }
  function changeAvatarReading(reading: boolean) {
    if (reading) avatarBaseline.current ??= draft?.baseline ?? saved;
    else avatarBaseline.current = undefined;
    setReadingAvatar(reading);
  }
  function changeAvatar(avatar: AvatarDraft | undefined) {
    const baseline = avatarBaseline.current ?? saved;
    if (!baseline) return;
    setDraft((previous) =>
      previous
        ? { ...previous, avatar }
        : avatar
          ? { displayName: baseline.displayName, bio: baseline.bio, baseline, avatar }
          : undefined,
    );
    setNotice(undefined);
  }
  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const controller = lifetime.current;
    if (
      !draft ||
      !saved ||
      !changed ||
      readingAvatar ||
      savingRequest.current ||
      !controller ||
      controller.signal.aborted
    )
      return;
    setValidated(true);
    if (nameError || bioError) {
      document.getElementById(nameError ? displayId : bioId)?.focus();
      return;
    }
    savingRequest.current = true;
    setSaving(true);
    setNotice(undefined);
    try {
      const edit = {
        displayName: draft.displayName,
        bio: draft.bio,
        revision: draft.baseline.revision,
      };
      const avatar = draft.avatar;
      const avatarResult = avatar
        ? await saveAvatar(
            avatar.action === 'replace'
              ? { ...edit, action: 'replace', crop: avatar.crop }
              : { ...edit, action: 'remove' },
            avatar.action === 'replace' ? avatar.image.file : undefined,
            state.user.id,
            state.csrfToken,
            controller.signal,
          )
        : undefined;
      const { profile } =
        avatarResult ??
        (await requestContract('/account/profile', 'PATCH', edit, controller.signal));
      if (controller.signal.aborted) return;
      const current = rememberSaved(profile);
      if (avatarResult && current.revision === profile.revision) {
        setSavedAvatar({ revision: current.revision, version: avatarResult.avatarVersion });
        setAvatarAvailable(avatarResult.avatarVersion !== null);
      }
      setDraft(undefined);
      setConflict(false);
      setValidated(false);
      setNotice({ text: 'Profile saved.', error: false });
      runInBackground(refresh(true));
    } catch (error) {
      if (controller.signal.aborted) return;
      setNotice({ text: (error as Error).message, error: true });
      if ((error as { status?: number }).status === 409) {
        try {
          const result = await requestContract(
            `/members/${state.user.id}/profile`,
            'GET',
            undefined,
            controller.signal,
          );
          if (controller.signal.aborted) return;
          const profile = rememberSaved(result.profile);
          setDraft(
            (previous) =>
              previous && {
                ...previous,
                displayName:
                  previous.displayName.trim() === previous.baseline.displayName
                    ? profile.displayName
                    : previous.displayName,
                bio: previous.bio.trim() === previous.baseline.bio ? profile.bio : previous.bio,
                baseline: profile,
              },
          );
          setConflict(true);
        } catch {
          if (!controller.signal.aborted)
            setNotice({
              text: 'Could not load your latest profile. Check your connection and save again.',
              error: true,
            });
        }
      }
    } finally {
      savingRequest.current = false;
      if (!controller.signal.aborted) setSaving(false);
    }
  }
  return (
    <section className="profile-editor" aria-label="Profile">
      <h3>Profile</h3>
      {notice && (
        <p
          className={notice.error ? 'form-error' : undefined}
          role={notice.error ? 'alert' : 'status'}
        >
          {notice.text}
        </p>
      )}
      {!fields ? (
        notice ? (
          <button
            type="button"
            className="secondary"
            onClick={() => {
              setNotice(undefined);
              setRetry((value) => value + 1);
            }}
          >
            Retry profile
          </button>
        ) : (
          <p role="status">Loading profile…</p>
        )
      ) : (
        <div className="profile-editor-columns">
          <form onSubmit={(event) => runInBackground(save(event))} noValidate>
            <label htmlFor={displayId}>
              Display name
              <input
                id={displayId}
                name="displayName"
                value={fields.displayName}
                readOnly={saving}
                maxLength={DISPLAY_NAME_LIMIT}
                aria-invalid={validated && !!nameError}
                aria-describedby={displayId + '-hint'}
                onChange={(event) => change('displayName', event.target.value)}
              />
              <small id={displayId + '-hint'}>
                {validated && nameError
                  ? nameError
                  : `${fields.displayName.length} / ${DISPLAY_NAME_LIMIT}`}
              </small>
            </label>
            <label htmlFor={bioId}>
              About me
              <textarea
                id={bioId}
                name="bio"
                value={fields.bio}
                readOnly={saving}
                rows={4}
                maxLength={PROFILE_BIO_LIMIT}
                aria-invalid={validated && !!bioError}
                aria-describedby={bioId + '-hint'}
                onChange={(event) => change('bio', event.target.value)}
              />
              <small id={bioId + '-hint'}>
                {validated && bioError ? bioError : `${fields.bio.length} / ${PROFILE_BIO_LIMIT}`}
              </small>
            </label>
            <AvatarEditor
              key={avatarReset}
              avatar={draft?.avatar}
              hasSavedAvatar={version === undefined ? avatarAvailable : version !== null}
              saving={saving}
              reading={readingAvatar}
              onReading={changeAvatarReading}
              onChange={changeAvatar}
            />
            <div className="profile-actions">
              <button
                type="submit"
                className="primary"
                disabled={!changed || saving || readingAvatar}
              >
                {saving ? 'Saving…' : 'Save profile'}
              </button>
              <button
                type="button"
                className="secondary"
                disabled={(!draft && !readingAvatar) || saving}
                onClick={() => {
                  setAvatarReset((value) => value + 1);
                  changeAvatarReading(false);
                  setDraft(undefined);
                  setConflict(false);
                  setValidated(false);
                  setNotice(undefined);
                }}
              >
                Cancel
              </button>
            </div>
          </form>
          <div className="profile-editor-preview">
            {conflict && saved && (
              <div className="profile-current-version">
                <h4>Current saved profile</h4>
                <ProfileSummary
                  person={saved}
                  bio={saved.bio}
                  avatarSrc={savedAvatarSrc}
                  avatarRefresh={saved.revision}
                  onAvatarAvailability={setAvatarAvailable}
                />
              </div>
            )}
            <h4>Preview</h4>
            <ProfileSummary
              person={{
                id: state.user.id,
                displayName: fields.displayName.trim() || state.user.displayName,
                username: state.user.username,
              }}
              bio={fields.bio.trim()}
              avatarSrc={previewAvatarSrc}
              avatarRefresh={saved?.revision}
              onAvatarAvailability={draft?.avatar ? undefined : setAvatarAvailable}
            />
          </div>
        </div>
      )}
    </section>
  );
}
