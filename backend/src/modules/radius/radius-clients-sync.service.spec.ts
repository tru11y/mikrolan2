import { RadiusClientsSyncService } from "./radius-clients-sync.service";

// On capture le contenu déposé dans le spool sans toucher au disque : l'API
// écrit un fichier temporaire puis le rename atomiquement sur SPOOL_FILE.
const writeFileMock = jest.fn().mockResolvedValue(undefined);
const renameMock = jest.fn().mockResolvedValue(undefined);
const readFileMock = jest.fn().mockRejectedValue(new Error("ENOENT"));
jest.mock("node:fs/promises", () => ({
  writeFile: (...args: any[]) => writeFileMock(...args),
  rename: (...args: any[]) => renameMock(...args),
  readFile: (...args: any[]) => readFileMock(...args),
}));

function makeService(
  opts: {
    radiusEnabled?: boolean;
    syncAck?: boolean;
    members?: any[];
  } = {},
) {
  const prisma = {
    routerLinkMember: {
      findMany: jest.fn().mockResolvedValue(opts.members ?? []),
    },
  };
  const crypto = {
    decrypt: jest.fn((v: string) => v.replace(/^enc\(|\)$/g, "")),
  };
  const config = {
    get: jest.fn((key: string) => {
      if (key === "RADIUS_ENABLED") return opts.radiusEnabled ?? true;
      if (key === "RADIUS_SYNC_ACK") return opts.syncAck ?? false;
      return undefined;
    }),
  };
  const svc = new RadiusClientsSyncService(
    prisma as any,
    crypto as any,
    config as any,
  );
  // Poll rapide en test : évite d'attendre les délais réels (500ms / 10s).
  (svc as any).ackPollIntervalMs = 5;
  (svc as any).ackTimeoutMs = 60;
  return { svc, prisma, crypto, config };
}

/** sha256 hex du contenu, comme le wrapper root et le service le calculent. */
function sha256(content: string): string {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  return require("node:crypto").createHash("sha256").update(content).digest("hex");
}

function member(routerId: string, wgIp: string | null, secret: string | null) {
  return {
    router: {
      id: routerId,
      radiusSecretEncrypted: secret,
      remotePeer: wgIp ? { wgIp } : null,
    },
  };
}

/** Contenu réellement déposé dans le spool (2e argument de writeFile(path, content)). */
function spooledContent(): string {
  return writeFileMock.mock.calls[0][1] as string;
}

beforeEach(() => {
  writeFileMock.mockClear();
  renameMock.mockClear();
  readFileMock.mockReset();
  readFileMock.mockRejectedValue(new Error("ENOENT"));
});

describe("RadiusClientsSyncService", () => {
  it("no-op si RADIUS_ENABLED=false (aucune écriture)", async () => {
    const { svc } = makeService({ radiusEnabled: false });
    await expect(svc.sync()).resolves.toBe(0);
    expect(writeFileMock).not.toHaveBeenCalled();
    expect(renameMock).not.toHaveBeenCalled();
  });

  it("génère un bloc client par NAS, ipaddr=wgIp, secret déchiffré, dans le spool", async () => {
    const { svc } = makeService({
      members: [
        member("r1", "10.20.0.5", "enc(sek1)"),
        member("r2", "10.20.0.6", "enc(sek2)"),
      ],
    });
    const count = await svc.sync();
    expect(count).toBe(2);
    const content = spooledContent();
    expect(content).toContain("ipaddr = 10.20.0.5");
    expect(content).toContain("secret = sek1");
    expect(content).toContain("ipaddr = 10.20.0.6");
    expect(content).toContain("secret = sek2");
    // nom de client assaini (pas de caractère hors [a-zA-Z0-9_]).
    expect(content).toMatch(/client nas_r1 \{/);
  });

  it("écrit un fichier temporaire 0600 puis rename atomiquement sur le spool", async () => {
    const { svc } = makeService({
      members: [member("r1", "10.20.0.5", "enc(topsecret)")],
    });
    await svc.sync();
    const [tmpPath, , opts] = writeFileMock.mock.calls[0];
    const [fromPath, toPath] = renameMock.mock.calls[0];
    // 0600 : le secret en clair n'est lisible que par l'API et root.
    expect(opts).toMatchObject({ mode: 0o600 });
    // Écriture sur un temporaire voisin, rename vers le spool final (pas l'inverse).
    expect(tmpPath).toBe(fromPath);
    expect(tmpPath).not.toBe(toPath);
    expect(toPath).toMatch(/radius-clients\.req$/);
    expect(String(tmpPath)).toMatch(/\.tmp$/);
  });

  it("déduplique un routeur présent dans plusieurs liens", async () => {
    const { svc } = makeService({
      members: [
        member("r1", "10.20.0.5", "enc(s)"),
        member("r1", "10.20.0.5", "enc(s)"),
      ],
    });
    const count = await svc.sync();
    expect(count).toBe(1);
    expect(spooledContent().match(/client nas_r1 \{/g)).toHaveLength(1);
  });

  it("sérialise les sync concurrents : le 2e n'écrit pas tant que le 1er n'a pas fini, tmp unique par appel", async () => {
    const { svc, prisma } = makeService({
      members: [member("r1", "10.20.0.5", "enc(s)")],
    });
    let release!: () => void;
    const gate = new Promise<void>((r) => {
      release = r;
    });
    prisma.routerLinkMember.findMany
      .mockImplementationOnce(async () => {
        await gate;
        return [member("r1", "10.20.0.5", "enc(s)")];
      })
      .mockImplementation(async () => [member("r1", "10.20.0.5", "enc(s)")]);

    const p1 = svc.sync();
    const p2 = svc.sync();
    // Laisse les microtâches s'écouler : le 1er est bloqué sur `gate`, le 2e est
    // en file derrière lui → aucune écriture ne doit avoir eu lieu.
    await Promise.resolve();
    await Promise.resolve();
    expect(writeFileMock).not.toHaveBeenCalled();

    release();
    await Promise.all([p1, p2]);

    expect(writeFileMock).toHaveBeenCalledTimes(2);
    expect(renameMock).toHaveBeenCalledTimes(2);
    // Deux chemins temporaires distincts (jamais de collision tmp → pas d'ENOENT).
    const tmp1 = writeFileMock.mock.calls[0][0];
    const tmp2 = writeFileMock.mock.calls[1][0];
    expect(tmp1).not.toBe(tmp2);
  });

  it("un sync en échec ne bloque pas les sync suivants (la file reste vivante)", async () => {
    const { svc, prisma } = makeService({
      members: [member("r1", "10.20.0.5", "enc(s)")],
    });
    prisma.routerLinkMember.findMany
      .mockRejectedValueOnce(new Error("db down"))
      .mockResolvedValue([member("r1", "10.20.0.5", "enc(s)")]);

    await expect(svc.sync()).rejects.toThrow("db down");
    await expect(svc.sync()).resolves.toBe(1);
  });

  it("ignore un routeur sans wgIp ou sans secret", async () => {
    const { svc } = makeService({
      members: [member("r1", null, "enc(s)"), member("r2", "10.20.0.6", null)],
    });
    const count = await svc.sync();
    expect(count).toBe(0);
    // Fichier quasi vide (header seul) mais spool quand même réécrit pour purger.
    expect(writeFileMock).toHaveBeenCalledTimes(1);
    expect(renameMock).toHaveBeenCalledTimes(1);
  });
});

describe("RadiusClientsSyncService — ack (RADIUS_SYNC_ACK)", () => {
  it("rétro-compat : flag OFF → ne lit jamais l'ack ni ne bloque", async () => {
    const { svc } = makeService({
      syncAck: false,
      members: [member("r1", "10.20.0.5", "enc(s)")],
    });
    await expect(svc.sync()).resolves.toBe(1);
    expect(readFileMock).not.toHaveBeenCalled();
  });

  it("flag ON + ack au hash attendu et récent → résout avec le count", async () => {
    const { svc } = makeService({
      syncAck: true,
      members: [member("r1", "10.20.0.5", "enc(s)")],
    });
    readFileMock.mockImplementation(async () => {
      const content = spooledContent();
      return JSON.stringify({
        sha256: sha256(content),
        appliedAt: new Date().toISOString(),
      });
    });
    await expect(svc.sync()).resolves.toBe(1);
    expect(readFileMock).toHaveBeenCalled();
  });

  it("flag ON + ack jamais écrit → timeout → échec (fail-closed)", async () => {
    const { svc } = makeService({
      syncAck: true,
      members: [member("r1", "10.20.0.5", "enc(s)")],
    });
    // readFileMock rejette par défaut (ENOENT) → aucun ack vu jusqu'au timeout.
    await expect(svc.sync()).rejects.toThrow(/non confirmé/);
  });

  it("flag ON + ack au mauvais hash → timeout → échec", async () => {
    const { svc } = makeService({
      syncAck: true,
      members: [member("r1", "10.20.0.5", "enc(s)")],
    });
    readFileMock.mockResolvedValue(
      JSON.stringify({
        sha256: sha256("un autre contenu"),
        appliedAt: new Date().toISOString(),
      }),
    );
    await expect(svc.sync()).rejects.toThrow(/non confirmé/);
  });

  it("flag ON + ack au bon hash mais périmé → échec", async () => {
    const { svc } = makeService({
      syncAck: true,
      members: [member("r1", "10.20.0.5", "enc(s)")],
    });
    readFileMock.mockImplementation(async () => {
      const content = spooledContent();
      return JSON.stringify({
        sha256: sha256(content),
        appliedAt: new Date(Date.now() - 60_000).toISOString(),
      });
    });
    await expect(svc.sync()).rejects.toThrow(/non confirmé/);
  });
});
