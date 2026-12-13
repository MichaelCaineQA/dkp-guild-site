import { DashboardModule } from './dashboard/dashboard.module';
import { Module } from '@nestjs/common';
import { AppController } from './app.controller';
import { PrismaModule } from './prisma/prisma.module';
import { AuthModule } from './auth/auth.module';
import { MembersModule } from './members/members.module';
import { SettingsModule } from './settings/settings.module';
import { EventsModule } from './events/events.module';
import { CheckInModule } from './checkin/checkin.module';
import { ConductModule } from './conduct/conduct.module';
import { DkpModule } from './dkp/dkp.module';
import { AbsencesModule } from './absences/absences.module';
import { RulesModule } from './rules/rules.module';
import { AuditModule } from './audit/audit.module';
import { ProfilesModule } from './profiles/profiles.module';
import { ItemsModule } from './items/items.module';
import { LootModule } from './loot/loot.module';
import { BidsModule } from './bids/bids.module';
import { AuctionCloseModule } from './auction-close/auction-close.module';
import { AuctionManageModule } from './auction-manage/auction-manage.module';
import { RealtimeModule } from './realtime/realtime.module';
import { AuctionsModule } from './auctions/auctions.module';
import { OrgModule } from './org/org.module';
import { StatisticsModule } from './statistics/statistics.module';
import { APP_FILTER } from '@nestjs/core';
import { ValidationFilter } from './validation.filter';
import { ErrorMonitoringFilter } from './error-monitoring.filter';
import { DiscordNotificationsModule } from './discord-notifications/discord-notifications.module';
import { TelegramModule } from './telegram/telegram.module';

@Module({
  imports: [
    DashboardModule,
    PrismaModule,
    AuthModule,
    MembersModule,
    SettingsModule,
    EventsModule,
    CheckInModule,
    AbsencesModule,
    ConductModule,
    DkpModule,
    AuditModule,
    ProfilesModule,
    RulesModule,
    ItemsModule,
    LootModule,
    BidsModule,
    AuctionCloseModule,
    AuctionManageModule,
    RealtimeModule,
    AuctionsModule,
    OrgModule,
    StatisticsModule,
    DiscordNotificationsModule,
    TelegramModule,
  ],
  controllers: [AppController],
  providers: [
    { provide: APP_FILTER, useClass: ErrorMonitoringFilter },
    { provide: APP_FILTER, useClass: ValidationFilter },
  ],
})
export class AppModule {}
