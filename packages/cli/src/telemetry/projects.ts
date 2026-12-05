import { randomUUID } from 'node:crypto';
import { realpath } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, join, parse, relative, resolve, sep } from 'node:path';
import type { FinalizationScope } from './budget.js';
import { ZERO_ID, type AttemptOrigin } from './contract.js';
import type { TelemetryTracker } from './context.js';
import type { ConsentSession, KnownProject, ProjectAttempt, TelemetryState } from './state.js';

export interface ProjectPathOptions {
  platform?: NodeJS.Platform;
  home?: string;
  scope?: FinalizationScope;
}

export function newProjectAttempt(
  tracker: TelemetryTracker,
  origin: AttemptOrigin = 'new_project'
): ProjectAttempt | undefined {
  if (!tracker.debug && (!tracker.enabled || !tracker.workflowEnabled)) return undefined;
  const attempt: ProjectAttempt = {
    id: tracker.debug ? ZERO_ID : randomUUID(),
    generation: tracker.debug ? ZERO_ID : randomUUID(),
    origin,
    createdAt: new Date().toISOString(),
  };
  tracker.setAttempt(attempt);
  return attempt;
}

function folded(path: string, platform = process.platform): string {
  return platform === 'win32' || platform === 'darwin' ? path.toLowerCase() : path;
}

function expired(options: ProjectPathOptions): boolean {
  return (
    options.scope?.signal.aborted === true ||
    (options.scope !== undefined && performance.now() >= options.scope.deadline)
  );
}

export async function canonicalProjectPath(
  path: string,
  options: ProjectPathOptions = {}
): Promise<string | undefined> {
  const suffix: string[] = [];
  let parent = resolve(path);
  for (let level = 0; level <= 10 && !expired(options); level++) {
    try {
      const canonical = await realpath(parent);
      if (expired(options)) return undefined;
      return folded(resolve(canonical, ...suffix), options.platform);
    } catch (error) {
      if (!(error instanceof Error) || !('code' in error) || error.code !== 'ENOENT')
        return undefined;
      const next = dirname(parent);
      if (next === parent) return undefined;
      suffix.unshift(basename(parent));
      parent = next;
    }
  }
  return undefined;
}

async function eligibleRoot(root: string, options: ProjectPathOptions): Promise<boolean> {
  if (parse(root).root === root) return false;
  const home = await canonicalProjectPath(options.home ?? homedir(), options);
  return home !== undefined && root !== home && !expired(options);
}

interface PersistingTracker extends TelemetryTracker {
  readonly state: TelemetryState;
  readonly session: ConsentSession;
}

function persistable(
  tracker: TelemetryTracker,
  options: ProjectPathOptions
): tracker is PersistingTracker {
  return (
    tracker.enabled &&
    tracker.workflowEnabled &&
    !tracker.debug &&
    tracker.state !== undefined &&
    tracker.session !== undefined &&
    !expired(options)
  );
}

function attemptOf(project: KnownProject): ProjectAttempt {
  return {
    id: project.id,
    generation: project.generation,
    origin: project.origin,
    createdAt: project.createdAt,
    ...(project.boundary ? { boundary: project.boundary } : {}),
  };
}

export async function bindProjectAttempt(
  tracker: TelemetryTracker,
  target: string,
  options: ProjectPathOptions = {}
): Promise<ProjectAttempt | undefined> {
  if (tracker.debug) return tracker.attempt;
  if (!persistable(tracker, options) || !tracker.attempt?.generation) return undefined;
  try {
    const root = await canonicalProjectPath(target, options);
    if (!root || !(await eligibleRoot(root, options))) return undefined;
    const attempt = tracker.attempt;
    if (!attempt?.generation) return undefined;
    const project: KnownProject = { ...attempt, root, generation: attempt.generation };
    return await tracker.state.update(
      tracker.session,
      (data): ProjectAttempt => {
        const projects = (data.projects ?? []).filter((known: KnownProject) => known.root !== root);
        projects.push(project);
        projects.sort(
          (a: KnownProject, b: KnownProject): number =>
            Date.parse(a.createdAt) - Date.parse(b.createdAt)
        );
        data.projects = projects.slice(-50);
        return attemptOf(project);
      },
      options.scope
    );
  } catch {
    return undefined;
  }
}

function matchingProjects(
  projects: readonly KnownProject[],
  cwd: string,
  options: ProjectPathOptions
): KnownProject[] {
  const parents = new Set<string>();
  let parent = cwd;
  for (let level = 0; level <= 10; level++) {
    parents.add(parent);
    const next = dirname(parent);
    if (next === parent) break;
    parent = next;
  }
  return projects.filter((project: KnownProject) =>
    parents.has(folded(project.root, options.platform))
  );
}

export async function findProjectAttempt(
  tracker: TelemetryTracker,
  cwd: string,
  options: ProjectPathOptions = {}
): Promise<ProjectAttempt | undefined> {
  if (!persistable(tracker, options)) return undefined;
  try {
    const data = await tracker.state.read(tracker.session);
    if (!data?.projects?.length || expired(options)) return undefined;
    const canonical = await canonicalProjectPath(cwd, options);
    if (!canonical || !(await eligibleRoot(canonical, options))) return undefined;
    const matches = matchingProjects(data.projects, canonical, options);
    return matches.length === 1 ? attemptOf(matches[0]) : undefined;
  } catch {
    return undefined;
  }
}

function contains(root: string, path: string): boolean {
  const child = relative(root, path);
  return child === '' || (!isAbsolute(child) && child !== '..' && !child.startsWith(`..${sep}`));
}

export async function bindCredentialsProject(
  tracker: TelemetryTracker,
  destination: string | undefined,
  cwd: string,
  options: ProjectPathOptions = {}
): Promise<ProjectAttempt | undefined> {
  if (tracker.debug) return tracker.attempt;
  if (!destination || !persistable(tracker, options)) return undefined;
  try {
    const data = await tracker.state.read(tracker.session);
    if (!data || expired(options)) return undefined;
    const root = await canonicalProjectPath(cwd, options);
    if (!root || !(await eligibleRoot(root, options))) return undefined;
    const known = data.projects ?? [];
    const matches = matchingProjects(known, root, options);
    if (matches.length) return matches.length === 1 ? attemptOf(matches[0]) : undefined;
    if (
      known.some((project: KnownProject) => contains(folded(project.root, options.platform), root))
    )
      return undefined;
    const file = await canonicalProjectPath(
      isAbsolute(destination) ? destination : join(cwd, destination),
      options
    );
    if (!file || file === root || !contains(root, file)) return undefined;
    newProjectAttempt(tracker, 'existing_project');
    return await bindProjectAttempt(tracker, root, options);
  } catch {
    return undefined;
  }
}
