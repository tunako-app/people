import { Module } from '@nestjs/common';
import { Access } from './access';
import { AdminController } from './admin.controller';
import { Clock } from './clock';
import { DirectoryController } from './directory/directory.controller';
import { DirectoryService } from './directory/directory.service';
import { EmployeesController } from './employees/employees.controller';
import { EmployeesService } from './employees/employees.service';
import { EmployeeViews } from './employees/views';
import { ImportsService } from './imports/imports.service';
import { Jobs } from './jobs';
import { BalancesService } from './leave/balances.service';
import { LeaveController } from './leave/leave.controller';
import { LeaveService } from './leave/leave.service';
import { InboundConsumers } from './lifecycle/consumers';
import { LifecycleService } from './lifecycle/lifecycle.service';
import { SettingsService } from './settings/settings.service';
import { TodoService } from './todo.service';
import { Urns } from './urns';

@Module({
  controllers: [EmployeesController, DirectoryController, LeaveController, AdminController],
  providers: [
    Clock,
    Urns,
    Access,
    EmployeeViews,
    LifecycleService,
    EmployeesService,
    DirectoryService,
    BalancesService,
    LeaveService,
    SettingsService,
    ImportsService,
    TodoService,
    InboundConsumers,
    Jobs,
  ],
  exports: [Clock, Jobs, Access, InboundConsumers],
})
export class PeopleModule {}
