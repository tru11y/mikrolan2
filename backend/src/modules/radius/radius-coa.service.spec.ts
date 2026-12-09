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
  const alerts = {
    emit: jest.fn().mockResolvedValue(true),
  };
  const svc = new RadiusCoaService(prisma as any, crypto as any, config as any, alerts as any);
  return { svc, prisma, crypto, config, alerts };
}

function session(
  code: string,
  wgIp: string | null,
  secretEnc: string | null,
  acctSessionId: string | null = null,
  ipAddress: string | null = null,
  macAddress: string | null = null,
) {
  return {
    acctSessionId,
    ipAddress,
    macAddress,
    nasIdentifier: null,
    voucher: { code },
    router: {
      localAddress: null,
      radiusSecretEncrypted: secretEnc,
      remotePeer: wgIp ? { wgIp } : null,
    },
  };
}

/** Contenu stdin (attributs radclient) écrit lors du `callIndex`-ème appel. */
function attrsOfCall(callIndex: number): string {
  return stdinEnd.mock.calls[callIndex][0] as string;
}

// Capture l'écriture stdin de chaque radclient (attributs du Disconnect-Request).
const stdinEnd = jest.fn();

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
  stdinEnd.mockReset();
  // execFile(cmd, args, options, cb) — succès immédiat.
  execFileMock.mockImplementation((_cmd, _args, _opts, cb) => {
    cb(null);
    return { stdin: { end: stdinEnd } };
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

  it('Disconnect inclut Acct-Session-Id + Framed-IP-Address + Calling-Station-Id quand présents', async () => {
    const { svc } = makeService({
      sessions: [session('V1', '10.20.0.2', 'enc-A', 'sess-42', '10.5.50.3', 'AA:BB:CC:DD:EE:FF')],
    });

    await svc.disconnectVoucherEverywhere('vch1');

    const attrs = attrsOfCall(0);
    expect(attrs).toContain('User-Name="V1"');
    expect(attrs).toContain('Acct-Session-Id="sess-42"');
    expect(attrs).toContain('Framed-IP-Address="10.5.50.3"');
    expect(attrs).toContain('Calling-Station-Id="AA:BB:CC:DD:EE:FF"');
  });

  it('fallback : sans acctSessionId/IP/MAC, n\'envoie que User-Name (jamais de valeur vide)', async () => {
    const { svc } = makeService({
      sessions: [session('V1', '10.20.0.2', 'enc-A')],
    });

    await svc.disconnectVoucherEverywhere('vch1');

    const attrs = attrsOfCall(0);
    expect(attrs.trim()).toBe('User-Name="V1"');
    expect(attrs).not.toContain('Acct-Session-Id');
    expect(attrs).not.toContain('Framed-IP-Address');
    expect(attrs).not.toContain('Calling-Station-Id');
  });

  it('neutralise un Acct-Session-Id malicieux (injection stdin radclient) sans l\'envoyer', async () => {
    const malicious = 'x"\nUser-Password="pwned",Acct-Session-Id="y';
    const { svc } = makeService({
      sessions: [session('V1', '10.20.0.2', 'enc-A', malicious, '10.5.50.3', 'AA:BB:CC')],
    });

    await svc.disconnectVoucherEverywhere('vch1');

    const attrs = attrsOfCall(0);
    // L'attribut injecté est omis : jamais de newline, guillemet orphelin ou
    // attribut User-Password dans ce qui part sur le stdin.
    expect(attrs).not.toContain('Acct-Session-Id');
    expect(attrs).not.toContain('User-Password');
    // Aucun saut de ligne INTÉRIEUR (le \n final légitime est ajouté par radclient) :
    // la valeur malicieuse ne doit pas avoir injecté d'attribut sur une 2e ligne.
    expect(attrs.trimEnd()).not.toContain('\n');
    expect(attrs).not.toContain(malicious);
    // Les attributs sûrs restent transmis.
    expect(attrs).toContain('User-Name="V1"');
    expect(attrs).toContain('Framed-IP-Address="10.5.50.3"');
    expect(attrs).toContain('Calling-Station-Id="AA:BB:CC"');
  });

  it('neutralise une IP/MAC contenant des caractères dangereux', async () => {
    const { svc } = makeService({
      sessions: [session('V1', '10.20.0.2', 'enc-A', 'sess-ok', '1.2.3.4",Reply-Message="x', 'AA,BB')],
    });

    await svc.disconnectVoucherEverywhere('vch1');

    const attrs = attrsOfCall(0);
    expect(attrs).not.toContain('Reply-Message');
    expect(attrs).not.toContain('Framed-IP-Address');
    expect(attrs).not.toContain('Calling-Station-Id');
    expect(attrs).toContain('Acct-Session-Id="sess-ok"');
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

  describe('observabilité / alerte agrégée', () => {
    it('plusieurs échecs sur un même appel → UNE seule alerte agrégée (pas N)', async () => {
      const { svc, alerts } = makeService({
        sessions: [
          session('V1', '10.20.0.2', 'enc-A'),
          session('V2', '10.20.0.3', 'enc-B'),
        ],
      });
      // Les deux radclient échouent.
      execFileMock.mockImplementation((_cmd, _args, _opts, cb) => {
        cb(new Error('timeout'));
        return { stdin: { end: jest.fn() } };
      });

      await svc.disconnectVoucherEverywhere('vch1');

      expect(alerts.emit).toHaveBeenCalledTimes(1);
      const [key, title, body, context] = alerts.emit.mock.calls[0];
      expect(key).toBe('radius.coa-failed:10.20.0.2,10.20.0.3');
      expect(title).toMatch(/CoA/);
      expect(body).toContain('2/2');
      expect(context).toMatchObject({ failedNas: 2, totalNas: 2 });
      // Jamais de secret ni de code voucher dans l'alerte.
      const serialized = JSON.stringify(alerts.emit.mock.calls[0]);
      expect(serialized).not.toContain('enc-A');
      expect(serialized).not.toContain('dec(enc-A)');
      expect(serialized).not.toContain('V1');
    });

    it('expose le dernier échec via coaFailureSnapshot()', async () => {
      const { svc } = makeService({
        sessions: [
          session('V1', '10.20.0.2', 'enc-A'),
          session('V2', '10.20.0.3', 'enc-B'),
        ],
      });
      execFileMock.mockImplementationOnce((_cmd, _args, _opts, cb) => {
        cb(new Error('refused'));
        return { stdin: { end: jest.fn() } };
      });

      expect(svc.coaFailureSnapshot()).toBeNull();
      await svc.disconnectVoucherEverywhere('vch1');

      const snap = svc.coaFailureSnapshot();
      expect(snap).not.toBeNull();
      expect(snap).toMatchObject({
        label: 'voucherId=vch1',
        failedNas: 1,
        totalNas: 2,
        nas: ['10.20.0.2'],
      });
    });

    it('un routeur sans secret compte comme un échec et déclenche une alerte', async () => {
      const { svc, alerts } = makeService({
        sessions: [session('V1', '10.20.0.2', null)],
      });

      await svc.disconnectVoucherEverywhere('vch1');

      expect(execFileMock).not.toHaveBeenCalled();
      expect(alerts.emit).toHaveBeenCalledTimes(1);
      expect(alerts.emit.mock.calls[0][3]).toMatchObject({ failedNas: 1, totalNas: 1 });
    });

    it('succès complet → aucune alerte, aucun snapshot', async () => {
      const { svc, alerts } = makeService({
        sessions: [
          session('V1', '10.20.0.2', 'enc-A'),
          session('V2', '10.20.0.3', 'enc-B'),
        ],
      });

      await svc.disconnectVoucherEverywhere('vch1');

      expect(alerts.emit).not.toHaveBeenCalled();
      expect(svc.coaFailureSnapshot()).toBeNull();
    });

    it('une exception dans l\'alerte n\'interrompt pas la boucle CoA', async () => {
      const { svc, alerts } = makeService({
        sessions: [session('V1', '10.20.0.2', 'enc-A')],
      });
      alerts.emit.mockImplementation(() => {
        throw new Error('alerting down');
      });
      execFileMock.mockImplementation((_cmd, _args, _opts, cb) => {
        cb(new Error('timeout'));
        return { stdin: { end: jest.fn() } };
      });

      await expect(svc.disconnectVoucherEverywhere('vch1')).resolves.toBeUndefined();
      // L'échec a quand même été enregistré pour l'observabilité.
      expect(svc.coaFailureSnapshot()).toMatchObject({ failedNas: 1 });
    });

    it('rate-limit : deux appels rapprochés avec les mêmes NAS → même clé de dédup', async () => {
      const { svc, alerts } = makeService({
        sessions: [session('V1', '10.20.0.2', 'enc-A')],
      });
      // AlertService applique le cooldown par clé : ici on vérifie que la clé est
      // stable entre deux appels rapprochés (même NAS en échec).
      alerts.emit.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
      execFileMock.mockImplementation((_cmd, _args, _opts, cb) => {
        cb(new Error('timeout'));
        return { stdin: { end: jest.fn() } };
      });

      await svc.disconnectVoucherEverywhere('vch1');
      await svc.disconnectVoucherEverywhere('vch1');

      expect(alerts.emit).toHaveBeenCalledTimes(2);
      expect(alerts.emit.mock.calls[0][0]).toBe('radius.coa-failed:10.20.0.2');
      expect(alerts.emit.mock.calls[1][0]).toBe('radius.coa-failed:10.20.0.2');
    });
  });
});
