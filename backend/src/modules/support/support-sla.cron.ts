import { Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { PrismaService } from '../../prisma/prisma.service';

const SLA_HOURS: Record<string, number> = {
  HIGH: 4,
  MEDIUM: 12,
  LOW: 48,
};

@Injectable()
export class SupportSlaCron {
  private readonly logger = new Logger(SupportSlaCron.name);

  @Cron(CronExpression.EVERY_5_MINUTES)
  async escalateOverdueTickets(): Promise<void> {
    const now = new Date();
    const overdue = await this.prisma.supportTicket.findMany({
      where: {
        status: { in: ['OPEN', 'IN_PROGRESS'] },
        slaDeadlineAt: { not: null, lt: now },
        priority: { not: 'HIGH' },
      },
      select: { id: true, priority: true },
    });

    for (const ticket of overdue) {
      const newPriority = ticket.priority === 'LOW' ? 'MEDIUM' : 'HIGH';
      // Recalcule l'échéance SLA avec la nouvelle priorité À PARTIR DE MAINTENANT :
      // sinon l'échéance restait dépassée et le ticket ré-escaladait au cycle
      // suivant (LOW→MEDIUM→HIGH en quelques minutes).
      await this.prisma.supportTicket.update({
        where: { id: ticket.id },
        data: {
          priority: newPriority as 'LOW' | 'MEDIUM' | 'HIGH',
          slaDeadlineAt: SupportSlaCron.computeDeadline(newPriority, now),
        },
      });
      this.logger.warn(`Ticket ${ticket.id} escalated to ${newPriority}`);
    }
  }

  constructor(private readonly prisma: PrismaService) {}

  static computeDeadline(priority: string, createdAt: Date): Date {
    const hours = SLA_HOURS[priority] ?? 12;
    return new Date(createdAt.getTime() + hours * 60 * 60 * 1000);
  }
}
