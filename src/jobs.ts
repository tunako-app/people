import { Injectable, Logger, type OnApplicationBootstrap, type OnModuleDestroy } from '@nestjs/common';
import { Access } from './access';
import { Clock } from './clock';
import { EmployeesService } from './employees/employees.service';
import { LeaveService } from './leave/leave.service';

const EVERY_MS = 5 * 60 * 1000;

/**
 * What happens with the passing of time: validated people become active on their start day, departures take
 * effect, waiting changes of team apply, accruals are written. No cron library and no lock: every step is
 * idempotent, so two instances running it at once do no harm. Set `PEOPLE_JOBS=off` to stop the timer.
 */
@Injectable()
export class Jobs implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly log = new Logger('Jobs');
  private timer?: NodeJS.Timeout;

  constructor(
    private readonly employees: EmployeesService,
    private readonly leave: LeaveService,
    private readonly access: Access,
    private readonly clock: Clock,
  ) {}

  onApplicationBootstrap(): void {
    if (process.env.PEOPLE_JOBS === 'off') return;
    // Heals the OpenFGA tuples (written after commit) and runs the first pass without holding the boot.
    void this.access.reconcileTuples().catch((err) => this.log.error(`tuples: ${(err as Error).message}`));
    const tick = async () => {
      await this.run().catch((err) => this.log.error(`job failed: ${(err as Error).message}`));
      this.timer = setTimeout(tick, EVERY_MS);
      this.timer.unref();
    };
    this.timer = setTimeout(tick, 1000);
    this.timer.unref();
  }

  onModuleDestroy(): void {
    if (this.timer) clearTimeout(this.timer);
  }

  async run(): Promise<void> {
    await this.employees.tick(this.clock.today(), this.clock.now());
    await this.leave.accrueAll();
  }
}
