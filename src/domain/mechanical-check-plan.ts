import { DomainError } from "./errors.js";
import {
  CheckPackSchema,
  MechanicalSourceReferenceSchema,
  ResolvedCheckPlanEntrySchema,
  TrustedExecutionConfigProvenanceSchema,
  type CheckDefinition,
  type CheckPack,
  type MechanicalCheckSnapshot,
  type MechanicalChecksConfig,
  type MechanicalSourceReference,
  type ResolvedCheckPlanEntry,
} from "../protocol/index.js";

type CheckOverride = MechanicalChecksConfig["overrides"][number];
type TrustedExecutionConfigProvenance =
  MechanicalCheckSnapshot["trustedExecutionConfig"];

export interface ResolutionPack {
  readonly pack: CheckPack;
  readonly source: MechanicalSourceReference;
}

export interface ResolutionOverride {
  readonly override: CheckOverride;
  readonly source: MechanicalSourceReference;
}

export interface MechanicalCheckResolutionState {
  readonly applicable: boolean;
  readonly commandAvailable: boolean;
}

export interface MechanicalCheckResolutionInput {
  readonly packs: readonly ResolutionPack[];
  readonly overrides: readonly ResolutionOverride[];
  readonly states: Readonly<Record<string, MechanicalCheckResolutionState>>;
  readonly trustedExecutionConfig: TrustedExecutionConfigProvenance;
}

export interface MechanicalCheckPlan {
  readonly entries: readonly ResolvedCheckPlanEntry[];
  readonly trustedExecutionConfig: TrustedExecutionConfigProvenance;
}

interface CandidateDefinition {
  readonly definition: CheckDefinition;
  readonly source: MechanicalSourceReference;
  readonly priority: number;
}

interface MutableResolvedDefinition {
  definition: CheckDefinition;
  winningSource: MechanicalSourceReference;
  fieldSources: Record<string, MechanicalSourceReference>;
  priority: number;
  readonly replacedCheckIds: Set<string>;
  readonly deduplicatedCheckIds: Set<string>;
}

const MODE_RANK: Readonly<Record<CheckDefinition["mode"], number>> =
  Object.freeze({ off: 0, advisory: 1, blocking: 2 });

function conflict(
  reason: string,
  details: Readonly<Record<string, string>> = {},
): DomainError {
  return new DomainError(
    "MECHANICAL_CHECK_PLAN_CONFLICT",
    "The Mechanical Check Plan cannot be resolved deterministically",
    { reason, ...details },
  );
}

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function sourcePriority(source: MechanicalSourceReference["source"]): number {
  switch (source) {
    case "BUILTIN":
      return 0;
    case "REPOSITORY_NATIVE":
      return 1;
    case "TEAM":
      return 2;
  }
}

function sourceIdentity(source: MechanicalSourceReference): string {
  return JSON.stringify({
    contentHash: source.contentHash,
    packId: source.packId,
    packVersion: source.packVersion,
    source: source.source,
    sourcePath: source.sourcePath ?? null,
  });
}

function compareSources(
  left: MechanicalSourceReference,
  right: MechanicalSourceReference,
): number {
  return compareText(sourceIdentity(left), sourceIdentity(right));
}

function definitionIdentity(definition: CheckDefinition): string {
  return JSON.stringify(definition);
}

function duplicateIdentity(definition: CheckDefinition): string {
  return JSON.stringify({
    applicability: definition.applicability,
    capability: definition.capability ?? null,
    commandId: definition.commandId,
    description: definition.description ?? null,
    displayName: definition.displayName,
    language: definition.language,
    mode: definition.mode,
    parser: definition.parser,
    replaces: definition.replaces ?? null,
    required: definition.required,
    roles: definition.roles,
  });
}

function definitionFieldSources(
  definition: CheckDefinition,
  source: MechanicalSourceReference,
): Record<string, MechanicalSourceReference> {
  const fieldSources: Record<string, MechanicalSourceReference> = {
    applicability: source,
    checkId: source,
    commandId: source,
    displayName: source,
    language: source,
    mode: source,
    parser: source,
    required: source,
    roles: source,
  };
  if (definition.description !== undefined) {
    fieldSources["description"] = source;
  }
  if (definition.capability !== undefined) {
    fieldSources["capability"] = source;
  }
  if (definition.replaces !== undefined) {
    fieldSources["replaces"] = source;
  }
  return fieldSources;
}

function mergeDefinitionLayer(
  lower: CheckDefinition,
  higher: CheckDefinition,
  source: MechanicalSourceReference,
): CheckDefinition {
  const parsed = CheckPackSchema.safeParse({
    schemaVersion: "1.0",
    packId: source.packId,
    displayName: source.packId,
    packVersion: source.packVersion,
    languages: [higher.language],
    checks: [{ ...lower, ...higher }],
  });
  const definition = parsed.success ? parsed.data.checks[0] : undefined;
  if (definition === undefined) {
    throw conflict("INVALID_PACK_OVERLAY", { checkId: higher.checkId });
  }
  return definition;
}

function updatePackFieldSources(
  fieldSources: Record<string, MechanicalSourceReference>,
  higher: CheckDefinition,
  source: MechanicalSourceReference,
): void {
  fieldSources["applicability"] = source;
  fieldSources["checkId"] = source;
  fieldSources["commandId"] = source;
  fieldSources["displayName"] = source;
  fieldSources["language"] = source;
  fieldSources["mode"] = source;
  fieldSources["parser"] = source;
  fieldSources["required"] = source;
  fieldSources["roles"] = source;
  if (higher.description !== undefined) {
    fieldSources["description"] = source;
  }
  if (higher.capability !== undefined) {
    fieldSources["capability"] = source;
  }
  if (higher.replaces !== undefined) {
    fieldSources["replaces"] = source;
  }
}

function parseResolutionPack(input: ResolutionPack): ResolutionPack {
  const pack = CheckPackSchema.safeParse(input.pack);
  const source = MechanicalSourceReferenceSchema.safeParse(input.source);
  if (!pack.success || !source.success) {
    throw conflict("INVALID_RESOLUTION_INPUT");
  }
  if (
    pack.data.packId !== source.data.packId ||
    pack.data.packVersion !== source.data.packVersion
  ) {
    throw conflict("PACK_PROVENANCE_MISMATCH", {
      packId: pack.data.packId,
    });
  }
  return Object.freeze({ pack: pack.data, source: source.data });
}

function collectDefinitions(
  packs: readonly ResolutionPack[],
): ReadonlyMap<string, MutableResolvedDefinition> {
  const candidatesById = new Map<string, CandidateDefinition[]>();
  for (const input of packs.map(parseResolutionPack)) {
    const priority = sourcePriority(input.source.source);
    for (const definition of input.pack.checks) {
      const candidates = candidatesById.get(definition.checkId) ?? [];
      candidates.push({ definition, source: input.source, priority });
      candidatesById.set(definition.checkId, candidates);
    }
  }

  const resolved = new Map<string, MutableResolvedDefinition>();
  for (const checkId of [...candidatesById.keys()].sort(compareText)) {
    const candidates = candidatesById.get(checkId);
    if (candidates === undefined) {
      throw conflict("MISSING_DEFINITION_GROUP", { checkId });
    }
    candidates.sort(
      (left, right) =>
        left.priority - right.priority ||
        compareSources(left.source, right.source),
    );

    let winner: MutableResolvedDefinition | undefined;
    for (const priority of [0, 1, 2]) {
      const layer = candidates.filter(
        (candidate) => candidate.priority === priority,
      );
      if (layer.length === 0) {
        continue;
      }
      const identities = new Set(
        layer.map((candidate) => definitionIdentity(candidate.definition)),
      );
      if (identities.size !== 1) {
        throw conflict("SAME_PRECEDENCE_CONFLICT", { checkId });
      }
      const layerWinner = layer[0];
      if (layerWinner === undefined) {
        throw conflict("MISSING_DEFINITION", { checkId });
      }
      if (winner === undefined) {
        winner = {
          definition: layerWinner.definition,
          winningSource: layerWinner.source,
          fieldSources: definitionFieldSources(
            layerWinner.definition,
            layerWinner.source,
          ),
          priority: layerWinner.priority,
          replacedCheckIds: new Set<string>(),
          deduplicatedCheckIds: new Set<string>(),
        };
        continue;
      }
      winner.definition = mergeDefinitionLayer(
        winner.definition,
        layerWinner.definition,
        layerWinner.source,
      );
      winner.winningSource = layerWinner.source;
      winner.priority = layerWinner.priority;
      updatePackFieldSources(
        winner.fieldSources,
        layerWinner.definition,
        layerWinner.source,
      );
    }
    if (winner === undefined) {
      throw conflict("MISSING_DEFINITION", { checkId });
    }

    resolved.set(checkId, winner);
  }
  return resolved;
}

function overrideIdentity(override: CheckOverride): string {
  return JSON.stringify(override);
}

function mergeOverride(
  current: MutableResolvedDefinition,
  override: CheckOverride,
  source: MechanicalSourceReference,
): void {
  const mode = override.mode ?? current.definition.mode;
  const required =
    mode === "off"
      ? (override.required ?? false)
      : (override.required ?? current.definition.required);
  const merged = CheckPackSchema.safeParse({
    schemaVersion: "1.0",
    packId: source.packId,
    displayName: source.packId,
    packVersion: source.packVersion,
    languages: [override.language ?? current.definition.language],
    checks: [
      {
        ...current.definition,
        ...override,
        mode,
        required,
      },
    ],
  });
  if (!merged.success) {
    throw conflict("INVALID_TEAM_OVERRIDE", {
      checkId: current.definition.checkId,
    });
  }
  const definition = merged.data.checks[0];
  if (definition === undefined) {
    throw conflict("INVALID_TEAM_OVERRIDE", {
      checkId: current.definition.checkId,
    });
  }
  current.definition = definition;
  current.winningSource = source;
  current.priority = 3;

  if (override.displayName !== undefined) {
    current.fieldSources["displayName"] = source;
  }
  if (override.description !== undefined) {
    current.fieldSources["description"] = source;
  }
  if (override.capability !== undefined) {
    current.fieldSources["capability"] = source;
  }
  if (override.language !== undefined) {
    current.fieldSources["language"] = source;
  }
  if (override.applicability !== undefined) {
    current.fieldSources["applicability"] = source;
  }
  if (override.commandId !== undefined) {
    current.fieldSources["commandId"] = source;
  }
  if (override.mode !== undefined) {
    current.fieldSources["mode"] = source;
  }
  if (override.required !== undefined || override.mode === "off") {
    current.fieldSources["required"] = source;
  }
  if (override.roles !== undefined) {
    current.fieldSources["roles"] = source;
  }
  if (override.parser !== undefined) {
    current.fieldSources["parser"] = source;
  }
  if (override.replaces !== undefined) {
    current.fieldSources["replaces"] = source;
  }
}

function applyOverrides(
  resolved: ReadonlyMap<string, MutableResolvedDefinition>,
  inputs: readonly ResolutionOverride[],
): void {
  const overridesById = new Map<string, ResolutionOverride[]>();
  for (const input of inputs) {
    const source = MechanicalSourceReferenceSchema.safeParse(input.source);
    if (!source.success || source.data.source !== "TEAM") {
      throw conflict("INVALID_OVERRIDE_SOURCE");
    }
    const override = input.override;
    const entries = overridesById.get(override.checkId) ?? [];
    entries.push({ override, source: source.data });
    overridesById.set(override.checkId, entries);
  }

  for (const checkId of [...overridesById.keys()].sort(compareText)) {
    const current = resolved.get(checkId);
    if (current === undefined) {
      throw conflict("UNKNOWN_OVERRIDE_TARGET", { checkId });
    }
    const overrides = overridesById.get(checkId);
    if (overrides === undefined) {
      throw conflict("MISSING_OVERRIDE_GROUP", { checkId });
    }
    const identities = new Set(
      overrides.map(({ override }) => overrideIdentity(override)),
    );
    if (identities.size !== 1) {
      throw conflict("SAME_PRECEDENCE_CONFLICT", { checkId });
    }
    overrides.sort((left, right) => compareSources(left.source, right.source));
    const winner = overrides[0];
    if (winner === undefined) {
      throw conflict("MISSING_OVERRIDE", { checkId });
    }
    mergeOverride(current, winner.override, winner.source);
  }
}

function assertReplacementGraph(
  resolved: ReadonlyMap<string, MutableResolvedDefinition>,
): void {
  const graph = new Map<string, readonly string[]>();
  for (const [checkId, entry] of resolved) {
    const targets = [...new Set(entry.definition.replaces ?? [])].sort(
      compareText,
    );
    for (const target of targets) {
      const targetEntry = resolved.get(target);
      if (targetEntry === undefined) {
        throw conflict("UNKNOWN_REPLACEMENT_TARGET", { checkId, target });
      }
      if (entry.priority < targetEntry.priority) {
        throw conflict("INVALID_REPLACEMENT_PRECEDENCE", { checkId, target });
      }
    }
    graph.set(checkId, targets);
  }

  const visiting = new Set<string>();
  const visited = new Set<string>();
  const visit = (checkId: string): void => {
    if (visiting.has(checkId)) {
      throw conflict("REPLACEMENT_CYCLE", { checkId });
    }
    if (visited.has(checkId)) {
      return;
    }
    visiting.add(checkId);
    for (const target of graph.get(checkId) ?? []) {
      visit(target);
    }
    visiting.delete(checkId);
    visited.add(checkId);
  };
  for (const checkId of [...graph.keys()].sort(compareText)) {
    visit(checkId);
  }
}

function applyExplicitReplacements(
  active: Map<string, MutableResolvedDefinition>,
): void {
  assertReplacementGraph(active);
  const suppressed = new Set<string>();
  for (const checkId of [...active.keys()].sort(compareText)) {
    const entry = active.get(checkId);
    if (entry === undefined) {
      throw conflict("MISSING_REPLACER", { checkId });
    }
    for (const target of [...new Set(entry.definition.replaces ?? [])].sort(
      compareText,
    )) {
      entry.replacedCheckIds.add(target);
      suppressed.add(target);
    }
  }
  for (const checkId of suppressed) {
    active.delete(checkId);
  }
}

function applyRepositoryNativeSuppression(
  active: Map<string, MutableResolvedDefinition>,
): void {
  const nativeEntries = [...active.entries()].filter(
    ([, entry]) => entry.winningSource.source === "REPOSITORY_NATIVE",
  );
  const builtinEntries = [...active.entries()].filter(
    ([, entry]) => entry.winningSource.source === "BUILTIN",
  );
  for (const [nativeId, native] of nativeEntries.sort(([left], [right]) =>
    compareText(left, right),
  )) {
    const capability = native.definition.capability;
    if (capability === undefined) {
      continue;
    }
    for (const [builtinId, builtin] of builtinEntries) {
      if (
        active.has(builtinId) &&
        builtin.definition.capability === capability
      ) {
        native.replacedCheckIds.add(builtinId);
        active.delete(builtinId);
      }
    }
    if (!active.has(nativeId)) {
      throw conflict("NATIVE_SUPPRESSION_REMOVED_WINNER", {
        checkId: nativeId,
      });
    }
  }
}

function collapseExactDuplicates(
  active: Map<string, MutableResolvedDefinition>,
): void {
  const groups = new Map<string, [string, MutableResolvedDefinition][]>();
  for (const entry of active.entries()) {
    const identity = duplicateIdentity(entry[1].definition);
    const group = groups.get(identity) ?? [];
    group.push(entry);
    groups.set(identity, group);
  }

  for (const group of groups.values()) {
    if (group.length < 2) {
      continue;
    }
    group.sort(
      ([leftId, left], [rightId, right]) =>
        right.priority - left.priority || compareText(leftId, rightId),
    );
    const winner = group[0];
    if (winner === undefined) {
      throw conflict("MISSING_DUPLICATE_WINNER");
    }
    for (const duplicate of group.slice(1)) {
      winner[1].deduplicatedCheckIds.add(duplicate[0]);
      active.delete(duplicate[0]);
    }
  }
}

function assertNoSameCommandConflicts(
  active: ReadonlyMap<string, MutableResolvedDefinition>,
): void {
  const byCommand = new Map<string, string>();
  for (const [checkId, entry] of [...active.entries()].sort(([left], [right]) =>
    compareText(left, right),
  )) {
    const existing = byCommand.get(entry.definition.commandId);
    if (existing !== undefined) {
      throw conflict("SAME_COMMAND_CONFLICT", {
        checkId,
        commandId: entry.definition.commandId,
        conflictingCheckId: existing,
      });
    }
    byCommand.set(entry.definition.commandId, checkId);
  }
}

function normalizeTrustedProvenance(
  input: TrustedExecutionConfigProvenance,
): TrustedExecutionConfigProvenance {
  const parsed = TrustedExecutionConfigProvenanceSchema.safeParse(input);
  if (!parsed.success) {
    throw conflict("INVALID_TRUSTED_PROVENANCE");
  }
  const hashes = new Map<string, string>();
  for (const item of parsed.data.contentHashes) {
    const existing = hashes.get(item.path);
    if (existing !== undefined && existing !== item.contentHash) {
      throw conflict("CONFLICTING_CONTENT_HASH", { path: item.path });
    }
    hashes.set(item.path, item.contentHash);
  }
  return TrustedExecutionConfigProvenanceSchema.parse({
    commit: parsed.data.commit,
    baselineRule: parsed.data.baselineRule,
    contentHashes: [...hashes.entries()]
      .sort(([left], [right]) => compareText(left, right))
      .map(([path, contentHash]) => ({ path, contentHash })),
  });
}

function toPlanEntry(
  entry: MutableResolvedDefinition,
  state: MechanicalCheckResolutionState | undefined,
): ResolvedCheckPlanEntry {
  return ResolvedCheckPlanEntrySchema.parse({
    ...entry.definition,
    applicable: state?.applicable ?? false,
    commandAvailable: state?.commandAvailable ?? false,
    provenance: {
      winningSource: entry.winningSource,
      fieldSources: entry.fieldSources,
      replacedCheckIds: [...entry.replacedCheckIds].sort(compareText),
      deduplicatedCheckIds: [...entry.deduplicatedCheckIds].sort(compareText),
    },
  });
}

export function resolveMechanicalCheckPlan(
  input: MechanicalCheckResolutionInput,
): MechanicalCheckPlan {
  const active = new Map(collectDefinitions(input.packs));
  applyOverrides(active, input.overrides);
  applyExplicitReplacements(active);
  applyRepositoryNativeSuppression(active);
  collapseExactDuplicates(active);
  assertNoSameCommandConflicts(active);

  const entries = [...active.values()]
    .map((entry) => toPlanEntry(entry, input.states[entry.definition.checkId]))
    .sort(
      (left, right) =>
        MODE_RANK[left.mode] - MODE_RANK[right.mode] ||
        compareText(left.checkId, right.checkId) ||
        compareText(left.commandId, right.commandId),
    );

  return Object.freeze({
    entries: Object.freeze(entries),
    trustedExecutionConfig: normalizeTrustedProvenance(
      input.trustedExecutionConfig,
    ),
  });
}
