import type { StationDto } from '@vpm/shared';

export const ROOT_PARENT_VALUE = '__ROOT__';

export interface StationTreeNode {
  station: StationDto;
  depth: number;
  isScopeRoot: boolean;
  children: StationTreeNode[];
}

export interface ParentOption {
  value: string;
  label: string;
}

export interface ResolveParentOptionsParams {
  stations: readonly StationDto[];
  allStations: boolean;
  mode: 'create' | 'edit';
  editingStation?: StationDto | null;
  rootLabel: string;
  outsideScopeLabel: (parentId: number) => string;
}

export function buildStationTree(stations: readonly StationDto[]): StationTreeNode[] {
  const byId = new Map<number, StationDto>();
  const childrenByParent = new Map<number, StationDto[]>();

  for (const station of stations) {
    byId.set(station.id, station);
  }

  const roots: StationDto[] = [];
  for (const station of stations) {
    if (station.parent_id === null || !byId.has(station.parent_id)) {
      roots.push(station);
    } else {
      const siblings = childrenByParent.get(station.parent_id);
      if (siblings) {
        siblings.push(station);
      } else {
        childrenByParent.set(station.parent_id, [station]);
      }
    }
  }

  const visited = new Set<number>();

  const buildNode = (station: StationDto, depth: number): StationTreeNode => {
    visited.add(station.id);
    const isScopeRoot = station.parent_id !== null && !byId.has(station.parent_id);
    const directChildren = childrenByParent.get(station.id) ?? [];
    const children: StationTreeNode[] = [];

    for (const child of directChildren) {
      if (!visited.has(child.id)) {
        children.push(buildNode(child, depth + 1));
      }
    }

    return {
      station,
      depth,
      isScopeRoot,
      children,
    };
  };

  const result: StationTreeNode[] = [];
  for (const root of roots) {
    if (!visited.has(root.id)) {
      result.push(buildNode(root, 0));
    }
  }

  // Fallback for any disconnected cycle nodes so no station is silently dropped.
  for (const station of stations) {
    if (!visited.has(station.id)) {
      result.push(buildNode(station, 0));
    }
  }

  return result;
}

export function collectStationTreeIds(nodes: readonly StationTreeNode[]): number[] {
  const ids: number[] = [];
  const walk = (items: readonly StationTreeNode[]) => {
    for (const node of items) {
      ids.push(node.station.id);
      if (node.children.length > 0) {
        walk(node.children);
      }
    }
  };
  walk(nodes);
  return ids;
}

export function collectBranchStationIds(nodes: readonly StationTreeNode[]): number[] {
  const ids: number[] = [];
  const walk = (items: readonly StationTreeNode[]) => {
    for (const node of items) {
      if (node.children.length > 0) {
        ids.push(node.station.id);
        walk(node.children);
      }
    }
  };
  walk(nodes);
  return ids;
}

export function collectDescendantIds(stations: readonly StationDto[], rootId: number): Set<number> {
  const childrenByParent = new Map<number, number[]>();
  for (const station of stations) {
    if (station.parent_id !== null) {
      const list = childrenByParent.get(station.parent_id);
      if (list) {
        list.push(station.id);
      } else {
        childrenByParent.set(station.parent_id, [station.id]);
      }
    }
  }

  const descendants = new Set<number>();
  const stack: number[] = [...(childrenByParent.get(rootId) ?? [])];
  while (stack.length > 0) {
    const current = stack.pop()!;
    if (descendants.has(current) || current === rootId) {
      continue;
    }
    descendants.add(current);
    const next = childrenByParent.get(current);
    if (next) {
      for (const childId of next) {
        if (!descendants.has(childId)) {
          stack.push(childId);
        }
      }
    }
  }
  return descendants;
}

export function filterStationTree(
  nodes: readonly StationTreeNode[],
  rawQuery: string,
): StationTreeNode[] {
  const normalized = rawQuery.trim().toLocaleLowerCase();
  if (normalized.length === 0) {
    return [...nodes];
  }

  const matchesSelf = (station: StationDto): boolean => {
    const haystack = [station.name, station.province ?? '', station.city ?? '']
      .join(' ')
      .toLocaleLowerCase();
    return haystack.includes(normalized);
  };

  const filterNodes = (items: readonly StationTreeNode[]): StationTreeNode[] => {
    const kept: StationTreeNode[] = [];
    for (const node of items) {
      const filteredChildren = filterNodes(node.children);
      if (matchesSelf(node.station) || filteredChildren.length > 0) {
        kept.push({
          ...node,
          children: filteredChildren,
        });
      }
    }
    return kept;
  };

  return filterNodes(nodes);
}

export function resolveStationParentOptions({
  stations,
  allStations,
  mode,
  editingStation,
  rootLabel,
  outsideScopeLabel,
}: ResolveParentOptionsParams): { options: ParentOption[]; hasExternalParent: boolean } {
  const byId = new Map<number, StationDto>();
  for (const station of stations) {
    byId.set(station.id, station);
  }

  const options: ParentOption[] = [];
  if (allStations) {
    options.push({
      value: ROOT_PARENT_VALUE,
      label: rootLabel,
    });
  }

  let hasExternalParent = false;
  const excludedIds = new Set<number>();

  if (mode === 'edit' && editingStation) {
    excludedIds.add(editingStation.id);
    for (const descendantId of collectDescendantIds(stations, editingStation.id)) {
      excludedIds.add(descendantId);
    }

    if (editingStation.parent_id !== null && !byId.has(editingStation.parent_id)) {
      hasExternalParent = true;
      options.push({
        value: String(editingStation.parent_id),
        label: outsideScopeLabel(editingStation.parent_id),
      });
    }
  }

  for (const station of stations) {
    if (!excludedIds.has(station.id)) {
      options.push({
        value: String(station.id),
        label: station.name,
      });
    }
  }

  return { options, hasExternalParent };
}
