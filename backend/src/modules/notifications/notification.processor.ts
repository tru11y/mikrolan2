import { Processor, WorkerHost } from '@nestjs/bullmq';
import { Logger } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { Job } from 'bullmq';
import { PrismaService } from '../../prisma/prisma.service';
import { EXPO_TIMEOUT_MS } from './notifications.service';

export interface PushJobData {
  notificationId: string;
  tokens: string[];
  title: string;
  body: string;
  data?: Record<string, unknown>;
}

@Processor('notifications')
export class NotificationProcessor extends WorkerHost {
  private readonly logger = new Logger(NotificationProcessor.name);

  constructor(private readonly prisma: PrismaService) {
    super();
  }

  async process(job: Job<PushJobData>): Promise<void> {
    const { notificationId, tokens, title, body, data } = job.data;

    // Notification supprimée entre l'enqueue et le traitement (purge du tenant) :
    // ne rien envoyer à un compte qui n'existe plus.
    const exists = await this.prisma.notification.findUnique({
      where: { id: notificationId },
      select: { id: true },
    });
    if (!exists) {
      this.logger.warn(`Notification ${notificationId} no longer exists, push skipped`);
      return;
    }

    const messages = tokens.map((to) => ({
      to,
      title,
      body,
      sound: 'default' as const,
      channelId: 'default',
      priority: 'high' as const,
      ...(data && Object.keys(data).length ? { data } : {}),
    }));

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), EXPO_TIMEOUT_MS);
    let res: Response;
    try {
      res = await fetch('https://exp.host/--/api/v2/push/send', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(messages),
        signal: controller.signal,
      });
    } catch (e) {
      if (controller.signal.aborted) {
        throw new Error(`Expo push timed out after ${EXPO_TIMEOUT_MS}ms`);
      }
      throw e;
    } finally {
      clearTimeout(timer);
    }

    if (!res.ok) {
      throw new Error(`Expo push failed: ${res.status}`);
    }

    const { data: tickets } = (await res.json()) as {
      data?: Array<{ status: string; message?: string; details?: { error?: string } }>;
    };
    tickets?.forEach((ticket) => {
      if (ticket.status === 'error') {
        this.logger.warn(
          `Expo ticket error for notification ${notificationId}: ${ticket.details?.error ?? 'unknown'} — ${ticket.message ?? ''}`,
        );
      }
    });

    try {
      await this.prisma.notification.update({
        where: { id: notificationId },
        data: { pushSentAt: new Date(), retryCount: job.attemptsMade },
      });
    } catch (err) {
      // Supprimée pendant l'envoi : le push est parti, relancer le job le
      // renverrait (attempts: 3). On termine le job sans erreur.
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2025') {
        this.logger.warn(`Notification ${notificationId} deleted during push, not retried`);
        return;
      }
      throw err;
    }

    this.logger.log(`Push sent for notification ${notificationId}`);
  }
}
