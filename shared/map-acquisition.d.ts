import type { MapAssets } from './map-assets.js';
/** Unsigned recorded header evidence, never a Steam build/manifest identity. */
export type MapIdentity = {
  map: string;
  buildNum?: number;
  patchVersion?: number;
  demoVersionGuid?: string;
  /** `own`: the only addon is the map's own official community addon. */
  addonPresence?: 'none' | 'present' | 'own';
  conflicted?: true;
};
type ApprovedMapIdentity = Required<Omit<MapIdentity, 'conflicted'>> & {
  addonPresence: 'none';
};
/** A map's official community addon VPK in the platform depot (gameinfo OfficialAddonRoot). */
export type OfficialMapAddon = { manifest: string; sha1: string; bytes: number };
export type OfficialMapSource = {
  appId: 730;
  depotId: 2347770;
  manifest: string;
  mapSha256: string;
  addon?: { depotId: 2347773; manifest: string; sha1: string };
};
/** Worker-observed official depot membership, never inferred from a recording. */
export type OfficialMapInventory = {
  schemaVersion: 1;
  appId: 730;
  depotId: 2347770;
  manifest: string;
  updatedAt: number;
  maps: { map: string; sha1: string; bytes: number; addon?: OfficialMapAddon }[];
};
export type LatestOfficialSelection = {
  map: string;
  appId: 730;
  depotId: 2347770;
  manifest: string;
  sha1: string;
  bytes: number;
  addon?: OfficialMapAddon;
};
export type ApprovedMapEntry = {
  identity: ApprovedMapIdentity;
  source: OfficialMapSource;
  assetVersion?: string;
};
export type MapCatalog = { schemaVersion: 1; entries: ApprovedMapEntry[] };
type MapJobIdentity = {
  schemaVersion: 11;
  /** Queue identity. Latest jobs acquire a separate content pack ID after download. */
  packId: string;
  /** Server-issued retry generation, deliberately independent of pack identity. */
  generation: string;
};
export type MapJobRequest = MapJobIdentity &
  (
    | { approval: ApprovedMapEntry; kind?: never; selection?: never }
    | { kind: 'latest-official'; selection: LatestOfficialSelection; approval?: never }
  );
type MapJobFailureCode =
  | 'source_unavailable'
  | 'source_mismatch'
  | 'storage_limit'
  | 'preparation_failed'
  | 'approval_removed'
  | 'worker_interrupted'
  | 'removed_by_admin';
export type MapPreparationPhase =
  'tools' | 'source' | 'geometry' | 'desktop' | 'mobile' | 'publishing';
export type MapJobResult = {
  schemaVersion: MapJobIdentity['schemaVersion'];
  repairing?: true;
  packId: string;
  status: 'processing' | 'ready' | 'failed';
  phase?: MapPreparationPhase;
  updatedAt: number;
  code?: MapJobFailureCode;
  /** Worker-generated post-download source proof; never caller-selected. */
  assetPackId?: string;
  source?: OfficialMapSource;
  sourceCheckedAt?: number;
};
export type MapResolution =
  | { status: 'unknown' | 'unmapped' | 'addon' | 'ambiguous' | 'catalog_invalid' }
  | { status: 'approved'; packId: string; approval: ApprovedMapEntry }
  | {
      status: 'latest';
      selection: LatestOfficialSelection;
      inventoryUpdatedAt: number;
      source: OfficialMapSource | null;
    };
export type DemoMapAssets = {
  /** Operator approval is provenance, not cryptographic proof of recorded geometry. */
  resolution: MapResolution;
  canAcquire: boolean;
  /** Why a source cannot currently be prepared, separate from historical matching. */
  readinessReason?: MapReadinessReason;
  acquisition: 'disabled' | 'unavailable' | 'queued' | 'processing' | 'ready' | 'failed';
  phase?: MapPreparationPhase;
  code?: MapJobFailureCode | 'queue_full' | 'pack_invalid';
  verification: 'operator-approved' | 'latest-official' | 'version-unverified' | 'unavailable';
  packId: string | null;
  assets: MapAssets;
};

/** Safe operational status, independent of a recording's historical identity. */
export type MapReadinessReason =
  | 'automatic_disabled'
  | 'worker_unavailable'
  | 'inventory_unavailable'
  | 'inventory_stale'
  | 'official_map_unknown'
  | 'owner_required'
  | 'identity_invalid';
export type MapPreparationDiagnostics = {
  enabled: boolean;
  worker: { available: boolean; inventoryFailure?: MapInventoryFailure };
  inventory: {
    status: 'unavailable' | 'stale' | 'fresh';
    mapCount: number;
    manifest?: string;
    updatedAt?: number;
  };
  catalog: { status: 'unavailable' | 'empty' | 'configured'; entries: number };
};

/** Installed worker-owned immutable packs. No filesystem locations cross the API. */
export type ManagedMap = {
  packId: string;
  map: string;
  manifest: string;
  preparedAt: number;
  version: string;
  removal: 'none' | 'queued' | 'failed';
};
/** One page of prepared snapshots (25 at most), optionally filtered by map name. */
export type ManagedMaps = {
  maps: ManagedMap[];
  /** Snapshots matching the filter, across all pages. */
  total: number;
  /** Whether any snapshot, on any page, is waiting to be deleted. */
  removalsQueued: boolean;
  operatorMaps?: { map: string }[];
  workerAvailable: boolean;
  /** The worker's most recent storage relief, if it ever had to free space. */
  storageRelief?: {
    at: number;
    reason: 'disk' | 'storage_cap' | 'records';
    snapshots: number;
    records: number;
    freedBytes: number;
  } | null;
};
/** Fixed safe supervisor diagnostics, never native output, filesystem paths or credentials. */
export type MapInventoryFailure = {
  phase: 'storage' | 'toolchain' | 'downloader' | 'metadata' | 'publication';
  code:
    | 'storage_limit'
    | 'storage_unavailable'
    | 'access_denied'
    | 'network_unavailable'
    | 'toolchain_failed'
    | 'steam_rate_limited'
    | 'steam_unavailable'
    | 'metadata_invalid'
    | 'publication_failed'
    | 'timeout'
    | 'interrupted';
  at: number;
  retryAt: number;
  exitCode?: number;
};
