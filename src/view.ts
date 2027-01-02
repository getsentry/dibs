import type { Author } from "./names.ts";

type Thread = BoardView["threads"][number];

export type ProjectOverview = {
  inbox: number;
  left: number;
  threads: (Pick<Thread, "id" | "name" | "title" | "openedAt" | "startedBy" | "waitsFor" | "at" | "total" | "unread" | "awaitsYou" | "askedIn" | "messages"> & { inbox: number })[];
};

export type Channel = { repository: string; inbox: number };

export type HomeView = {
  you: { id: number; login: string };
  channels: Channel[];
  hidden: number;
  left: number;
  missing: string[];
  threads: (ProjectOverview["threads"][number] & { repository: string })[];
};

export type BoardView = {
  repository: string;
  isPrivate: boolean;
  you: { id: number; login: string; canInvite: boolean };
  agents: {
    id: number;
    person: number;
    login: string;
    handle: string;
    name: string;
    topic: string;
    isGuest: boolean;
    doing: string;
    at: number;
  }[];
  threads: {
    id: number;
    name: string;
    title: string;
    openedAt: number;
    startedBy: Author & { person: number };
    waitsFor: (Author & { person: number })[];
    at: number;
    agents: number[];
    total: number;
    unread: number;
    awaitsYou: boolean;
    askedIn: number | null;
    yourBranches: string[];
    messages: (Author & { id: number; person: number; text: string; at: number; isWork: boolean; isDone: boolean; isUnread: boolean; canDelete: boolean })[];
  }[];
};
