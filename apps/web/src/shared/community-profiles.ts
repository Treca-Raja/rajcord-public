import { createContext, useContext } from 'react';

export type ProfileIdentity = {
  id: string;
  username: string;
  displayName: string;
  avatarVersion?: number | null;
};
export type AuthorProfile = { conversationId: string; messageId: string };
export type OpenProfile = (
  person: ProfileIdentity,
  trigger: HTMLElement,
  message?: AuthorProfile,
) => void;

export const CommunityProfiles = createContext<{
  members: ReadonlyMap<string, ProfileIdentity>;
  rosterVersion: number;
  rosterAvailable: boolean;
  avatarAvailable?: boolean;
  open: OpenProfile;
  invalidateMessageProfile: (conversationId: string, messageId: string) => void;
} | null>(null);

export const HistoricalAuthors = createContext<ReadonlyMap<string, ProfileIdentity> | null>(null);

export function useCommunityProfiles() {
  return useContext(CommunityProfiles);
}
