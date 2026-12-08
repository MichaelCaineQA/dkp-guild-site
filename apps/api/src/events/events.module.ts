import { ParticipationController } from './participation.controller';
import { ParticipationService } from './participation.service';
import { WeekController } from './week.controller';
import { WeekService } from './week.service';
import { Module } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { EventsController } from './events.controller';
import { EventsService, type EventsDb } from './events.service';
import { EventSeriesMaterializer } from './event-series';

/** Расписание ивентов (issue #8). Экспортирует сервис для хука отсутствий (#11). */
@Module({
  controllers: [EventsController, WeekController, ParticipationController],
  providers: [
    EventSeriesMaterializer,
    {
      provide: ParticipationService,
      useFactory: (db: PrismaService) => new ParticipationService(db),
      inject: [PrismaService],
    },
    {
      provide: WeekService,
      useFactory: (db: PrismaService, materializer: EventSeriesMaterializer) =>
        new WeekService(db, undefined, materializer),
      inject: [PrismaService, EventSeriesMaterializer],
    },
    // Сервис работает с минимальным интерфейсом БД — тесты без Prisma.
    {
      provide: EventsService,
      useFactory: (prisma: PrismaService, materializer: EventSeriesMaterializer) =>
        new EventsService(prisma as unknown as EventsDb, undefined, materializer),
      inject: [PrismaService, EventSeriesMaterializer],
    },
  ],
  exports: [EventsService, EventSeriesMaterializer],
})
export class EventsModule {}
