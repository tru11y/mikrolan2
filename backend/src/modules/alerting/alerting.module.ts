import { Global, Module } from '@nestjs/common';
import { AlertService } from './alert.service';

/**
 * Module d'alerting opérationnel. @Global : AlertService est injectable partout
 * (radius, remote-access…) sans recâbler chaque module. Aucun contrôleur,
 * aucune dépendance base/Prisma — un simple émetteur de webhook sans état
 * persistant.
 */
@Global()
@Module({
  providers: [AlertService],
  exports: [AlertService],
})
export class AlertingModule {}
