import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  account: vi.fn(), ensureAz: vi.fn(), tenant: vi.fn(), warn: vi.fn(),
}));
vi.mock('../src/auth/index.js', () => ({ getAccount: mocks.account }));
vi.mock('../src/utils/az.js', () => ({ ensureAz: mocks.ensureAz }));
vi.mock('../src/utils/az-prompts.js', () => ({ ensureTenantMatch: mocks.tenant }));
vi.mock('../src/utils/logger.js', () => ({
  logger: { warn: mocks.warn, info: vi.fn(), debug: vi.fn(), error: vi.fn() },
}));

beforeEach(() => {
  vi.resetModules();
  vi.resetAllMocks();
  mocks.account.mockResolvedValue({ tenantId: 'tenant' });
});

describe('agent account preflight warning', () => {
  it('warns once across composed commands but checks authentication and tenant every time', async () => {
    const { requireAgentAccount } = await import('../src/commands/agent/shared.js');
    await requireAgentAccount();
    await requireAgentAccount();
    await requireAgentAccount();
    expect(mocks.warn).toHaveBeenCalledTimes(1);
    expect(mocks.account).toHaveBeenCalledTimes(3);
    expect(mocks.ensureAz).toHaveBeenCalledTimes(3);
    expect(mocks.tenant).toHaveBeenCalledTimes(3);
    mocks.tenant.mockRejectedValueOnce(new Error('Tenant mismatch'));
    await expect(requireAgentAccount()).rejects.toThrow('Tenant mismatch');
  });

  it('does not consume the warning during a silent preflight', async () => {
    const { requireAgentAccount } = await import('../src/commands/agent/shared.js');
    await requireAgentAccount(true);
    expect(mocks.warn).not.toHaveBeenCalled();
    await requireAgentAccount();
    await requireAgentAccount(true);
    await requireAgentAccount();
    expect(mocks.warn).toHaveBeenCalledTimes(1);
  });

  it('does not consume the warning when preflight fails', async () => {
    const { requireAgentAccount } = await import('../src/commands/agent/shared.js');
    mocks.account.mockResolvedValueOnce(null);
    await expect(requireAgentAccount()).rejects.toMatchObject({ code: 'AUTH_REQUIRED' });
    expect(mocks.warn).not.toHaveBeenCalled();
    await requireAgentAccount();
    await requireAgentAccount();
    expect(mocks.warn).toHaveBeenCalledTimes(1);
  });
});
