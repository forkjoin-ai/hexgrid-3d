export interface CanonicalHexGlobeConfig {
  boardId: string;
  curveUDeg: number;
  curveVDeg: number;
  rowCount: number;
  equatorColumns: number;
  minimumColumnsPerRow: number;
  poleMinScale: number;
  sphereRadius?: number;
}

export type HexSubdivisionSegment = 0 | 1 | 2 | 3 | 4 | 5 | 6;
export type HexNodePath = HexSubdivisionSegment[];

export type HexwarEmbedProvider =
  | 'youtube'
  | 'x'
  | 'instagram'
  | 'threads'
  | 'tiktok';

export interface HexwarEmbedRef {
  provider: HexwarEmbedProvider;
  submittedUrl: string;
  canonicalUrl: string;
  kind: 'video' | 'post' | 'thread' | 'short' | 'reel';
  title?: string;
  authorName?: string;
  thumbnailUrl?: string;
  embedAllowed: boolean;
}

export interface HexTerritoryTickState {
  stage: 'dormant' | 'active' | 'surging' | 'entrenched' | 'fading';
  energy: number;
  pressure: number;
  cohesion: number;
  lastResolvedAt: number;
}

export type HexTerritoryAffiliation = 'self' | 'ally' | 'neutral' | 'hostile';

export interface HexTerritoryAllianceBinding {
  phyleId: string;
  rootCellIds: string[];
  displayName?: string;
}

export interface HexTerritoryRallyMarker {
  cellId: string;
  directive: 'fortify' | 'surge' | 'watch' | 'support';
  phyleId?: string;
  intensity?: number;
}

export interface HexTerritoryCellPoint {
  x: number;
  y: number;
  z: number;
}

export interface HexTerritoryCell {
  cellId: string;
  rowIndex: number;
  columnIndex: number;
  columnCount: number;
  lat: number;
  lon: number;
  surfacePoint: HexTerritoryCellPoint;
  neighborCellIds: string[];
}

export interface HexTerritoryBoard {
  boardId: string;
  config: CanonicalHexGlobeConfig;
  configHash: string;
  cells: HexTerritoryCell[];
}

type CachedBoard = { board: HexTerritoryBoard; expiresAt: number };
type GlobeRowPlan = { latitude: number; columnCount: number; longitudeStep: number; longitudeOffset: number };

const MAX_TERRITORY_CELLS = 100_000;
const MAX_BOARD_CACHE_ENTRIES = 24;
const MAX_CACHED_TERRITORY_CELLS = 100_000;
const BOARD_CACHE_TTL_MS = 5 * 60 * 1000;
const boardCache = new Map<string, CachedBoard>();
const HEX_HORIZONTAL_RADIUS_RATIO = Math.sqrt(3);
const HEX_VERTICAL_RADIUS_RATIO = 1.5;
const TERRITORY_TILE_RADIUS_SAFETY_MARGIN = 0.96;

function toRadians(value: number): number {
  return (value * Math.PI) / 180;
}

function normalizeLongitude(value: number): number {
  if (!Number.isFinite(value)) {
    throw new RangeError('longitude must be finite');
  }
  return ((value + 180) % 360 + 360) % 360 - 180;
}

function buildConfigHash(config: CanonicalHexGlobeConfig): string {
  return [
    config.boardId,
    config.curveUDeg,
    config.curveVDeg,
    config.rowCount,
    config.equatorColumns,
    config.minimumColumnsPerRow,
    config.poleMinScale,
    config.sphereRadius ?? 1,
  ].join(':');
}

function toSurfacePoint(
  lat: number,
  lon: number,
  sphereRadius: number
): HexTerritoryCellPoint {
  const latRadians = toRadians(lat);
  const lonRadians = toRadians(lon);
  const cosLat = Math.cos(latRadians);

  return {
    x: sphereRadius * cosLat * Math.cos(lonRadians),
    y: sphereRadius * Math.sin(latRadians),
    z: sphereRadius * cosLat * Math.sin(lonRadians),
  };
}

function shortestWrappedDistance(a: number, b: number): number {
  const delta = Math.abs(a - b);
  return Math.min(delta, 360 - delta);
}

function pointDistance(
  left: HexTerritoryCellPoint,
  right: HexTerritoryCellPoint
): number {
  const dx = left.x - right.x;
  const dy = left.y - right.y;
  const dz = left.z - right.z;
  return Math.sqrt(dx * dx + dy * dy + dz * dz);
}

function columnCountForLatitude(
  latitude: number,
  config: CanonicalHexGlobeConfig
): number {
  const cosScale = Math.abs(Math.cos(toRadians(latitude)));
  const scaled = Math.max(config.poleMinScale, cosScale);
  return Math.max(
    config.minimumColumnsPerRow,
    Math.round(config.equatorColumns * scaled)
  );
}

function validateGlobeConfig(config: CanonicalHexGlobeConfig): void {
  if (typeof config.boardId !== 'string' || config.boardId.length === 0 || config.boardId.length > 128) {
    throw new RangeError('boardId must contain between 1 and 128 characters');
  }
  if (!Number.isFinite(config.curveUDeg) || !Number.isFinite(config.curveVDeg)) {
    throw new RangeError('globe curves must be finite');
  }
  if (!Number.isSafeInteger(config.rowCount) || config.rowCount < 1 || config.rowCount > MAX_TERRITORY_CELLS) {
    throw new RangeError(`rowCount must be an integer from 1 to ${MAX_TERRITORY_CELLS}`);
  }
  if (!Number.isSafeInteger(config.equatorColumns) || config.equatorColumns < 1 || config.equatorColumns > MAX_TERRITORY_CELLS) {
    throw new RangeError(`equatorColumns must be an integer from 1 to ${MAX_TERRITORY_CELLS}`);
  }
  if (!Number.isSafeInteger(config.minimumColumnsPerRow) || config.minimumColumnsPerRow < 1 || config.minimumColumnsPerRow > config.equatorColumns) {
    throw new RangeError('minimumColumnsPerRow must be between 1 and equatorColumns');
  }
  if (!Number.isFinite(config.poleMinScale) || config.poleMinScale < 0 || config.poleMinScale > 1) {
    throw new RangeError('poleMinScale must be between 0 and 1');
  }
  const sphereRadius = config.sphereRadius ?? 1;
  if (!Number.isFinite(sphereRadius) || sphereRadius <= 0) {
    throw new RangeError('sphereRadius must be a positive finite number');
  }
}

function createRowPlans(config: CanonicalHexGlobeConfig): GlobeRowPlan[] {
  const plans = new Array<GlobeRowPlan>(config.rowCount);
  let totalCells = 0;
  for (let rowIndex = 0; rowIndex < config.rowCount; rowIndex += 1) {
    const progress = config.rowCount <= 1 ? 0 : rowIndex / (config.rowCount - 1);
    const latitude = -90 + progress * 180;
    const columnCount = columnCountForLatitude(latitude, config);
    totalCells += columnCount;
    if (totalCells > MAX_TERRITORY_CELLS) {
      throw new RangeError(`globe exceeds ${MAX_TERRITORY_CELLS} cells`);
    }
    const longitudeStep = 360 / columnCount;
    plans[rowIndex] = {
      latitude,
      columnCount,
      longitudeStep,
      longitudeOffset: rowIndex % 2 === 0 ? 0 : longitudeStep / 2,
    };
  }
  return plans;
}

function getCachedBoard(configHash: string): HexTerritoryBoard | undefined {
  const entry = boardCache.get(configHash);
  if (entry === undefined) return undefined;
  const now = Date.now();
  if (entry.expiresAt > now) {
    boardCache.delete(configHash);
    boardCache.set(configHash, { board: entry.board, expiresAt: now + BOARD_CACHE_TTL_MS });
    return entry.board;
  }
  if (entry.expiresAt <= now) {
    boardCache.delete(configHash);
  }
  return undefined;
}

function cacheBoard(configHash: string, board: HexTerritoryBoard): void {
  for (const [key, cached] of boardCache) {
    if (cached.expiresAt <= Date.now()) boardCache.delete(key);
  }
  let cachedCellCount = 0;
  for (const cached of boardCache.values()) cachedCellCount += cached.board.cells.length;
  while (
    boardCache.size >= MAX_BOARD_CACHE_ENTRIES ||
    cachedCellCount + board.cells.length > MAX_CACHED_TERRITORY_CELLS
  ) {
    const oldestKey = boardCache.keys().next().value;
    if (oldestKey === undefined) break;
    const oldest = boardCache.get(oldestKey);
    cachedCellCount -= oldest?.board.cells.length ?? 0;
    boardCache.delete(oldestKey);
  }
  boardCache.set(configHash, { board, expiresAt: Date.now() + BOARD_CACHE_TTL_MS });
}

function findClosestColumns(
  rowCells: HexTerritoryCell[],
  lon: number
): HexTerritoryCell[] {
  const first = rowCells[0];
  if (!first || rowCells.length === 0) return [];
  const columnCount = first.columnCount;
  const step = 360 / columnCount;
  const offset = ((lon - first.lon) % 360 + 360) % 360;
  const lowerIndex = Math.floor(offset / step);
  const candidateIndices = new Set<number>();
  for (const delta of [-1, 0, 1, 2]) {
    candidateIndices.add((lowerIndex + delta + columnCount) % columnCount);
  }

  const candidates: Array<{ cell: HexTerritoryCell; distance: number }> = [];
  for (const index of candidateIndices) {
    const cell = rowCells[index];
    if (!cell) continue;
    candidates.push({ cell, distance: shortestWrappedDistance(cell.lon, lon) });
  }
  return candidates.sort((left, right) => left.distance - right.distance)
    .slice(0, 3)
    .map(({ cell }) => cell);
}

function buildGlobeRow(
  plan: GlobeRowPlan,
  rowIndex: number,
  boardId: string,
  sphereRadius: number
): HexTerritoryCell[] {
  if (!Number.isSafeInteger(plan.columnCount) || plan.columnCount < 1 || plan.columnCount > MAX_TERRITORY_CELLS) {
    throw new RangeError('row column count is outside the supported allocation bound');
  }
  const rowCells = new Array<HexTerritoryCell>(plan.columnCount);
  for (let columnIndex = 0; columnIndex < plan.columnCount; columnIndex += 1) {
    const lon = normalizeLongitude(-180 + plan.longitudeOffset + columnIndex * plan.longitudeStep + plan.longitudeStep / 2);
    rowCells[columnIndex] = {
      cellId: `${boardId}:r${rowIndex}:c${columnIndex}`,
      rowIndex,
      columnIndex,
      columnCount: plan.columnCount,
      lat: plan.latitude,
      lon,
      surfacePoint: toSurfacePoint(plan.latitude, lon, sphereRadius),
      neighborCellIds: [],
    };
  }
  return rowCells;
}

function buildNeighbors(
  cell: HexTerritoryCell,
  rows: HexTerritoryCell[][]
): string[] {
  const currentRow = rows[cell.rowIndex] ?? [];
  const neighborIds = new Set<string>();
  const sameRowCount = currentRow.length;

  if (sameRowCount > 1) {
    const left =
      currentRow[(cell.columnIndex - 1 + sameRowCount) % sameRowCount] ?? null;
    const right = currentRow[(cell.columnIndex + 1) % sameRowCount] ?? null;
    if (left) {
      neighborIds.add(left.cellId);
    }
    if (right) {
      neighborIds.add(right.cellId);
    }
  }

  const adjacentRows = [cell.rowIndex - 1, cell.rowIndex + 1];
  for (const rowIndex of adjacentRows) {
    const row = rows[rowIndex] ?? [];
    for (const adjacent of findClosestColumns(row, cell.lon)) {
      neighborIds.add(adjacent.cellId);
    }
  }

  return Array.from(neighborIds);
}

/**
 * Handles the hexgrid 3d generate Canonical Hex Globe workflow.
 */
export function generateCanonicalHexGlobe(
  config: CanonicalHexGlobeConfig
): HexTerritoryBoard {
  validateGlobeConfig(config);
  const configHash = buildConfigHash(config);
  const cached = getCachedBoard(configHash);
  if (cached) {
    return cached;
  }

  const sphereRadius = config.sphereRadius ?? 1;
  const rowPlans = createRowPlans(config);
  const rows = new Array<HexTerritoryCell[]>(rowPlans.length);

  for (let rowIndex = 0; rowIndex < rowPlans.length; rowIndex += 1) {
    const plan = rowPlans[rowIndex];
    if (!plan) continue;
    rows[rowIndex] = buildGlobeRow(plan, rowIndex, config.boardId, sphereRadius);
  }

  for (const row of rows) {
    if (!row) continue;
    for (const cell of row) {
      if (!cell) continue;
      cell.neighborCellIds = buildNeighbors(cell, rows);
    }
  }

  const board: HexTerritoryBoard = {
    boardId: config.boardId,
    config,
    configHash,
    cells: rows.flat(),
  };
  cacheBoard(configHash, board);
  return board;
}

/**
 * Handles the hexgrid 3d calculate Auto Tile Radius By Row workflow.
 */
function minimumSameRowDistance(row: readonly HexTerritoryCell[]): number {
  let minimum = Number.POSITIVE_INFINITY;
  if (row.length > 1) {
    for (let columnIndex = 0; columnIndex < row.length; columnIndex += 1) {
      const current = row[columnIndex];
      const next = row[(columnIndex + 1) % row.length];
      if (current && next) {
        minimum = Math.min(minimum, pointDistance(current.surfacePoint, next.surfacePoint));
      }
    }
  }
  return minimum;
}

function minimumAdjacentRowDistance(
  rowIndex: number,
  row: readonly HexTerritoryCell[],
  cellById: ReadonlyMap<string, HexTerritoryCell>
): number {
  let minimum = Number.POSITIVE_INFINITY;
  for (const cell of row) {
    for (const neighborId of cell.neighborCellIds) {
      const neighbor = cellById.get(neighborId);
      if (neighbor && Math.abs(neighbor.rowIndex - rowIndex) === 1) {
        minimum = Math.min(minimum, pointDistance(cell.surfacePoint, neighbor.surfacePoint));
      }
    }
  }
  return minimum;
}

function safeTileRadius(minimumSameRowDistance: number, minimumAdjacentRowDistance: number): number {
  const horizontalRadius = Number.isFinite(minimumSameRowDistance)
    ? minimumSameRowDistance / HEX_HORIZONTAL_RADIUS_RATIO
    : Number.POSITIVE_INFINITY;
  const verticalRadius = Number.isFinite(minimumAdjacentRowDistance)
    ? minimumAdjacentRowDistance / HEX_VERTICAL_RADIUS_RATIO
    : Number.POSITIVE_INFINITY;
  const unconstrainedRadius = Math.min(horizontalRadius, verticalRadius);
  return Number.isFinite(unconstrainedRadius) && unconstrainedRadius > 0
    ? unconstrainedRadius * TERRITORY_TILE_RADIUS_SAFETY_MARGIN
    : 0;
}

export function calculateAutoTileRadiusByRow(
  cells: readonly HexTerritoryCell[]
): Map<number, number> {
  if (cells.length > MAX_TERRITORY_CELLS) {
    throw new RangeError(`radius calculation exceeds ${MAX_TERRITORY_CELLS} cells`);
  }
  const rowMap = new Map<number, HexTerritoryCell[]>();
  const cellById = new Map<string, HexTerritoryCell>();

  for (const cell of cells) {
    const row = rowMap.get(cell.rowIndex);
    if (row) {
      row.push(cell);
    } else {
      rowMap.set(cell.rowIndex, [cell]);
    }
    cellById.set(cell.cellId, cell);
  }

  const radiusByRow = new Map<number, number>();

  for (const [rowIndex, unsortedRow] of rowMap.entries()) {
    const row = [...unsortedRow].sort(
      (left, right) => left.columnIndex - right.columnIndex
    );
    radiusByRow.set(
      rowIndex,
      safeTileRadius(minimumSameRowDistance(row), minimumAdjacentRowDistance(rowIndex, row, cellById))
    );
  }

  return radiusByRow;
}
