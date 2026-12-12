import { join } from 'node:path';
import { Module } from '@nestjs/common';
import { TunakoModule } from '@tunako/nest';
import { PeopleCards } from './cards';
import { PeopleModule } from './people.module';

@Module({
  imports: [
    TunakoModule.forRoot({
      app: 'people',
      migrationsDir: join(__dirname, '..', 'migrations'),
      cards: PeopleCards,
    }),
    PeopleModule,
  ],
})
export class AppModule {}
