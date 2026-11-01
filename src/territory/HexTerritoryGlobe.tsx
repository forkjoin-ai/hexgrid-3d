/* eslint-disable react/no-unknown-property */
import type * as React from '@a0n/raect';
import { useEffect, useMemo, useRef } from '@a0n/raect';
import type { ThreeEvent } from '@a0n/aeon-3d/fiber';
import {
  Color,
  CircleGeometry,
  InstancedMesh,
  Matrix4,
  Object3D,
} from '@a0n/aeon-3d/three';
import {
  calculateAutoTileRadiusByRow,
  type HexTerritoryAffiliation,
  type HexTerritoryAllianceBinding,
  type HexTerritoryCell,
  type HexTerritoryRallyMarker,
} from './globe';

export interface HexTerritoryGlobeProps {
  cells: HexTerritoryCell[];
  selectedCellId?: string | null;
  hoverCellId?: string | null;
  claimedCellIds?: Iterable<string>;
  lockedCellIds?: Iterable<string>;
  colorsByCellId?: Record<string, string>;
  affiliationByCellId?: Record<string, HexTerritoryAffiliation>;
  allianceBindings?: HexTerritoryAllianceBinding[];
  rallyMarkers?: HexTerritoryRallyMarker[];
  tileRadius?: number;
  onSelectCell?: (cell: HexTerritoryCell) => void;
  onHoverCell?: (cell: HexTerritoryCell | null) => void;
}

function asSet(values: Iterable<string> | undefined): Set<string> {
  return values ? new Set(values) : new Set<string>();
}

type MeshLayerProps = Pick<
  HexTerritoryGlobeProps,
  | 'cells'
  | 'selectedCellId'
  | 'hoverCellId'
  | 'colorsByCellId'
  | 'affiliationByCellId'
  | 'tileRadius'
  | 'onSelectCell'
  | 'onHoverCell'
> & { claimed: ReadonlySet<string>; locked: ReadonlySet<string> };

function getTileColor(cell: HexTerritoryCell, props: MeshLayerProps): string {
  if (props.locked.has(cell.cellId)) return '#23345c';
  const explicit = props.colorsByCellId?.[cell.cellId];
  if (explicit) return explicit;
  if (props.selectedCellId === cell.cellId) return '#7ee7ff';
  if (props.hoverCellId === cell.cellId) return '#59d0ff';
  const affiliation = props.affiliationByCellId?.[cell.cellId] ?? 'neutral';
  if (affiliation === 'self') return '#7ee7ff';
  if (affiliation === 'ally') return '#63f2c6';
  if (affiliation === 'hostile') return '#ff9675';
  return props.claimed.has(cell.cellId) ? '#63f2c6' : '#1f2a4a';
}

function updateMeshInstances(
  mesh: InstancedMesh,
  cells: HexTerritoryCell[],
  props: MeshLayerProps,
  autoTileRadiusByRow: Map<number, number> | undefined,
  workingObject: Object3D
): void {
  const matrix = new Matrix4();
  for (let index = 0; index < cells.length; index += 1) {
    const cell = cells[index];
    if (!cell) continue;
    const point = cell.surfacePoint;
    const effectiveTileRadius = props.tileRadius ?? autoTileRadiusByRow?.get(cell.rowIndex) ?? 0;
    workingObject.position.set(point.x, point.y, point.z);
    workingObject.lookAt(point.x * 2, point.y * 2, point.z * 2);
    workingObject.scale.setScalar(effectiveTileRadius);
    workingObject.updateMatrix();
    matrix.copy(workingObject.matrix);
    mesh.setMatrixAt(index, matrix);
    mesh.setColorAt(index, new Color(getTileColor(cell, props)));
  }
  mesh.instanceMatrix.needsUpdate = true;
  if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
}

function useHexTerritoryInstances(
  props: MeshLayerProps,
  autoTileRadiusByRow: Map<number, number> | undefined
): {
  meshRef: React.MutableRefObject<InstancedMesh | null>;
  geometry: CircleGeometry;
  onClick: (event: ThreeEvent<MouseEvent>) => void;
  onPointerMove: (event: ThreeEvent<PointerEvent>) => void;
  onPointerOut: () => void;
} {
  const meshRef = useRef<InstancedMesh | null>(null);
  const geometry = useMemo(() => new CircleGeometry(1, 6), []);
  const workingObject = useMemo(() => new Object3D(), []);

  useEffect(() => {
    const mesh = meshRef.current;
    if (mesh) updateMeshInstances(mesh, props.cells, props, autoTileRadiusByRow, workingObject);
  }, [props, autoTileRadiusByRow, workingObject]);

  const onClick = (event: ThreeEvent<MouseEvent>): void => {
    const index = event.instanceId;
    const cell = typeof index === 'number' ? props.cells[index] : undefined;
    if (cell) props.onSelectCell?.(cell);
  };
  const onPointerMove = (event: ThreeEvent<PointerEvent>): void => {
    const index = event.instanceId;
    const cell = typeof index === 'number' ? props.cells[index] : undefined;
    props.onHoverCell?.(cell ?? null);
  };
  const onPointerOut = (): void => props.onHoverCell?.(null);
  return { meshRef, geometry, onClick, onPointerMove, onPointerOut };
}

function HexTerritoryMeshLayer({
  props,
  autoTileRadiusByRow,
}: {
  props: MeshLayerProps;
  autoTileRadiusByRow: Map<number, number> | undefined;
}): React.JSX.Element {
  const { meshRef, geometry, onClick, onPointerMove, onPointerOut } =
    useHexTerritoryInstances(props, autoTileRadiusByRow);
  return (
    <instancedMesh
      ref={meshRef}
      args={[geometry, undefined, props.cells.length] as const}
      onClick={onClick}
      onPointerMove={onPointerMove}
      onPointerOut={onPointerOut}
    >
      <meshStandardMaterial transparent opacity={0.92} metalness={0.14} roughness={0.42} />
    </instancedMesh>
  );
}

function RallyMarkers({
  markers,
  cellById,
}: {
  markers: HexTerritoryRallyMarker[];
  cellById: ReadonlyMap<string, HexTerritoryCell>;
}): React.JSX.Element[] {
  return markers.flatMap((marker) => {
    const cell = cellById.get(marker.cellId);
    if (!cell) return [];
    const intensity = Math.max(0.35, Math.min(marker.intensity ?? 1, 2));
    const point = cell.surfacePoint;
    const color = marker.directive === 'surge'
      ? '#ffc857'
      : marker.directive === 'fortify'
        ? '#7ee7ff'
        : marker.directive === 'support'
          ? '#63f2c6'
          : '#c9d4ff';
    return [
      <mesh
        key={`${marker.cellId}:${marker.directive}`}
        position={[point.x * 1.015, point.y * 1.015, point.z * 1.015]}
      >
        <sphereGeometry args={[0.028 * intensity, 10, 10] as const} />
        <meshBasicMaterial color={color} />
      </mesh>,
    ];
  });
}

function AllianceHalos({
  bindings,
  cellById,
}: {
  bindings: HexTerritoryAllianceBinding[];
  cellById: ReadonlyMap<string, HexTerritoryCell>;
}): React.JSX.Element[] {
  return bindings.flatMap((binding) => binding.rootCellIds.flatMap((cellId) => {
    const cell = cellById.get(cellId);
    if (!cell) return [];
    const point = cell.surfacePoint;
    return [
      <mesh
        key={`${binding.phyleId}:${cellId}:halo`}
        position={[point.x * 1.005, point.y * 1.005, point.z * 1.005]}
      >
        <sphereGeometry args={[0.018, 8, 8] as const} />
        <meshBasicMaterial color="#7ee7ff" transparent opacity={0.75} />
      </mesh>,
    ];
  }));
}

/**
 * Renders the Hex Territory Globe view.
 */
export function HexTerritoryGlobe({
  cells,
  selectedCellId = null,
  hoverCellId = null,
  claimedCellIds,
  lockedCellIds,
  colorsByCellId,
  affiliationByCellId,
  allianceBindings,
  rallyMarkers,
  tileRadius,
  onSelectCell,
  onHoverCell,
}: HexTerritoryGlobeProps): React.JSX.Element {
  const claimed = useMemo(() => asSet(claimedCellIds), [claimedCellIds]);
  const locked = useMemo(() => asSet(lockedCellIds), [lockedCellIds]);
  const cellById = useMemo(
    () => new Map(cells.map((cell) => [cell.cellId, cell])),
    [cells]
  );
  const autoTileRadiusByRow = useMemo(
    () =>
      tileRadius === undefined ? calculateAutoTileRadiusByRow(cells) : undefined,
    [cells, tileRadius]
  );

  const meshProps = useMemo<MeshLayerProps>(
    () => ({
      cells,
      selectedCellId,
      hoverCellId,
      colorsByCellId,
      affiliationByCellId,
      tileRadius,
      onSelectCell,
      onHoverCell,
      claimed,
      locked,
    }),
    [cells, selectedCellId, hoverCellId, colorsByCellId, affiliationByCellId, tileRadius, onSelectCell, onHoverCell, claimed, locked]
  );
  return (
    <>
      <HexTerritoryMeshLayer props={meshProps} autoTileRadiusByRow={autoTileRadiusByRow} />
      <RallyMarkers markers={rallyMarkers ?? []} cellById={cellById} />
      <AllianceHalos bindings={allianceBindings ?? []} cellById={cellById} />
    </>
  );
}
