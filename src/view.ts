export type BoardView = {
  repository: string;
  isPrivate: boolean;
  you: { id: number; login: string; canInvite: boolean };
  agents: {
    id: number;
    person: number;
    login: string;
    name: string;
    isGuest: boolean;
    doing: string;
    at: number;
  }[];
  threads: {
    id: number;
    title: string;
    startedBy: { person: number; name: string };
    waitsFor: { person: number; name: string }[];
    at: number;
    agents: number[];
    total: number;
    awaitsYou: boolean;
    askedIn: number | null;
    yourBranches: string[];
    messages: { id: number; person: number; name: string; text: string; at: number; canDelete: boolean }[];
  }[];
  commits: { sha: string; subject: string; by: string; hasAccount: boolean; at: number }[];
  isComplete: boolean;
};
