import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import type {
  CommentCreate,
  IdeaCreate,
  IdeaPatch,
} from '@arkebraid/contracts';
import { ApiFailure, aborted, type ApiClient } from './api.js';
import { errorCode } from './components.js';

type ContentIntent =
  | { action: 'createIdea'; key: string; body: IdeaCreate }
  | { action: 'editIdea'; body: IdeaPatch; version: number }
  | {
      action: 'convertIdea' | 'trashIdea' | 'restoreIdea';
      key: string;
      version: number;
    }
  | { action: 'comment'; key: string; body: CommentCreate };

interface ContentDraft {
  title: string;
  text: string;
  base: { title: string; text: string; version: number } | null;
  pending: ContentIntent | null;
  error: string | null;
}

const emptyDraft: ContentDraft = {
  title: '',
  text: '',
  base: null,
  pending: null,
  error: null,
};

class SessionContentDrafts {
  private entries = new Map<string, ContentDraft>();
  private listeners = new Set<() => void>();

  constructor(readonly epoch: number) {}

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  get(key: string): ContentDraft {
    return this.entries.get(key) ?? emptyDraft;
  }

  patch(key: string, changes: Partial<ContentDraft>): void {
    this.entries.set(key, { ...this.get(key), ...changes });
    this.notify();
  }

  remove(key: string): void {
    if (this.entries.delete(key)) this.notify();
  }

  clear(): void {
    this.entries.clear();
    this.notify();
  }

  private notify(): void {
    for (const listener of this.listeners) listener();
  }
}

const sessions = new WeakMap<ApiClient, SessionContentDrafts>();

export function clearContentDrafts(api: ApiClient): void {
  const session = sessions.get(api);
  sessions.delete(api);
  session?.clear();
}

function sessionFor(api: ApiClient): SessionContentDrafts {
  const current = sessions.get(api);
  if (current?.epoch === api.epoch) return current;
  const next = new SessionContentDrafts(api.epoch);
  sessions.set(api, next);
  return next;
}

/** Keep an uncertain write's exact body, key and version through remounts. */
export function useContentForm(api: ApiClient, key: string) {
  const store = sessionFor(api);
  const value = useSyncExternalStore(store.subscribe, () => store.get(key));
  const request = useRef<AbortController | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => () => request.current?.abort(), []);

  const current = () =>
    store.epoch === api.epoch && sessions.get(api) === store;
  const patch = (changes: Partial<ContentDraft>) => {
    if (current()) store.patch(key, changes);
  };
  const clear = () => {
    if (current()) store.remove(key);
  };

  async function send<T>(
    intent: ContentIntent,
    submit: (signal: AbortSignal) => Promise<T>,
    confirmed: (response: T) => void,
    rejected?: (failure: ApiFailure) => void,
  ): Promise<void> {
    const pending = store.get(key).pending;
    if (!current() || request.current || (pending && pending !== intent))
      return;
    const controller = new AbortController();
    request.current = controller;
    setBusy(true);
    patch({ pending: intent, error: null });
    try {
      const response = await submit(controller.signal);
      if (controller.signal.aborted || !current()) return;
      clear();
      confirmed(response);
    } catch (failure) {
      if (aborted(failure) || controller.signal.aborted || !current()) return;
      const definitive =
        failure instanceof ApiFailure &&
        failure.status >= 400 &&
        failure.status < 500;
      patch({
        error: errorCode(failure),
        ...(definitive ? { pending: null } : {}),
      });
      if (definitive) rejected?.(failure);
    } finally {
      if (request.current === controller) request.current = null;
      if (!controller.signal.aborted && current()) setBusy(false);
    }
  }

  return { value, busy, patch, clear, send };
}
