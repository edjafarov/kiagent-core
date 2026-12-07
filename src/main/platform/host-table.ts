/**
 * The host namespaces an extension can call. One table says, for each, the
 * capability that grants it and the methods the child's proxy carries; the
 * router's gate (`NS_CAP`) and the child's proxy (`NS_METHODS`) are read from
 * it, so a namespace or a method is added in one place.
 */
import { SYNC_SURFACE_METHODS, type Cap } from '@shared/contracts';

interface HostNamespace {
  /** The manifest capability that grants the namespace. */
  cap: Cap;
  /** The methods the child proxies one for one. `null`: the child builds the
   *  namespace by hand (`events`: `on` returns an unsubscribe closure and
   *  counts its subscribers, which a method list cannot say). */
  methods: readonly string[] | null;
}

export const HOST_TABLE: Record<string, HostNamespace> = {
  query: {
    cap: 'query',
    methods: [
      'search',
      'document',
      'documentPage',
      'removedPage',
      'missing',
      'children',
      'byExternalId',
      'count',
      'countBy',
      'accounts',
    ],
  },
  net: { cap: 'net', methods: ['fetch'] },
  files: {
    cap: 'files',
    methods: [
      'roots',
      'stat',
      'lstat',
      'canonical',
      'mkdir',
      'open',
      'fstat',
      'readHandle',
      'writeHandle',
      'syncHandle',
      'setHandleMetadata',
      'closeHandle',
      'link',
      'list',
      'read',
      'write',
      'move',
      'remove',
      'watch',
    ],
  },
  db: {
    cap: 'db',
    methods: [
      'identifier',
      'begin',
      'commit',
      'rollback',
      'exec',
      'query',
      'batch',
      'migrate',
    ],
  },
  ui: {
    cap: 'ui',
    methods: ['notify', 'handle', 'unhandle', 'broadcast', 'call'],
  },
  commands: { cap: 'commands', methods: ['register'] },
  inference: {
    cap: 'inference',
    methods: [
      'complete',
      'completeWithMeta',
      'see',
      'read',
      'hear',
      'embed',
      'lane',
      'describe',
    ],
  },
  events: { cap: 'events', methods: null },
  attention: { cap: 'attention', methods: ['publish', 'resolve'] },
  lookouts: {
    cap: 'lookouts',
    methods: ['catalog', 'preview', 'create', 'list', 'get', 'manage'],
  },
  prefs: { cap: 'prefs', methods: ['get', 'set', 'watch', 'unwatch'] },
  secrets: { cap: 'secrets', methods: ['get', 'put', 'watch', 'unwatch'] },
  sync: { cap: 'sync', methods: [...SYNC_SURFACE_METHODS] },
};

/** Namespace to the capability that grants it: the router's gate. */
export const NS_CAP: Record<string, Cap> = Object.fromEntries(
  Object.entries(HOST_TABLE).map(([ns, e]) => [ns, e.cap]),
);

/** Namespace to the methods the child proxies. */
export const NS_METHODS: Record<string, string[]> = Object.fromEntries(
  Object.entries(HOST_TABLE).flatMap(([ns, e]) =>
    e.methods ? [[ns, [...e.methods]]] : [],
  ),
);
