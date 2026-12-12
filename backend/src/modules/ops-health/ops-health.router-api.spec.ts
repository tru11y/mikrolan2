import { OpsHealthService } from './ops-health.service';
import { OpsHealthAlertCron } from './ops-health.alert.cron';

describe('OpsHealthService.getRouterApiHealth', () => {
  const svc = (rows: unknown[], total = rows.length) =>
    new OpsHealthService({
      router: {
        findMany: jest.fn().mockResolvedValue(rows),
        count: jest.fn().mockResolvedValue(total),
      },
    } as never);

  it('GREEN quand aucun routeur DEGRADED', async () => {
    const h = await svc([]).getRouterApiHealth();
    expect(h).toEqual({ level: 'GREEN', degraded: 0, routers: [] });
  });

  it('ORANGE + échantillon (alias prioritaire sur identity) quand DEGRADED', async () => {
    const h = await svc([
      { id: 'r1', alias: 'Boutique', identity: 'MT-1', syncFailCount: 7 },
      { id: 'r2', alias: null, identity: 'MT-2', syncFailCount: 4 },
    ]).getRouterApiHealth();
    expect(h.level).toBe('ORANGE');
    expect(h.degraded).toBe(2);
    expect(h.routers).toEqual([
      { id: 'r1', name: 'Boutique', syncFailCount: 7 },
      { id: 'r2', name: 'MT-2', syncFailCount: 4 },
    ]);
  });

  it('degraded = total réel, pas la taille de l\'échantillon plafonné à 20', async () => {
    const sample = Array.from({ length: 20 }, (_, i) => ({ id: `r${i}`, alias: `A${i}`, identity: `I${i}`, syncFailCount: 3 }));
    const h = await svc(sample, 42).getRouterApiHealth();
    expect(h.degraded).toBe(42);
    expect(h.routers).toHaveLength(20);
  });
});

describe('OpsHealthAlertCron.checkRouterApi', () => {
  function setup(level: 'GREEN' | 'ORANGE') {
    const health = {
      getRouterApiHealth: jest.fn().mockResolvedValue({
        level,
        degraded: level === 'ORANGE' ? 1 : 0,
        routers: level === 'ORANGE' ? [{ id: 'r1', name: 'Boutique', syncFailCount: 5 }] : [],
      }),
    };
    const mail = { sendAlert: jest.fn().mockResolvedValue(undefined) };
    const config = { get: jest.fn().mockReturnValue('ops@mikrolan.net') };
    const cron = new OpsHealthAlertCron(health as never, mail as never, config as never);
    return { cron, mail, health };
  }

  it('envoie une alerte ORANGE dédiée quand un routeur est DEGRADED', async () => {
    const { cron, mail } = setup('ORANGE');
    await cron.checkRouterApi();
    expect(mail.sendAlert).toHaveBeenCalledWith(
      'ops@mikrolan.net',
      'API routeur injoignable',
      expect.stringContaining('API RouterOS injoignable'),
    );
  });

  it('ne ré-alerte pas dans la fenêtre de 6 h', async () => {
    const { cron, mail } = setup('ORANGE');
    await cron.checkRouterApi();
    await cron.checkRouterApi();
    expect(mail.sendAlert).toHaveBeenCalledTimes(1);
  });

  it('GREEN : aucune alerte, réarme le timer', async () => {
    const { cron, mail } = setup('GREEN');
    await cron.checkRouterApi();
    expect(mail.sendAlert).not.toHaveBeenCalled();
  });
});
