import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import * as nodemailer from 'nodemailer';
import type { Transporter } from 'nodemailer';
import type { AppConfig } from '../../config/configuration';

/**
 * `SENT` = accepté par le transport SMTP. Cela ne prouve ni la remise dans la boîte, ni la lecture.
 */
export type EmailDeliveryResult = 'SENT' | 'NO_RECIPIENT' | 'NOT_CONFIGURED' | 'FAILED';

export interface MailSendResult {
  status: EmailDeliveryResult;
  /** Code court, jamais d'adresse ni de contenu : TIMEOUT, REJECTED, SMTP_ERROR. */
  failureCode?: string;
}

export const SMTP_TIMEOUT_MS = 10_000;

export function maskEmail(address: string): string {
  const at = address.lastIndexOf('@');
  if (at < 1) return '[email]';
  return `${address[0]}***${address.slice(at)}`;
}

function sanitizeMailError(err: unknown): string {
  const text = err instanceof Error ? err.message : String(err);
  return text.replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, '[email]').slice(0, 300);
}

function failureCodeOf(err: unknown): string {
  const code = (err as { code?: unknown } | null)?.code;
  return code === 'ETIMEDOUT' || code === 'ESOCKET' || code === 'ECONNECTION' ? 'TIMEOUT' : 'SMTP_ERROR';
}

@Injectable()
export class MailService {
  private readonly logger = new Logger(MailService.name);
  private readonly transporter: Transporter | null;
  private readonly from: string;

  constructor(private readonly config: ConfigService<AppConfig, true>) {
    const host = config.get('SMTP_HOST', { infer: true });
    this.from = config.get('SMTP_FROM', { infer: true });

    if (host) {
      this.transporter = nodemailer.createTransport({
        host,
        port: config.get('SMTP_PORT', { infer: true }),
        secure: false,
        connectionTimeout: SMTP_TIMEOUT_MS,
        greetingTimeout: SMTP_TIMEOUT_MS,
        socketTimeout: SMTP_TIMEOUT_MS,
        auth: {
          user: config.get('SMTP_USER', { infer: true }),
          pass: config.get('SMTP_PASS', { infer: true }),
        },
      });
      this.logger.log(`SMTP configured via ${host}`);
    } else {
      this.transporter = null;
      this.logger.warn('SMTP not configured — emails disabled');
    }
  }

  async sendWelcome(to: string, tenantName: string): Promise<MailSendResult> {
    return this.send(to, 'Bienvenue sur MikroLan', welcomeHtml(tenantName));
  }

  async sendPasswordReset(to: string, code: string, expiresMinutes: number): Promise<MailSendResult> {
    return this.send(to, 'Réinitialisation de mot de passe', resetHtml(code, expiresMinutes));
  }

  async sendEmailVerification(to: string, code: string, expiresMinutes: number): Promise<MailSendResult> {
    return this.send(to, 'Vérifiez votre adresse e-mail MikroLan', emailVerificationHtml(code, expiresMinutes));
  }

  /** Code envoyé à la NOUVELLE adresse pour prouver qu'elle est contrôlée. */
  async sendEmailChange(to: string, code: string, expiresMinutes: number): Promise<MailSendResult> {
    return this.send(to, 'Confirmez votre nouvelle adresse e-mail MikroLan', emailChangeHtml(code, expiresMinutes));
  }

  /** Alerte de sécurité envoyée à l'ANCIENNE adresse après un changement effectif. */
  async sendEmailChangeNotice(to: string, newEmailMasked: string): Promise<MailSendResult> {
    return this.send(to, 'Votre adresse e-mail MikroLan a été modifiée', emailChangeNoticeHtml(newEmailMasked));
  }

  async sendRouterOffline(to: string, routerName: string): Promise<MailSendResult> {
    return this.send(to, `Routeur ${routerName} hors ligne`, routerOfflineHtml(routerName));
  }

  async sendInvoice(to: string, invoiceId: string, amount: number, period: string): Promise<MailSendResult> {
    return this.send(to, `Facture MikroLan — ${period}`, invoiceHtml(invoiceId, amount, period));
  }

  async sendPurgeScheduled(to: string, tenantName: string, scheduledAt: Date): Promise<MailSendResult> {
    return this.send(to, 'Suppression programmée de votre compte MikroLan', purgeScheduledHtml(tenantName, scheduledAt));
  }

  async sendPurgeCancelled(to: string, tenantName: string): Promise<MailSendResult> {
    return this.send(to, 'Suppression annulée — votre compte MikroLan est réactivé', purgeCancelledHtml(tenantName));
  }

  async sendAlert(to: string, title: string, detail: string): Promise<MailSendResult> {
    return this.send(to, `[MikroLan ALERTE] ${title}`, `<p><b>${esc(title)}</b></p><p>${esc(detail)}</p>`);
  }

  /** Un seul essai, timeout 10 s : un retry SMTP pourrait dupliquer un message déjà accepté. */
  private async send(to: string, subject: string, html: string): Promise<MailSendResult> {
    if (!to?.trim()) return { status: 'NO_RECIPIENT' };
    if (!this.transporter) {
      this.logger.debug(`Mail skipped (no SMTP): ${subject}`);
      return { status: 'NOT_CONFIGURED' };
    }
    const masked = maskEmail(to);
    try {
      const info = (await this.transporter.sendMail({ from: this.from, to, subject, html })) as { accepted?: unknown[] };
      if (Array.isArray(info?.accepted) && info.accepted.length === 0) {
        this.logger.error(`Mail rejected: ${subject} → ${masked}`);
        return { status: 'FAILED', failureCode: 'REJECTED' };
      }
      this.logger.log(`Mail sent: ${subject} → ${masked}`);
      return { status: 'SENT' };
    } catch (err) {
      this.logger.error(`Mail failed: ${subject} → ${masked}: ${sanitizeMailError(err)}`);
      return { status: 'FAILED', failureCode: failureCodeOf(err) };
    }
  }
}

function welcomeHtml(tenantName: string): string {
  return `
    <h2>Bienvenue sur MikroLan, ${esc(tenantName)} !</h2>
    <p>Votre espace est prêt. Connectez vos routeurs MikroTik et commencez à vendre du WiFi.</p>
    <p>Si vous avez la moindre question, répondez directement à cet email.</p>
    <p>— L'équipe MikroLan</p>
  `;
}

function resetHtml(code: string, minutes: number): string {
  return `
    <h2>Réinitialisation de mot de passe</h2>
    <p>Votre code de vérification :</p>
    <h1 style="letter-spacing:4px;font-family:monospace">${esc(code)}</h1>
    <p>Ce code expire dans ${minutes} minutes.</p>
    <p>Si vous n'avez pas demandé cette réinitialisation, ignorez cet email.</p>
  `;
}

function emailVerificationHtml(code: string, minutes: number): string {
  return `
    <h2>Vérifiez votre adresse e-mail</h2>
    <p>Bienvenue sur MikroLan ! Pour finaliser la vérification de votre adresse, saisissez ce code :</p>
    <h1 style="letter-spacing:4px;font-family:monospace">${esc(code)}</h1>
    <p>Ce code expire dans ${minutes} minutes.</p>
    <p>Si vous n'êtes pas à l'origine de cette inscription, ignorez cet email.</p>
  `;
}

function emailChangeHtml(code: string, minutes: number): string {
  return `
    <h2>Confirmez votre nouvelle adresse e-mail</h2>
    <p>Une demande de changement d'adresse e-mail a été faite sur votre compte MikroLan. Pour la confirmer, saisissez ce code :</p>
    <h1 style="letter-spacing:4px;font-family:monospace">${esc(code)}</h1>
    <p>Ce code expire dans ${minutes} minutes.</p>
    <p>Si vous n'êtes pas à l'origine de cette demande, ignorez cet email : votre adresse actuelle reste inchangée.</p>
  `;
}

function emailChangeNoticeHtml(newEmailMasked: string): string {
  return `
    <h2>Votre adresse e-mail a été modifiée</h2>
    <p>L'adresse e-mail de votre compte MikroLan vient d'être remplacée par <strong>${esc(newEmailMasked)}</strong>.</p>
    <p>Toutes vos sessions ont été déconnectées par sécurité.</p>
    <p>Si vous n'êtes pas à l'origine de ce changement, contactez immédiatement le support.</p>
  `;
}

function routerOfflineHtml(name: string): string {
  return `
    <h2>Routeur hors ligne</h2>
    <p>Le routeur <strong>${esc(name)}</strong> ne répond plus depuis quelques minutes.</p>
    <p>Vérifiez l'alimentation et la connexion internet du routeur.</p>
  `;
}

function invoiceHtml(id: string, amount: number, period: string): string {
  return `
    <h2>Facture MikroLan</h2>
    <p>Facture <strong>#${esc(id)}</strong> pour la période <strong>${esc(period)}</strong>.</p>
    <p>Montant : <strong>${amount.toLocaleString('fr-FR')} XOF</strong></p>
    <p>Consultez le détail dans votre espace MikroLan.</p>
  `;
}

function purgeScheduledHtml(tenantName: string, scheduledAt: Date): string {
  const when = scheduledAt.toLocaleString('fr-FR', { dateStyle: 'full', timeStyle: 'short' });
  return `
    <h2>Suppression programmée de votre compte</h2>
    <p>Bonjour,</p>
    <p>Votre compte MikroLan <strong>${esc(tenantName)}</strong> a été suspendu et sa suppression a été programmée.</p>
    <p>À la date du <strong>${esc(when)}</strong>, l'ensemble de vos données sera <strong>définitivement et irréversiblement supprimé</strong>.</p>
    <p>Si vous souhaitez conserver votre compte, contactez le support avant cette date pour annuler la suppression.</p>
    <p>— L'équipe MikroLan</p>
  `;
}

function purgeCancelledHtml(tenantName: string): string {
  return `
    <h2>Suppression annulée</h2>
    <p>Bonjour,</p>
    <p>La suppression programmée de votre compte MikroLan <strong>${esc(tenantName)}</strong> a été annulée.</p>
    <p>Votre compte est de nouveau <strong>actif</strong> et toutes vos données sont conservées.</p>
    <p>— L'équipe MikroLan</p>
  `;
}

function esc(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}
