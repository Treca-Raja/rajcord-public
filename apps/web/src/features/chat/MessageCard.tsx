import { runInBackground } from '../../shared/background';
import { memo, useCallback, useContext, useRef, useState } from 'react';
import { MoreHorizontal, Reply, Pin, Pencil } from 'lucide-react';
import type { ChatMessage, MessageReference, ChannelReference } from '@tricord/shared';
import { ProfileAvatar } from '../../shared/profile-avatar';
import { MessageBody } from './MessageBody';
import { GifPreviews } from './GifPreviews';
import { MessageMenu, type MessageMenuAction } from './MessageMenu';
import type { NavigateToChannel } from './channel-references';
import { EmojiGlyph, EmojiText } from '../../shared/emoji/EmojiText';
import { HistoricalAuthors, useCommunityProfiles } from '../../shared/community-profiles';

const shortTime = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' });
const fullTime = new Intl.DateTimeFormat(undefined, { dateStyle: 'full', timeStyle: 'short' });

export function ReplyReference({
  reference,
  onJump,
}: {
  reference: MessageReference;
  onJump: (id: string) => void;
}) {
  if (!reference.available) return <p className="reply-quote">Original unavailable</p>;
  if (reference.deleted) return <p className="reply-quote">Original deleted</p>;
  return (
    <button
      type="button"
      className="reply-quote"
      onClick={() => onJump(reference.id)}
      aria-label={'Jump to original from ' + reference.author.username}
    >
      <Reply size={12} aria-hidden="true" />
      <strong>@{reference.author.username}</strong>
      <span className="reply-preview-text">{reference.body}</span>
    </button>
  );
}
export const MessageCard = memo(function MessageCard({
  item,
  userId,
  canPin,
  archived,
  grouped = false,
  highlighted = false,
  replyTarget = false,
  onReply,
  onThread,
  onJump,
  onUpdate,
  channels = [],
  onChannel,
}: {
  item: ChatMessage;
  userId: string;
  canPin: boolean;
  archived: boolean;
  grouped?: boolean;
  highlighted?: boolean;
  replyTarget?: boolean;
  onReply: (item: ChatMessage) => void;
  onThread: (item: ChatMessage) => void;
  onJump: (id: string) => void;
  onUpdate: (
    item: ChatMessage,
    action: 'edit' | 'delete' | 'pin' | 'unpin' | 'react' | 'unreact',
    body?: string,
  ) => Promise<void>;
  channels?: ChannelReference[];
  onChannel?: NavigateToChannel;
}) {
  const profiles = useCommunityProfiles();
  const historicalAuthors = useContext(HistoricalAuthors);
  const author =
    profiles?.members.get(item.author.id) ?? historicalAuthors?.get(item.author.id) ?? item.author;
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const updating = useRef(false);
  const article = useRef<HTMLElement>(null);
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const closeMenu = useCallback(() => setMenu(null), []);
  const [error, setError] = useState('');
  function cancelEdit() {
    setEditing(false);
    setError('');
    article.current?.focus({ preventScroll: true });
  }
  async function update(action: Parameters<typeof onUpdate>[1], value?: string) {
    if (updating.current || (action === 'edit' && !value?.trim())) return;
    updating.current = true;
    setBusy(true);
    setError('');
    try {
      await onUpdate(item, action, value);
      setEditing(false);
      if (action === 'edit' || action === 'delete') article.current?.focus({ preventScroll: true });
    } catch (error) {
      setError((error as Error).message);
    } finally {
      updating.current = false;
      setBusy(false);
    }
  }
  if (item.deleted) return <p className="deleted-message">Original deleted</p>;
  const actions: MessageMenuAction[] = [];
  if (item.featureVersion === 2) {
    actions.push(
      { label: 'Reply', disabled: archived || busy, run: () => onReply(item) },
      {
        label: 'Open thread' + (item.replyCount ? ' (' + item.replyCount + ')' : ''),
        run: () => onThread(item),
      },
    );
    if (canPin)
      actions.push({
        label: item.pinned ? 'Unpin message' : 'Pin message',
        disabled: archived || busy,
        run: () => runInBackground(update(item.pinned ? 'unpin' : 'pin')),
      });
  }
  if (item.author.id === userId)
    actions.push(
      {
        label: 'Edit message',
        disabled: busy,
        run: () => {
          setText(item.body ?? '');
          setEditing(true);
        },
      },
      {
        label: 'Delete message',
        disabled: busy,
        danger: true,
        run: () => {
          if (window.confirm('Delete this message permanently?')) runInBackground(update('delete'));
        },
      },
    );
  const created = new Date(item.createdAt);
  const metadata = (
    <span className="chat-message-information">
      <time dateTime={item.createdAt} title={fullTime.format(created)}>
        {shortTime.format(created)}
      </time>
      {item.pinned && (
        <span className="chat-message-flag" title="Pinned">
          <Pin size={11} aria-hidden="true" />
          <span className="sr-only">Pinned</span>
        </span>
      )}
      {item.editedAt && (
        <span className="chat-message-flag" title="Edited">
          <Pencil size={11} aria-hidden="true" />
          <span className="sr-only">edited</span>
        </span>
      )}
    </span>
  );
  return (
    <div className="chat-message-entry" data-message-entry-id={item.id}>
      <article
        ref={article}
        className={
          'chat-message-row' +
          (grouped ? ' consecutive-message' : '') +
          (item.mentions.some((user) => user.id === userId) ? ' mentions-you' : '')
        }
        data-message-id={item.id}
        data-highlighted={highlighted}
        data-reply-target={replyTarget}
        tabIndex={0}
        aria-label={'Message from ' + author.displayName + ' @' + author.username}
        onContextMenu={(event) => {
          if (event.target instanceof Element && event.target.closest('a,textarea,input')) return;
          event.preventDefault();
          setMenu({ x: event.clientX, y: event.clientY });
        }}
        onKeyDown={(event) => {
          if (
            event.target !== event.currentTarget ||
            !(event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10'))
          )
            return;
          event.preventDefault();
          const bounds = event.currentTarget.getBoundingClientRect();
          setMenu({ x: bounds.right - 220, y: bounds.top + 28 });
        }}
      >
        {!grouped && (
          <span className="chat-message-avatar" aria-hidden="true">
            <ProfileAvatar
              name={author.displayName}
              id={author.id}
              message={
                profiles?.members.has(author.id)
                  ? undefined
                  : { conversationId: item.conversationId, messageId: item.id }
              }
              lazy
            />
          </span>
        )}
        {!grouped && (
          <div className="chat-message-author">
            <div className="chat-author-name">
              <strong title={author.displayName}>
                {profiles ? (
                  <button
                    type="button"
                    className="chat-author-profile"
                    aria-label={'View profile for ' + author.displayName + ' @' + author.username}
                    aria-haspopup="dialog"
                    onClick={(event) =>
                      profiles.open(author, event.currentTarget, {
                        conversationId: item.conversationId,
                        messageId: item.id,
                      })
                    }
                  >
                    <EmojiText text={author.displayName} />
                  </button>
                ) : (
                  <EmojiText text={author.displayName} />
                )}
              </strong>
              {item.author.id === userId && <small>You</small>}
            </div>
            <span className="chat-author-handle" title={'@' + item.author.username}>
              @{item.author.username}
            </span>
            {metadata}
          </div>
        )}
        <div className="chat-message-content">
          {item.replyTo && <ReplyReference reference={item.replyTo} onJump={onJump} />}
          {editing ? (
            <form
              className="edit-form"
              onSubmit={(event) => {
                event.preventDefault();
                runInBackground(update('edit', text));
              }}
            >
              <textarea
                aria-label="Edit message"
                value={text}
                onChange={(event) => setText(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key !== 'Escape' || event.nativeEvent.isComposing || busy) return;
                  event.preventDefault();
                  event.stopPropagation();
                  cancelEdit();
                }}
                maxLength={4000}
                required
                disabled={busy}
                autoFocus
              />
              <button className="primary" disabled={busy || !text.trim()}>
                Save
              </button>
              <button type="button" className="secondary" disabled={busy} onClick={cancelEdit}>
                Cancel
              </button>
            </form>
          ) : (
            <>
              <div className="message-text-line">
                <MessageBody
                  body={item.body ?? ''}
                  channels={channels}
                  onChannel={onChannel}
                  mentions={
                    item.author.id === userId
                      ? [...item.mentions, { username: item.author.username }]
                      : item.mentions
                  }
                />
                {grouped && metadata}
              </div>
              <GifPreviews body={item.body ?? ''} />
            </>
          )}
          {!editing && actions.length > 0 && (
            <div className="message-hover-actions">
              {item.featureVersion === 2 && (
                <button
                  type="button"
                  title="Reply"
                  aria-label="Reply"
                  disabled={archived || busy}
                  onClick={() => onReply(item)}
                >
                  <Reply size={17} aria-hidden="true" />
                </button>
              )}
              <button
                type="button"
                title="Message actions"
                aria-label="More message actions"
                aria-haspopup="menu"
                aria-expanded={menu !== null}
                onClick={(event) => {
                  const bounds = event.currentTarget.getBoundingClientRect();
                  setMenu({ x: bounds.right - 210, y: bounds.bottom + 5 });
                }}
              >
                <MoreHorizontal size={19} aria-hidden="true" />
              </button>
            </div>
          )}
          {menu && (
            <MessageMenu
              point={menu}
              anchor={article}
              actions={actions}
              canReact={item.featureVersion === 2 && !archived && !busy}
              onClose={closeMenu}
              onReact={(emoji) => runInBackground(update('react', emoji))}
            />
          )}
          {error && (
            <p className="form-error" role="alert">
              {error}
            </p>
          )}
        </div>
      </article>
      {item.reactions.length > 0 && (
        <div
          className="chat-message-reactions"
          aria-label={'Reactions to message from ' + item.author.username}
        >
          {item.reactions.map((reaction) => (
            <button
              key={reaction.emoji}
              aria-pressed={reaction.mine}
              aria-label={
                reaction.emoji +
                ': ' +
                reaction.count +
                ' reactions' +
                (reaction.mine ? ', including yours' : '')
              }
              disabled={busy || archived}
              onClick={() =>
                runInBackground(update(reaction.mine ? 'unreact' : 'react', reaction.emoji))
              }
            >
              <EmojiGlyph emoji={reaction.emoji} /> {reaction.count}
            </button>
          ))}
        </div>
      )}
    </div>
  );
});
