import { Module } from '@nestjs/common';
import { HotspotController } from './hotspot.controller';
import { HotspotService } from './hotspot.service';
import { LoginPageController, LoginPageDownloadController } from './login-page.controller';
import { LoginPageService } from './login-page.service';
import { RemoteAccessModule } from '../remote-access/remote-access.module';
import { SubscriptionsModule } from '../subscriptions/subscriptions.module';

@Module({
  imports: [RemoteAccessModule, SubscriptionsModule],
  controllers: [HotspotController, LoginPageController, LoginPageDownloadController],
  providers: [HotspotService, LoginPageService],
})
export class HotspotModule {}
