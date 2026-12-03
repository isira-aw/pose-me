import { Module } from '@nestjs/common';
import { APP_FILTER, APP_GUARD } from '@nestjs/core';
import { ServeStaticModule } from '@nestjs/serve-static';
import * as fs from 'fs';
import { config } from './config';
import { CommonModule } from './common/common.module';
import { AuthGuard } from './common/auth';
import { AllExceptionsFilter } from './common/errors';
import { AuthModule } from './modules/auth/auth.module';
import { CatalogModule } from './modules/catalog/catalog.module';
import { InventoryModule } from './modules/inventory/inventory.module';
import { CustomersModule } from './modules/customers/customers.module';
import { SalesModule } from './modules/sales/sales.module';
import { CashModule } from './modules/cash/cash.module';
import { PurchasingModule } from './modules/purchasing/purchasing.module';
import { UsersModule } from './modules/users/users.module';
import { SystemModule } from './modules/system/system.module';
import { DevicesModule } from './modules/devices/devices.module';
import { ReportsModule } from './modules/reports/reports.module';
import { SyncModule } from './modules/sync/sync.module';

// The server also hosts the web app, so a browser on the shop LAN can open
// http://<server>:4000 and use the till or admin screens with no install.
const staticModules = fs.existsSync(config.webDist)
  ? [ServeStaticModule.forRoot({ rootPath: config.webDist, exclude: ['/api/{*any}'] })]
  : [];

@Module({
  imports: [
    CommonModule,
    ...staticModules,
    AuthModule,
    CatalogModule,
    InventoryModule,
    CustomersModule,
    SalesModule,
    CashModule,
    PurchasingModule,
    UsersModule,
    SystemModule,
    DevicesModule,
    ReportsModule,
    SyncModule,
  ],
  providers: [
    { provide: APP_GUARD, useExisting: AuthGuard },
    { provide: APP_FILTER, useClass: AllExceptionsFilter },
  ],
})
export class AppModule {}
