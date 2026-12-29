import { reportQueuedHazardVote } from './backendApiService';
import { QueuedVote, updateQueuedVotes } from './localStorageService';

// Same limit as EVAC_HAZARD_VOTE_TTL_SECONDS on the backend.
const VOTE_TTL_MS = 2 * 60 * 60 * 1000;

type QueuedVotes = Record<string, QueuedVote>;

function without(votes: QueuedVotes, key: string): QueuedVotes {
  return Object.fromEntries(Object.entries(votes).filter(([k]) => k !== key));
}

let activeSend: Promise<string[]> | null = null;

/** Keep a vote that could not reach the server. Replaces an older vote for the passage. */
export async function queueVote(key: string, vote: QueuedVote): Promise<void> {
  await updateQueuedVotes(votes => ({ ...votes, [key]: vote }));
}

export async function discardQueuedVote(key: string): Promise<void> {
  await updateQueuedVotes(votes => without(votes, key));
}

export async function clearQueuedVotes(): Promise<void> {
  await updateQueuedVotes(() => ({}));
}

/**
 * Send all queued votes. Returns the passages whose latest vote reached the server.
 * Calls made while a send is running share its result.
 */
export function sendQueuedVotes(userId: string): Promise<string[]> {
  if (!activeSend) {
    activeSend = sendAll(userId).finally(() => {
      activeSend = null;
    });
  }
  return activeSend;
}

async function sendAll(userId: string): Promise<string[]> {
  const oldestValid = Date.now() - VOTE_TTL_MS;
  const votes = await updateQueuedVotes(stored =>
    Object.fromEntries(
      Object.entries(stored).filter(([, v]) => v.reportedAt > oldestValid),
    ),
  );

  const sentKeys: string[] = [];
  for (const [key, vote] of Object.entries(votes)) {
    const result = await reportQueuedHazardVote(userId, vote);
    if (result === 'unreachable') {
      break;
    }
    let wasReplaced = false;
    await updateQueuedVotes(stored => {
      // The user may have voted again for this passage in the meantime
      wasReplaced =
        stored[key] !== undefined &&
        stored[key].reportedAt !== vote.reportedAt;
      return wasReplaced ? stored : without(stored, key);
    });
    if (result === 'sent' && !wasReplaced) {
      sentKeys.push(key);
    }
  }
  return sentKeys;
}
