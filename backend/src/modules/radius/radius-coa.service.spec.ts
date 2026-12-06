import { SessionStatus } from '@prisma/client';

// radclient est invoqué via execFile : on le mocke pour capturer les arguments
// (dont le secret par-routeur) sans lancer le binaire réel.
const execFileMock = jest.fn();
jest.mock('node:child_process', () => ({
  execFile: (...args: any[]) => execFileMock(...args),
}));

import { RadiusCoaService } from './radius-coa.service';

function makeService(
  opts: { coaEnabled?: boolean; sessions?: any[] } = {},
) {
  const prisma = {
    session: {
      findMany: jest.fn().mockResolvedValue(opts.sessions ?? []),
    },
  };
  const crypto = {
    decrypt: jest.fn((v: string) => `dec(${v})`),
  };
  const config = {
    get: jest.fn((key: string) => {
      if (key === 'RADIUS_COA_ENABLED') return opts.coaEnabled ?? true;
      return undefined;
    }),
  };
  const svc = new RadiusCoaService(prisma as any, crypto as any, config as any);
  return { svc, prisma, crypto, config };
}

function session(
  code: string,
  wgIp: string | null,
  secretEnc: string | null,
  acctSessionId: string | null = null,
) {
  return {
    acctSessionId,
    nasIdentifier: null,
    voucher: { code },
    router: {
      localAddress: null,
      radiusSecretEncrypted: secretEnc,
      remotePeer: wgIp ? { wgIp } : null,
    },
  };
}

/** Le secret passé à radclient : avant-dernier argument de la liste argv. */
function secretOfCall(callIndex: number): string {
  const argv = execFileMock.mock.calls[callIndex][1] as string[];
  return argv[argv.length - 1];
}

/** nasIp:port (1er argument positionnel radclient, index argv 5). */
function targetOfCall(callIndex: number): string {
  const argv = execFileMock.mock.calls[callIndex][1] as string[];
  return argv[5];
}

beforeEach(() => {
  execFileMock.mockReset();
  // execFile(cmd, args, options, cb) — succès immédiat.
  execFileMock.mockImplementation((_cmd, _args, _opts, cb) => {
    cb(null);
    return { stdin: { end: jest.fn() } };
  });
});

describe('RadiusCoaService', () => {
  it('signe chaque Disconnect avec le secret déchiffré PROPRE à chaque routeur', async () => {
    const { svc, crypto } = makeService({
      sessions: [
        session('V1', '10.20.0.2', 'enc-A'),
        session('V2', '10.20.0.3', 'enc-B'),
      ],
    });

    await svc.disconnectVoucherEverywhere('vch1');

    expect(execFileMock).toHaveBeenCalledTimes(2);
    expect(crypto.decrypt).toHaveBeenCalledWith('enc-A');
    expect(crypto.decrypt).toHaveBeenCalledWith('enc-B');
    expect(secretOfCall(0)).toBe('dec(enc-A)');
    expect(targetOfCall(0)).toBe('10.20.0.2:3799');
    expect(secretOfCall(1)).toBe('dec(enc-B)');
    expect(targetOfCall(1)).toBe('10.20.0.3:3799');
  });

  it('saute le routeur sans secret (warn) et continue sur les autres', async () => {
    const { svc, crypto } = makeService({
      sessions: [
        session('V1', '10.20.0.2', null),
        session('V2', '10.20.0.3', 'enc-B'),
      ],
    });

    await svc.disconnectVoucherEverywhere('vch1');

    expect(crypto.decrypt).not.toHaveBeenCalledWith(null);
    expect(execFileMock).toHaveBeenCalledTimes(1);
    expect(secretOfCall(0)).toBe('dec(enc-B)');
    expect(targetOfCall(0)).toBe('10.20.0.3:3799');
  });

  it('une erreur radclient sur un routeur n\'interrompt pas les autres', async () => {
    const { svc } = makeService({
      sessions: [
        session('V1', '10.20.0.2', 'enc-A'),
        session('V2', '10.20.0.3', 'enc-B'),
      ],
    });
    execFileMock.mockImplementationOnce((_cmd, _args, _opts, cb) => {
      cb(new Error('timeout'));
      return { stdin: { end: jest.fn() } };
    });

    await expect(svc.disconnectVoucherEverywhere('vch1')).resolves.toBeUndefined();
    expect(execFileMock).toHaveBeenCalledTimes(2);
  });

  it('ne fait AUCUN appel quand RADIUS_COA_ENABLED=false', async () => {
    const { svc, crypto } = makeService({
      coaEnabled: false,
      sessions: [session('V1', '10.20.0.2', 'enc-A')],
    });

    await svc.disconnectVoucherEverywhere('vch1');

    expect(execFileMock).not.toHaveBeenCalled();
    expect(crypto.decrypt).not.toHaveBeenCalled();
  });

  it('no-op si aucune session active', async () => {
    const { svc } = makeService({ sessions: [] });
    await svc.disconnectLinkEverywhere('link1');
    expect(execFileMock).not.toHaveBeenCalled();
  });

  it('filtre les sessions ACTIVE sur le voucher visé', async () => {
    const { svc, prisma } = makeService({ sessions: [] });
    await svc.disconnectVoucherEverywhere('vchX');
    expect(prisma.session.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { voucherId: 'vchX', status: SessionStatus.ACTIVE },
      }),
    );
  });
});
