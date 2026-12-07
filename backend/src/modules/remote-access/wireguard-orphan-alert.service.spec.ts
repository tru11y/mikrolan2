import { SCHEDULE_CRON_OPTIONS } from '@nestjs/schedule/dist/schedule.constants';
import { CronExpression } from '@nestjs/schedule';
import { WireGuardOrphanAlertService } from './wireguard-orphan-alert.service';

type Build = {
  orphans: number;
  threshold?: number;
  alertEmail?: string;
};

function build(opts: Build) {
  const { orphans, threshold = 5, alertEmail = 'ops@mikrolan.net' } = opts;
  const reconciler = { countOrphans: jest.fn().mockResolvedValue(orphans) };
  const sendAlert = jest.fn().mockResolvedValue({ status: 'SENT' });
  const mail = { sendAlert };
  const config = {
    get: jest.fn((key: string) =>
      key === 'WG_ORPHAN_ALERT_THRESHOLD' ? threshold : alertEmail,
    ),
  };
  const service = new WireGuardOrphanAlertService(
    reconciler as never,
    mail as never,
    config as never,
  );
  return { service, sendAlert, reconciler };
}

describe('WireGuardOrphanAlertService', () => {
  it('ne déclenche pas d alerte sous le seuil', async () => {
    const { service, sendAlert } = build({ orphans: 3, threshold: 5 });
    const res = await service.check(1_000);
    expect(res).toEqual({ orphans: 3, alerted: false });
    expect(sendAlert).not.toHaveBeenCalled();
  });

  it('ne déclenche pas pile au seuil (strictement supérieur requis)', async () => {
    const { service, sendAlert } = build({ orphans: 5, threshold: 5 });
    const res = await service.check(1_000);
    expect(res.alerted).toBe(false);
    expect(sendAlert).not.toHaveBeenCalled();
  });

  it('déclenche une alerte mail au-dessus du seuil', async () => {
    const { service, sendAlert } = build({ orphans: 9, threshold: 5 });
    const res = await service.check(1_000);
    expect(res).toEqual({ orphans: 9, alerted: true });
    expect(sendAlert).toHaveBeenCalledTimes(1);
    const [to, title, detail] = sendAlert.mock.calls[0];
    expect(to).toBe('ops@mikrolan.net');
    expect(title).toBe('Peers WireGuard orphelins');
    expect(detail).toContain('9');
  });

  it('n envoie pas de mail si ALERT_EMAIL est vide', async () => {
    const { service, sendAlert } = build({ orphans: 9, alertEmail: '' });
    const res = await service.check(1_000);
    expect(res.alerted).toBe(true);
    expect(sendAlert).not.toHaveBeenCalled();
  });

  it('respecte le verrou de ré-alerte 6 h puis ré-alerte ensuite', async () => {
    const { service, sendAlert } = build({ orphans: 9, threshold: 5 });
    await service.check(0);
    await service.check(3_600_000); // +1 h → verrouillé
    expect(sendAlert).toHaveBeenCalledTimes(1);
    await service.check(6 * 3_600_000 + 1); // > 6 h → ré-alerte
    expect(sendAlert).toHaveBeenCalledTimes(2);
  });

  it('un retour sous le seuil réarme l alerte immédiate', async () => {
    const { service, sendAlert, reconciler } = build({ orphans: 9, threshold: 5 });
    await service.check(0);
    expect(sendAlert).toHaveBeenCalledTimes(1);
    reconciler.countOrphans.mockResolvedValueOnce(0);
    await service.check(1_000); // résolution → reset du verrou
    reconciler.countOrphans.mockResolvedValueOnce(9);
    await service.check(2_000); // nouveau franchissement → ré-alerte sans attendre 6 h
    expect(sendAlert).toHaveBeenCalledTimes(2);
  });

  it('planifie run() en @Cron horaire', () => {
    const meta = Reflect.getMetadata(
      SCHEDULE_CRON_OPTIONS,
      WireGuardOrphanAlertService.prototype.run,
    );
    expect(meta?.cronTime).toBe(CronExpression.EVERY_HOUR);
  });
});
