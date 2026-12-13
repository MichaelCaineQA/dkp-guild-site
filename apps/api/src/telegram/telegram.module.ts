import { Module } from '@nestjs/common';
import { TelegramDeliveryService } from './telegram-delivery.service';
import { TelegramProfileService } from './telegram-profile.service';
import { TelegramProfileController, TelegramWebhookController } from './telegram.controller';

@Module({
  controllers: [TelegramProfileController, TelegramWebhookController],
  providers: [TelegramProfileService, TelegramDeliveryService],
})
export class TelegramModule {}
