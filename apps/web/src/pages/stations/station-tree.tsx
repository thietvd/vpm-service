import type { StationDto } from '@vpm/shared';

export const ROOT_PARENT_VALUE = '__ROOT__';

export function isUsableStation(record: unknown): record is StationDto {
  if (typeof record !== 'object' || record === null) {
    return false;
  }
  if (
    !Object.prototype.hasOwnProperty.call(record, 'province') ||
    !Object.prototype.hasOwnProperty.call(record, 'city')
  ) {
    return false;
  }
  const candidate = record as Partial<StationDto>;
  const validVersion =
    typeof candidate.version === 'number' &&
    Number.isSafeInteger(candidate.version) &&
    candidate.version >= 1;
  const validProvince = candidate.province === null || typeof candidate.province === 'string';
  const validCity = candidate.city === null || typeof candidate.city === 'string';
  return validVersion && validProvince && validCity;
}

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

/** Builds a station forest iteratively (non-recursive) from a flat StationDto[] list. */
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
  const result: StationTreeNode[] = [];

  const attachRoot = (rootStation: StationDto): void => {
    if (visited.has(rootStation.id)) {
      return;
    }
    const rootNode: StationTreeNode = {
      station: rootStation,
      depth: 0,
      isScopeRoot: rootStation.parent_id !== null && !byId.has(rootStation.parent_id),
      children: [],
    };
    visited.add(rootStation.id);
    result.push(rootNode);

    const queue: StationTreeNode[] = [rootNode];
    let head = 0;
    while (head < queue.length) {
      const current = queue[head++]!;
      const directChildren = childrenByParent.get(current.station.id);
      if (!directChildren) {
        continue;
      }
      for (const childStation of directChildren) {
        if (visited.has(childStation.id)) {
          continue;
        }
        visited.add(childStation.id);
        const childNode: StationTreeNode = {
          station: childStation,
          depth: current.depth + 1,
          isScopeRoot: false,
          children: [],
        };
        current.children.push(childNode);
        queue.push(childNode);
      }
    }
  };

  for (const root of roots) {
    attachRoot(root);
  }

  // Fallback for any disconnected cycle nodes so no station is silently dropped.
  for (const station of stations) {
    attachRoot(station);
  }

  return result;
}

/** Collects station IDs in pre-order traversal iteratively (non-recursive). */
export function collectStationTreeIds(nodes: readonly StationTreeNode[]): number[] {
  const ids: number[] = [];
  const stack: StationTreeNode[] = [];
  for (let i = nodes.length - 1; i >= 0; i -= 1) {
    stack.push(nodes[i]!);
  }
  while (stack.length > 0) {
    const node = stack.pop()!;
    ids.push(node.station.id);
    for (let i = node.children.length - 1; i >= 0; i -= 1) {
      stack.push(node.children[i]!);
    }
  }
  return ids;
}

/** Collects IDs of nodes that have children iteratively (non-recursive). */
export function collectBranchStationIds(nodes: readonly StationTreeNode[]): number[] {
  const ids: number[] = [];
  const stack: StationTreeNode[] = [];
  for (let i = nodes.length - 1; i >= 0; i -= 1) {
    stack.push(nodes[i]!);
  }
  while (stack.length > 0) {
    const node = stack.pop()!;
    if (node.children.length > 0) {
      ids.push(node.station.id);
      for (let i = node.children.length - 1; i >= 0; i -= 1) {
        stack.push(node.children[i]!);
      }
    }
  }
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

/** Filters a station tree iteratively while preserving ancestors of matching nodes. */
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

  // Post-order iterative traversal to build filtered subtrees bottom-up.
  const ordered: StationTreeNode[] = [];
  const stack: StationTreeNode[] = [];
  for (let i = nodes.length - 1; i >= 0; i -= 1) {
    stack.push(nodes[i]!);
  }
  while (stack.length > 0) {
    const current = stack.pop()!;
    ordered.push(current);
    for (let i = current.children.length - 1; i >= 0; i -= 1) {
      stack.push(current.children[i]!);
    }
  }

  const filteredByNode = new Map<StationTreeNode, StationTreeNode | null>();
  for (let i = ordered.length - 1; i >= 0; i -= 1) {
    const node = ordered[i]!;
    const keptChildren: StationTreeNode[] = [];
    for (const child of node.children) {
      const keptChild = filteredByNode.get(child);
      if (keptChild) {
        keptChildren.push(keptChild);
      }
    }
    if (matchesSelf(node.station) || keptChildren.length > 0) {
      filteredByNode.set(node, { ...node, children: keptChildren });
    } else {
      filteredByNode.set(node, null);
    }
  }

  const result: StationTreeNode[] = [];
  for (const root of nodes) {
    const keptRoot = filteredByNode.get(root);
    if (keptRoot) {
      result.push(keptRoot);
    }
  }
  return result;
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
  const nameCounts = new Map<string, number>();

  for (const station of stations) {
    byId.set(station.id, station);
    nameCounts.set(station.name, (nameCounts.get(station.name) ?? 0) + 1);
  }

  const options: ParentOption[] = [];
  const editingRootWithNullParent =
    mode === 'edit' &&
    editingStation !== null &&
    editingStation !== undefined &&
    editingStation.parent_id === null;

  if (allStations || editingRootWithNullParent) {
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
      const hasDuplicateName = (nameCounts.get(station.name) ?? 0) > 1;
      options.push({
        value: String(station.id),
        label: hasDuplicateName ? `${station.name} (#${station.id})` : station.name,
      });
    }
  }

  return { options, hasExternalParent };
}
