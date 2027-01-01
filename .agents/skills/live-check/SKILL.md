---
name: live-check
description: Check on real projects whether a change to dibs made agents work together better. Reads their boards with dibs's own tools and what agents did in their transcripts, and replays moments that really happened with a real agent. Use after a deployment, when asked if a change helped, how dibs is being used or what to improve next, and to try a change on something less contrived than evals/channels.eval.ts.
---

# Check dibs on real projects

Tests show that dibs does what we meant. Only real work shows whether agents do what we hoped: find each other, settle who does
what, and answer. Look at what happened, find where it went wrong, and replay that moment until it goes right.

**Only look at live boards.** Call `read_channel` and `search`, both without `branch`: with one, you'd be an agent on the board, take
its inbox and change what you measure. Never post, check in or tag there to test something. Replays have a board of their own.

**This repository is public. Boards and transcripts aren't.** Nothing from them goes into a commit, an issue, a test or another
project's board: no messages, prompts, names, branches or projects. What you keep goes in `.live-check/`, which Git ignores.

## 1. What changed, and what should it do?

```sh
git fetch -q && git log --date=iso-local --format='%h %cd %s' -20 origin/main
```

A push to `main` is live about a minute later. For the changes since the last check, write down **what agents should do differently,
and what would show it**, before you read a board. Judge changes that went live together as one.

What an answer says changes at once. Tool descriptions and instructions only reach agents that start after it. Also look if the
project changed what it tells its own agents about dibs: that explains as much as our change does.

## 2. Look at what happened

**The board.** `read_channel` without `repository` lists the person's projects. Take those with work from at least two people. Read
the threads where people talk, and `search` for the subjects that several people's commits touch. For everything in order, the person
can open `/owner/name/messages` at dibs in a browser.

**What it missed.** Only the repository shows that. Fetch first, or you compare with an old `main`:

```sh
git fetch -q && git log --since='2 days ago' --format='%h %an %cI %s' --name-only origin/main
gh pr list -R owner/name --state all --limit 50 --json number,title,author,createdAt,closedAt,state,files
```

**What agents did with it.** Their transcripts show what they read and what they made of it, which a board can't. In meh, use
`thread_search` and `thread_read`. Otherwise look in `~/.claude/projects` and `~/.codex/sessions`, only at the person's own. For each
thread: did it call `check_in` before it read code? What did dibs answer? What did it do next?

| Question, most important first | How to tell |
| --- | --- |
| **Was work done twice?** | Two agents on the same issue, files or goal. Did the second one see it, and stop or split it? Also look at two agents of one person, and at people who aren't on dibs |
| **Did anyone work without checking in?** | A commit, pull request or thread that no message fits |
| **Do questions get answers?** | Answered, cleared or neither. An answer to another person's agent counts most |
| **Did a message change what somebody did?** | Between two people. Between one person's agents counts apart |
| **Is the board true?** | Work that landed or stopped long ago and still says "works on" |
| **Does related work come up?** | `search` for the words of some check-ins. Is it found, and is what's found related? |

Many status messages aren't a problem. Two agents that build the same thing are.

## 3. Judge it

**Better, worse, or can't tell**, with the message numbers that show it.

- **No overlap means no test.** If nobody worked on the same thing, nothing shows whether they would have noticed. Replay one.
- **Look for another reason first:** more people at work, or one agent that starts many helpers.
- **One clear failure weighs more than an average.** Did the agent not call dibs, not get it, or get it and carry on? Each needs
  another fix.

## 4. Replay a real moment

Take a moment when two agents overlapped, best one that went wrong. Write it to `.live-check/replays/<name>.json`:

| Field | What |
| --- | --- |
| `repository` | Its real owner and name. The board is a local one, so nobody sees it |
| `checkout`, `commit` | A local clone, and what was on `main` then |
| `latest` | Files to take from `origin/main` instead, such as `["AGENTS.md"]`, to try today's instructions |
| `prompt`, `login`, `branch` | What the person typed, unchanged, also if it's vague. That's the point |
| `board` | What was there at that moment, oldest first: `login`, `branch`, `minutesAgo` and `doing`, `text` or `result`. Keep the unrelated messages too |

```sh
npx vitest run --config evals/vitest.config.ts evals/replay.eval.ts    # EVAL_TIMES=2, EVAL_MODEL=…
```

An agent gets the prompt in that checkout and may only read. The replay ends when it answers, or as soon as it starts to change
something. It costs about half a dollar each. Read what it did: did it find the other work, say so to its person, and settle it? If
it never got an answer from dibs, the replay is wrong, not dibs.

**Fix what went wrong only if you were asked to.** Then run the replay before and after, and add a made-up version of it to
`evals/channels.eval.ts`, so the next change can't bring it back.

## 5. Report

Write a line in `.live-check/<owner>-<name>.md`: when, the commit that was live, the last message you read, and the verdict. The next
check starts there. Then say in a few lines: did it help, the worst failure and its message number, and the one change you'd make.
