import type { Refusal } from "./access.ts";
import type { Env } from "./env.ts";
import type { Repository } from "./github.ts";
import type { Channel, HomeView } from "./view.ts";

const MOST_PEEKED = 12;
const MOST_OVERVIEWED = 24;
const MOST_LISTED = 60;
const MOST_THREADS = 80;

export type Project = { id: number; name: string; people?: string[]; agents?: number; waiting?: number; waitingAt?: number | null };

export async function listProjects(env: Env, person: number): Promise<{ projects: Project[]; hidden: number }> {
  const repositories = await env.accountOf(person).repositories();
  const projects = await Promise.all(
    repositories.slice(0, MOST_LISTED).map(async (repository, at): Promise<Project | undefined> => {
      if (at >= MOST_PEEKED) return repository;
      const seen = await openTo(env, person, repository, await env.boardOf(repository.id).peek(person));
      return seen === "unavailable" ? repository : seen && { ...repository, ...seen };
    }),
  );
  return { projects: projects.filter((project) => project !== undefined), hidden: Math.max(0, repositories.length - MOST_LISTED) };
}

export async function overviewOf(env: Env, you: { id: number; login: string }): Promise<HomeView> {
  const { repositories, hidden } = await overviewed(env, you.id);
  const found = await Promise.all(
    repositories.map(async (repository) => ({ name: repository.name, seen: await openTo(env, you.id, repository, await env.boardOf(repository.id).overview(you.id)) })),
  );
  const open = found.flatMap(({ name, seen }) => (seen === undefined ? [] : [{ repository: name, threads: seen === "unavailable" ? [] : seen.threads }]));
  return {
    you,
    channels: open.map(({ repository, threads }) => ({ repository, inbox: threads.reduce((sum, { inbox }) => sum + inbox, 0) })),
    hidden,
    missing: found.flatMap(({ name, seen }) => (seen === "unavailable" ? [name] : [])),
    threads: open
      .flatMap(({ repository, threads }) => threads.map((thread) => ({ ...thread, repository })))
      .sort((a, b) => Number(b.inbox > 0) - Number(a.inbox > 0) || b.at - a.at)
      .slice(0, MOST_THREADS),
  };
}

export async function channelsOf(env: Env, person: number): Promise<Channel[]> {
  return (await overviewed(env, person)).repositories.map(({ name }) => ({ repository: name, inbox: 0 }));
}

async function overviewed(env: Env, person: number): Promise<{ repositories: Repository[]; hidden: number }> {
  const repositories = await env.accountOf(person).repositories();
  const channel = ({ name }: Repository) => name.split("/")[1]!.toLowerCase();
  return {
    repositories: repositories.slice(0, MOST_OVERVIEWED).sort((a, b) => channel(a).localeCompare(channel(b)) || a.name.localeCompare(b.name)),
    hidden: Math.max(0, repositories.length - MOST_OVERVIEWED),
  };
}

async function openTo<T extends object>(env: Env, person: number, repository: Repository, seen: T | { refused: Refusal | "too_often" }): Promise<T | "unavailable" | undefined> {
  if (!("refused" in seen)) return seen;
  if (seen.refused === "github_unavailable" || seen.refused === "too_often") return "unavailable";
  if (seen.refused !== "not_accepted") await env.accountOf(person).forgetRepository(repository.id);
  return undefined;
}
