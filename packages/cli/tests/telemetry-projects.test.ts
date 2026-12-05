import { afterEach, describe, expect, it } from 'vitest';
import { mkdir, rm, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { NOOP_TELEMETRY, setTelemetryTracker } from '../src/telemetry/context.js';
import {
  bindCredentialsProject,
  bindProjectAttempt,
  canonicalProjectPath,
  findProjectAttempt,
  newProjectAttempt,
} from '../src/telemetry/projects.js';
import { withOperation } from '../src/telemetry/operations.js';
import { workflowFixture, type WorkflowFixture } from './helpers/workflow-fixture.js';

const fixtures: WorkflowFixture[] = [];
async function setup(enabled = true): Promise<WorkflowFixture> {
  const fixture = await workflowFixture(enabled);
  fixtures.push(fixture);
  return fixture;
}
afterEach(async () => {
  setTelemetryTracker(NOOP_TELEMETRY);
  for (const fixture of fixtures.splice(0)) {
    fixture.tracker.dispose();
    await rm(fixture.root, { recursive: true, force: true });
  }
});

describe('known workflow projects', () => {
  it('creates an ephemeral attempt at intent and does not persist an unbound start', async () => {
    const fixture = await setup();
    await withOperation('project.create', {}, async () => {
      expect(fixture.tracker.attempt?.origin).toBe('new_project');
      expect((await fixture.state.read(fixture.session))?.projects).toBeUndefined();
    });
    const rows = (await fixture.state.read(fixture.session))?.queue ?? [];
    expect(rows[0].event.data.attemptId).toBeDefined();
    expect(rows[1].event.data.attemptId).toBe(rows[0].event.data.attemptId);
  });

  it('binds a not-yet-created target and recognizes its root and nested .NET folder', async () => {
    const fixture = await setup();
    const target = join(fixture.cwd, 'sample');
    const original = newProjectAttempt(fixture.tracker);
    expect(original).toBeDefined();
    const bound = await bindProjectAttempt(fixture.tracker, target);
    expect(bound?.id).toBe(original?.id);
    await mkdir(join(target, 'src', 'Sample'), { recursive: true });
    for (const cwd of [target, join(target, 'src'), join(target, 'src', 'Sample')]) {
      expect((await findProjectAttempt(fixture.tracker, cwd))?.id).toBe(original?.id);
    }
  });

  it('does not borrow the newest project for an unknown directory', async () => {
    const fixture = await setup();
    for (const name of ['first', 'second']) {
      newProjectAttempt(fixture.tracker);
      await bindProjectAttempt(fixture.tracker, join(fixture.cwd, name));
    }
    expect(await findProjectAttempt(fixture.tracker, fixture.cwd)).toBeUndefined();
  });

  it('rejects multiple matching roots rather than picking the closest', async () => {
    const fixture = await setup();
    const target = join(fixture.cwd, 'outer');
    await mkdir(join(target, 'inner', 'sub'), { recursive: true });
    newProjectAttempt(fixture.tracker);
    await bindProjectAttempt(fixture.tracker, target);
    newProjectAttempt(fixture.tracker);
    await bindProjectAttempt(fixture.tracker, join(target, 'inner'));
    expect(await findProjectAttempt(fixture.tracker, join(target, 'inner', 'sub'))).toBeUndefined();
  });

  it('limits root matching to ten parent levels', async () => {
    const fixture = await setup();
    newProjectAttempt(fixture.tracker);
    await bindProjectAttempt(fixture.tracker, fixture.cwd);
    const ten = join(fixture.cwd, ...Array<string>(10).fill('child'));
    const eleven = join(ten, 'child');
    await mkdir(eleven, { recursive: true });
    expect(await findProjectAttempt(fixture.tracker, ten)).toBeDefined();
    expect(await findProjectAttempt(fixture.tracker, eleven)).toBeUndefined();
  });

  it('canonicalizes a junction or symlink without examining project contents', async () => {
    const fixture = await setup();
    const target = join(fixture.cwd, 'target');
    const alias = join(fixture.cwd, 'alias');
    await mkdir(target);
    await symlink(target, alias, process.platform === 'win32' ? 'junction' : 'dir');
    newProjectAttempt(fixture.tracker);
    await bindProjectAttempt(fixture.tracker, target);
    expect(fixture.tracker.attempt?.id).toBeDefined();
    expect((await findProjectAttempt(fixture.tracker, alias))?.id).toBe(
      fixture.tracker.attempt?.id
    );
  });

  it('compares canonical roots case-insensitively on Windows and macOS', async () => {
    const fixture = await setup();
    const target = join(fixture.cwd, 'MixedCase');
    await mkdir(target);
    expect(await canonicalProjectPath(target, { platform: 'win32' })).toBe(target.toLowerCase());
    expect(await canonicalProjectPath(target, { platform: 'darwin' })).toBe(target.toLowerCase());
    expect(await canonicalProjectPath(target, { platform: 'linux' })).toBe(target);
  });

  it('creates an app-first root only after an inside-cwd credential write', async () => {
    const fixture = await setup();
    const destination = join(fixture.cwd, '.env');
    await writeFile(destination, '');
    const attempt = await bindCredentialsProject(fixture.tracker, destination, fixture.cwd);
    expect(attempt?.origin).toBe('existing_project');
    expect((await findProjectAttempt(fixture.tracker, fixture.cwd))?.id).toBe(attempt?.id);
  });

  it('does not create a project for external credentials, home, or a filesystem root', async () => {
    const fixture = await setup();
    const external = join(fixture.root, '.env');
    await writeFile(external, '');
    expect(await bindCredentialsProject(fixture.tracker, external, fixture.cwd)).toBeUndefined();
    const inside = join(fixture.cwd, '.env');
    await writeFile(inside, '');
    expect(
      await bindCredentialsProject(fixture.tracker, inside, fixture.cwd, { home: fixture.cwd })
    ).toBeUndefined();
    const filesystemRoot = process.platform === 'win32' ? 'C:\\' : '/';
    expect(
      await bindCredentialsProject(fixture.tracker, join(filesystemRoot, '.env'), filesystemRoot)
    ).toBeUndefined();
    expect((await fixture.state.read(fixture.session))?.projects).toBeUndefined();
  });

  it('replaces a recreated root with a new generation instead of inheriting old identity', async () => {
    const fixture = await setup();
    const first = newProjectAttempt(fixture.tracker);
    await bindProjectAttempt(fixture.tracker, fixture.cwd);
    const second = newProjectAttempt(fixture.tracker);
    await bindProjectAttempt(fixture.tracker, fixture.cwd);
    expect(second?.id).not.toBe(first?.id);
    const projects = (await fixture.state.read(fixture.session))?.projects ?? [];
    expect(projects).toHaveLength(1);
    expect(projects[0].id).toBe(second?.id);
  });

  it('caps the local store at fifty roots, dropping the oldest first', async () => {
    const fixture = await setup();
    for (let index = 0; index <= 50; index++) {
      newProjectAttempt(fixture.tracker);
      await bindProjectAttempt(fixture.tracker, join(fixture.cwd, String(index)));
    }
    const projects = (await fixture.state.read(fixture.session))?.projects ?? [];
    expect(projects).toHaveLength(50);
    expect(
      projects.some((project) => project.root.endsWith('\\0') || project.root.endsWith('/0'))
    ).toBe(false);
  });

  it('does no root resolution or state mutation when workflow collection is off', async () => {
    const fixture = await setup(false);
    const before = await fixture.state.read(fixture.session);
    expect(newProjectAttempt(fixture.tracker)).toBeUndefined();
    expect(await bindProjectAttempt(fixture.tracker, fixture.cwd)).toBeUndefined();
    expect(await findProjectAttempt(fixture.tracker, fixture.cwd)).toBeUndefined();
    expect(await bindCredentialsProject(fixture.tracker, '.env', fixture.cwd)).toBeUndefined();
    expect(await fixture.state.read(fixture.session)).toEqual(before);
  });
});
