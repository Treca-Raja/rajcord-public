import { useEffect, useMemo, useState } from 'react';
import { PROFILE_AUTHOR_BATCH_LIMIT, type ChatMessage } from '@tricord/shared';
import { useAuth } from '../account';
import { useCommunityProfiles, type ProfileIdentity } from '../../shared/community-profiles';

const empty = new Map<string, ProfileIdentity>();

export function useHistoricalAuthors(conversationId: string, items: readonly ChatMessage[]) {
  const { requestContract, state } = useAuth();
  const profiles = useCommunityProfiles();
  const witnessKey = useMemo(() => {
    if (!profiles?.rosterAvailable) return '';
    const witnesses = new Map<string, string>();
    function add(author: string, messageId: string) {
      if (!profiles?.members.has(author)) witnesses.set(author, messageId);
    }
    for (const item of items) {
      if (item.deleted) continue;
      add(item.author.id, item.id);
      for (const reference of [item.replyTo, item.threadRoot]) {
        if (reference?.available && !reference.deleted) add(reference.author.id, reference.id);
      }
    }
    return [...witnesses.values()].join(',');
  }, [profiles, items]);
  const [authors, setAuthors] = useState<{
    scope: string;
    authors: ReadonlyMap<string, ProfileIdentity>;
  }>();
  const scope = state.csrfToken + ':' + conversationId + ':' + witnessKey;
  const rosterVersion = profiles?.rosterVersion;
  useEffect(() => {
    if (!witnessKey) return;
    const controller = new AbortController();
    const ids = witnessKey.split(',');
    const batches = [];
    for (let start = 0; start < ids.length; start += PROFILE_AUTHOR_BATCH_LIMIT) {
      batches.push(
        requestContract(
          `/conversations/${conversationId}/author-identities`,
          'POST',
          {
            messageIds: ids.slice(start, start + PROFILE_AUTHOR_BATCH_LIMIT),
          },
          controller.signal,
        ),
      );
    }
    void Promise.all(batches).then(
      (responses) => {
        if (controller.signal.aborted) return;
        setAuthors({
          scope,
          authors: new Map(
            responses.flatMap(({ authors }) => authors.map((author) => [author.id, author])),
          ),
        });
      },
      (error: { status?: number }) => {
        if (
          !controller.signal.aborted &&
          (error.status === 401 || error.status === 403 || error.status === 404)
        )
          setAuthors(undefined);
      },
    );
    return () => controller.abort();
  }, [requestContract, conversationId, witnessKey, scope, rosterVersion]);
  return authors?.scope === scope ? authors.authors : empty;
}
