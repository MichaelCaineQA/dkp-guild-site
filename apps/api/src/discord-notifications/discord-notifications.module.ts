import { Module } from '@nestjs/common';
import { DiscordDeliveryService } from './discord-delivery.service';
import { DiscordChannelValidator } from './discord-channel-validator';
import { DiscordSettingsController } from './discord-settings.controller';
import { DiscordSettingsService } from './discord-settings.service';
import { DiscordReminderScheduler } from './discord-reminder.scheduler';
import { DiscordDmProfileController } from './discord-dm-profile.controller';
import { DiscordDmProfileService } from './discord-dm-profile.service';

@Module({
  controllers: [DiscordSettingsController, DiscordDmProfileController],
  providers: [
    DiscordDeliveryService,
    DiscordChannelValidator,
    DiscordSettingsService,
    DiscordReminderScheduler,
    DiscordDmProfileService,
  ],
  exports: [DiscordSettingsService],
})
export class DiscordNotificationsModule {}
